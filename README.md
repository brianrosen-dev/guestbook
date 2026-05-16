# Kubernetes Guestbook with Monitoring

This project extends the Pulumi Kubernetes Guestbook example with Prometheus and Grafana monitoring for local Kubernetes execution.

This repository was developed and validated against Docker Desktop with Kubernetes enabled. The `init.sh` workflow is intended to work for that environment.

## Requirements

- Docker Desktop Kubernetes or another working Kubernetes cluster
- `kubectl` configured for the target cluster
- Pulumi
- Node.js and npm
- `curl`

## Project Layout

- `index.ts` defines the Guestbook application resources
- `monitoring.ts` defines the monitoring stack, exporters, probes, and related outputs
- `init.sh` deploys the stack and starts the local port forwards for Guestbook and Grafana
- `destroy.sh` tears down the stack and cleans up local runtime files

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

Use the helper script to deploy the stack and make both local endpoints available:

```sh
./init.sh
```

The script runs `pulumi up`, waits for the deployments to become ready, then starts these port forwards:

- Guestbook on `http://localhost:8080`
- Grafana on `http://localhost:3000`

For this demo workflow, `init.sh` uses a default Pulumi config passphrase of `guestbook` unless `PULUMI_CONFIG_PASSPHRASE` is already set in the environment.

Keep the script running while you use those URLs.

## Stop Locally

Use the companion cleanup script to destroy the stack and stop the local port forwards:

```sh
./destroy.sh
```

For this demo workflow, `destroy.sh` uses the same default Pulumi config passphrase of `guestbook` unless `PULUMI_CONFIG_PASSPHRASE` is already set in the environment.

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

For the supported local workflow driven by `./init.sh`, the local URLs are:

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

## Cleanup

Destroy the stack when you are done:

```sh
./destroy.sh
```
