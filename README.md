# Kubernetes Guestbook with Monitoring

This project extends the Pulumi Kubernetes Guestbook example with Prometheus and Grafana monitoring for local Kubernetes execution.
It also provisions a basic Grafana dashboard for the Guestbook application metrics.

This repository was developed and validated against Docker Desktop with Kubernetes enabled on macOS and Windows.
The helper scripts use a repo-local Pulumi backend under `.local/pulumi`, so this workflow does not require a `PULUMI_ACCESS_TOKEN`.

## Requirements

- Docker Desktop Kubernetes or another working Kubernetes cluster
- `kubectl` configured for the target cluster
- Pulumi
- Node.js and npm
- `curl` when using the shell scripts on macOS or Linux
- PowerShell when using the PowerShell scripts on Windows

## Configuration

- `isMinikube`
- `grafanaServiceType`
- `grafanaNodePort`

Docker Desktop defaults:

- `isMinikube=false`
- `grafanaServiceType=NodePort`
- `grafanaNodePort=32000`

## Deploy

For the supported local workflow, run the helper script for your OS and keep it running while you use the forwarded URLs:

- macOS or Linux: `./init.sh`
- Windows PowerShell: `.\init.ps1`

This deploys the stack, waits for the workloads to become ready, and starts port forwards for:

- Guestbook at `http://localhost:8080`
- Grafana at `http://localhost:3000`

The helper scripts default `PULUMI_CONFIG_PASSPHRASE` to `guestbook` if it is not already set.

To remove the stack and stop the port forwards:

- macOS or Linux: `./destroy.sh`
- Windows PowerShell: `.\destroy.ps1`

If you prefer to deploy manually:

```sh
npm install
pulumi stack init dev
pulumi config set isMinikube false
pulumi config set grafanaServiceType NodePort
pulumi config set grafanaNodePort 32000
pulumi up
```

## Outputs

- `frontendIp`
- `frontendUrl`
- `grafanaUrl`
- `grafanaAdminUser`
- `grafanaAdminPassword`

```sh
pulumi stack output grafanaUrl
pulumi stack output grafanaAdminUser
pulumi stack output --show-secrets grafanaAdminPassword
```

After logging in to Grafana, open the `Guestbook Overview` dashboard from the dashboard list.
It includes frontend probe success and latency, frontend pod CPU and memory usage, Redis availability, Redis memory usage, and Redis command throughput.

## Validation

Verify the monitoring setup after deployment:

- Open Grafana at the exported `grafanaUrl`
- Sign in with the exported admin credentials
- Confirm the `Guestbook Overview` dashboard is present
- Confirm the frontend probe panels show data for the `frontend` service
- Confirm the Redis panels show data from both Redis exporter targets
