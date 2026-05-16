$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PulumiHomeDir = Join-Path $RootDir '.local\pulumi'
$PulumiBackendUrl = "file://$($PulumiHomeDir -replace '\\','/')"
$RuntimeDir = Join-Path $RootDir '.local\runtime'
$StackName = if ($env:PULUMI_STACK) { $env:PULUMI_STACK } else { 'dev' }
$env:PULUMI_CONFIG_PASSPHRASE = if ($env:PULUMI_CONFIG_PASSPHRASE) { $env:PULUMI_CONFIG_PASSPHRASE } else { 'guestbook' }
$FrontendPort = if ($env:FRONTEND_PORT) { [int]$env:FRONTEND_PORT } else { 8080 }
$GrafanaPort = if ($env:GRAFANA_PORT) { [int]$env:GRAFANA_PORT } else { 3000 }
$FrontendPidFile = Join-Path $RuntimeDir 'frontend-port-forward.pid'
$GrafanaPidFile = Join-Path $RuntimeDir 'grafana-port-forward.pid'
$FrontendLogFile = Join-Path $RuntimeDir 'frontend-port-forward.log'
$FrontendErrFile = Join-Path $RuntimeDir 'frontend-port-forward.err.log'
$GrafanaLogFile = Join-Path $RuntimeDir 'grafana-port-forward.log'
$GrafanaErrFile = Join-Path $RuntimeDir 'grafana-port-forward.err.log'
$script:FrontendForwardProcess = $null
$script:GrafanaForwardProcess = $null

function Require-Command {
    param([Parameter(Mandatory = $true)][string]$Name)

    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing required command: $Name"
    }
}

function Wait-ForUrl {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Url
    )

    for ($attempt = 1; $attempt -le 30; $attempt++) {
        try {
            Invoke-WebRequest -Uri $Url -UseBasicParsing | Out-Null
            return
        } catch {
            Start-Sleep -Seconds 1
        }
    }

    throw "$Name did not become reachable at $Url"
}

function Wait-ForRollout {
    param(
        [Parameter(Mandatory = $true)][string]$Description,
        [Parameter(Mandatory = $true)][string[]]$KubectlArgs
    )

    Write-Host "Waiting for $Description..."
    & kubectl @KubectlArgs
    if ($LASTEXITCODE -ne 0) {
        throw "kubectl $($KubectlArgs -join ' ') failed."
    }
}

function Stop-ExistingForward {
    param([Parameter(Mandatory = $true)][string]$PidFile)

    if (-not (Test-Path $PidFile)) {
        return
    }

    $pidText = (Get-Content -Raw $PidFile).Trim()
    if ($pidText) {
        $existingProcess = Get-Process -Id ([int]$pidText) -ErrorAction SilentlyContinue
        if ($existingProcess) {
            Stop-Process -Id $existingProcess.Id -ErrorAction SilentlyContinue
            $existingProcess.WaitForExit()
        }
    }

    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

function Start-PortForward {
    param(
        [Parameter(Mandatory = $true)][string[]]$KubectlArgs,
        [Parameter(Mandatory = $true)][string]$PidFile,
        [Parameter(Mandatory = $true)][string]$StdoutLog,
        [Parameter(Mandatory = $true)][string]$StderrLog
    )

    $process = Start-Process -FilePath 'kubectl' `
        -ArgumentList $KubectlArgs `
        -RedirectStandardOutput $StdoutLog `
        -RedirectStandardError $StderrLog `
        -PassThru `
        -WindowStyle Hidden

    Set-Content -Path $PidFile -Value $process.Id
    return $process
}

function Cleanup {
    foreach ($process in @($script:FrontendForwardProcess, $script:GrafanaForwardProcess)) {
        if ($null -ne $process) {
            Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
        }
    }
}

try {
    New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
    New-Item -ItemType Directory -Force -Path $PulumiHomeDir | Out-Null

    Require-Command npm
    Require-Command pulumi
    Require-Command kubectl

    Set-Location $RootDir

    & pulumi login $PulumiBackendUrl
    if ($LASTEXITCODE -ne 0) {
        throw "pulumi login $PulumiBackendUrl failed."
    }

    if (-not (Test-Path (Join-Path $RootDir 'node_modules'))) {
        & npm install
        if ($LASTEXITCODE -ne 0) {
            throw 'npm install failed.'
        }
    }

    & pulumi stack select $StackName --create
    if ($LASTEXITCODE -ne 0) {
        throw "pulumi stack select $StackName --create failed."
    }

    & pulumi config set isMinikube false
    if ($LASTEXITCODE -ne 0) { throw 'pulumi config set isMinikube false failed.' }
    & pulumi config set grafanaServiceType NodePort
    if ($LASTEXITCODE -ne 0) { throw 'pulumi config set grafanaServiceType NodePort failed.' }
    & pulumi config set grafanaNodePort 32000
    if ($LASTEXITCODE -ne 0) { throw 'pulumi config set grafanaNodePort 32000 failed.' }

    & pulumi up --yes
    if ($LASTEXITCODE -ne 0) {
        throw 'pulumi up --yes failed.'
    }

    Wait-ForRollout -Description 'frontend deployment' -KubectlArgs @('wait', '--for=condition=Available', 'deployment/frontend', '--timeout=180s')
    Wait-ForRollout -Description 'grafana deployment' -KubectlArgs @('-n', 'monitoring', 'wait', '--for=condition=Available', 'deployment/grafana', '--timeout=180s')

    Stop-ExistingForward -PidFile $FrontendPidFile
    Stop-ExistingForward -PidFile $GrafanaPidFile

    $script:FrontendForwardProcess = Start-PortForward `
        -KubectlArgs @('port-forward', '--address', '127.0.0.1', 'svc/frontend', "$FrontendPort`:80") `
        -PidFile $FrontendPidFile `
        -StdoutLog $FrontendLogFile `
        -StderrLog $FrontendErrFile

    $script:GrafanaForwardProcess = Start-PortForward `
        -KubectlArgs @('port-forward', '--address', '127.0.0.1', '-n', 'monitoring', 'svc/grafana', "$GrafanaPort`:80") `
        -PidFile $GrafanaPidFile `
        -StdoutLog $GrafanaLogFile `
        -StderrLog $GrafanaErrFile

    Wait-ForUrl -Name 'Guestbook' -Url "http://127.0.0.1:$FrontendPort"
    Wait-ForUrl -Name 'Grafana' -Url "http://127.0.0.1:$GrafanaPort/login"

    $grafanaPassword = & pulumi stack output --show-secrets grafanaAdminPassword
    if ($LASTEXITCODE -ne 0) {
        throw 'pulumi stack output --show-secrets grafanaAdminPassword failed.'
    }

    Write-Host 'Running:'
    Write-Host "Guestbook: http://localhost:$FrontendPort"
    Write-Host "Grafana: http://localhost:$GrafanaPort"
    Write-Host 'Grafana user: admin'
    Write-Host "Grafana password: $grafanaPassword"

    Wait-Process -Id $script:FrontendForwardProcess.Id, $script:GrafanaForwardProcess.Id
} finally {
    Cleanup
}
