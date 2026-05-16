# Kubernetes Guestbook with Monitoring

This project extends the Pulumi Kubernetes Guestbook example with Prometheus and Grafana monitoring for local Kubernetes execution.

This repository was developed and validated against Docker Desktop with Kubernetes enabled on macOS and Windows.
The helper scripts use a repo-local Pulumi backend under `.local/pulumi`, so this workflow does not require a `PULUMI_ACCESS_TOKEN`.

## Requirements

- Docker Desktop Kubernetes or another working Kubernetes cluster
- `kubectl` configured for the target cluster
- Pulumi
- Node.js and npm
- `curl` when using the shell scripts on macOS or Linux
- PowerShell when using the PowerShell scripts on Windows

## Project Layout

- `index.ts` defines the Guestbook application resources
- `monitoring.ts` defines the monitoring stack, exporters, probes, and related outputs
- `init.sh` deploys the stack and starts the local port forwards for Guestbook and Grafana on macOS or Linux
- `destroy.sh` tears down the stack and cleans up local runtime files on macOS or Linux
- `init.ps1` deploys the stack and starts the local port forwards for Guestbook and Grafana on Windows
- `destroy.ps1` tears down the stack and cleans up local runtime files on Windows

## Configuration

The project uses the following Pulumi configuration values:

- `isMinikube`
- `grafanaServiceType`
- `grafanaNodePort`

For Docker Desktop, the intended defaults are:

- `isMinikube=false`
- `grafanaServiceType=NodePort`
- `grafanaNodePort=32000`

## Start Locally

Use the helper script that matches your OS:

- macOS or Linux: `./init.sh`
- Windows PowerShell: `.\init.ps1`

```text
macOS/Linux   ./init.sh
Windows       .\init.ps1
```

The helper script runs `pulumi up`, waits for the deployments to become ready, then starts these port forwards:

- Guestbook on `http://localhost:8080`
- Grafana on `http://localhost:3000`

For this demo workflow, both `init.sh` and `init.ps1` use a default Pulumi config passphrase of `guestbook` unless `PULUMI_CONFIG_PASSPHRASE` is already set in the environment.

Keep the script running while you use those URLs.

## Stop Locally

Use the companion cleanup script that matches your OS to destroy the stack and stop the local port forwards:

```text
macOS/Linux   ./destroy.sh
Windows       .\destroy.ps1
```

For this demo workflow, both `destroy.sh` and `destroy.ps1` use the same default Pulumi config passphrase of `guestbook` unless `PULUMI_CONFIG_PASSPHRASE` is already set in the environment.

## Deploy Manually

Install dependencies:

```sh
npm install
```

Initialize a stack if you do not already have one:

```sh
pulumi stack init dev
```

Apply the default local configuration if needed:

```sh
pulumi config set isMinikube false
pulumi config set grafanaServiceType NodePort
pulumi config set grafanaNodePort 32000
```

Run the deployment:

```sh
pulumi up
```

## Outputs

After deployment, Pulumi will output:

- `frontendIp`
- `frontendUrl`
- `grafanaUrl`
- `grafanaAdminUser`
- `grafanaAdminPassword`

For the supported local workflow driven by `init.sh` on macOS/Linux or `init.ps1` on Windows, the local URLs are:

```sh
Guestbook: http://localhost:8080
Grafana: http://localhost:3000
```

## Grafana Access

Read the Grafana access values from stack output:

```sh
pulumi stack output grafanaUrl
pulumi stack output grafanaAdminUser
pulumi stack output --show-secrets grafanaAdminPassword
```

## Validation

The scripted local workflow in this repository was validated against Docker Desktop with Kubernetes enabled on:

- macOS using `init.sh` and `destroy.sh`
- Windows using `init.ps1` and `destroy.ps1`
