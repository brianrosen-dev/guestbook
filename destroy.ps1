$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PulumiHomeDir = Join-Path $RootDir '.local\pulumi'
$PulumiBackendUrl = "file://$($PulumiHomeDir -replace '\\','/')"
$RuntimeDir = Join-Path $RootDir '.local\runtime'
$StackName = if ($env:PULUMI_STACK) { $env:PULUMI_STACK } else { 'dev' }
$env:PULUMI_CONFIG_PASSPHRASE = if ($env:PULUMI_CONFIG_PASSPHRASE) { $env:PULUMI_CONFIG_PASSPHRASE } else { 'guestbook' }
$FrontendPidFile = Join-Path $RuntimeDir 'frontend-port-forward.pid'
$GrafanaPidFile = Join-Path $RuntimeDir 'grafana-port-forward.pid'
$FrontendLogFile = Join-Path $RuntimeDir 'frontend-port-forward.log'
$FrontendErrFile = Join-Path $RuntimeDir 'frontend-port-forward.err.log'
$GrafanaLogFile = Join-Path $RuntimeDir 'grafana-port-forward.log'
$GrafanaErrFile = Join-Path $RuntimeDir 'grafana-port-forward.err.log'

function Require-Command {
    param([Parameter(Mandatory = $true)][string]$Name)

    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing required command: $Name"
    }
}

function Stop-Forward {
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

Require-Command pulumi
Require-Command kubectl

Set-Location $RootDir
New-Item -ItemType Directory -Force -Path $PulumiHomeDir | Out-Null

& pulumi login $PulumiBackendUrl
if ($LASTEXITCODE -ne 0) {
    throw "pulumi login $PulumiBackendUrl failed."
}

Stop-Forward -PidFile $FrontendPidFile
Stop-Forward -PidFile $GrafanaPidFile

[object[]]$stacks = @(& pulumi stack ls --json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0) {
    throw 'pulumi stack ls --json failed.'
}

$hasStack = $false
foreach ($stack in $stacks) {
    if ($stack.name -eq $StackName) {
        $hasStack = $true
        break
    }
}

if ($hasStack) {
    & pulumi stack select $StackName
    if ($LASTEXITCODE -ne 0) {
        throw "pulumi stack select $StackName failed."
    }

    & pulumi destroy --yes
    if ($LASTEXITCODE -ne 0) {
        throw 'pulumi destroy --yes failed.'
    }

    & pulumi stack rm $StackName --yes
    if ($LASTEXITCODE -ne 0) {
        throw "pulumi stack rm $StackName --yes failed."
    }
}

& kubectl delete namespace monitoring --ignore-not-found *> $null
& kubectl delete deployment,service -n default frontend redis-leader redis-replica --ignore-not-found *> $null

Remove-Item -Force -ErrorAction SilentlyContinue $FrontendLogFile, $FrontendErrFile, $GrafanaLogFile, $GrafanaErrFile

Write-Host 'Destroyed local stack and cleaned runtime files.'
