import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";

export interface MonitoringStackArgs {
    frontendServiceName: pulumi.Input<string>;
    frontendServicePort: number;
    redisLeaderServiceName: pulumi.Input<string>;
    redisReplicaServiceName: pulumi.Input<string>;
    redisServicePort: number;
}

interface MonitoringDependencies {
    monitoringNamespaceName: pulumi.Input<string>;
    monitoringChart: pulumi.Resource;
}

export interface MonitoringStack {
    grafanaUrl: pulumi.Output<string>;
    grafanaAdminUser: pulumi.Output<string>;
    grafanaAdminPassword: pulumi.Output<string>;
}

export function createMonitoringStack(args: MonitoringStackArgs): MonitoringStack {
    const config = new pulumi.Config();
    const grafanaServiceType = config.get("grafanaServiceType") ?? "NodePort";
    const grafanaNodePort = config.getNumber("grafanaNodePort") ?? 32000;
    const monitoringReleaseName = "kube-prometheus-stack";

    const monitoringNamespace = new k8s.core.v1.Namespace("monitoring", {
        metadata: {
            name: "monitoring",
        },
    });

    const grafanaAdminUser = pulumi.output("admin");
    const grafanaAdminPassword = new random.RandomPassword("grafana-admin-password", {
        length: 20,
        special: false,
    });

    const monitoringChart = new k8s.helm.v3.Release("kube-prometheus-stack", {
        atomic: true,
        chart: "kube-prometheus-stack",
        cleanupOnFail: true,
        name: monitoringReleaseName,
        namespace: monitoringNamespace.metadata.name,
        repositoryOpts: {
            repo: "https://prometheus-community.github.io/helm-charts",
        },
        skipAwait: false,
        version: "84.5.0",
        values: {
            alertmanager: {
                enabled: false,
            },
            grafana: {
                adminPassword: grafanaAdminPassword.result,
                adminUser: grafanaAdminUser,
                fullnameOverride: "grafana",
                persistence: {
                    enabled: false,
                },
                sidecar: {
                    dashboards: {
                        enabled: true,
                        folder: "/var/lib/grafana/dashboards/guestbook",
                        label: "grafana_dashboard",
                        labelValue: "1",
                        searchNamespace: "ALL",
                    },
                },
                service: {
                    nodePort: grafanaServiceType === "NodePort" ? grafanaNodePort : undefined,
                    type: grafanaServiceType,
                },
            },
            prometheus: {
                prometheusSpec: {
                    podMonitorSelectorNilUsesHelmValues: false,
                    retention: "2d",
                    serviceMonitorSelectorNilUsesHelmValues: false,
                },
            },
            prometheusOperator: {
                admissionWebhooks: {
                    enabled: false,
                    patch: {
                        enabled: false,
                    },
                },
                tls: {
                    enabled: false,
                },
            },
        },
    }, { dependsOn: [monitoringNamespace] });

    new k8s.apiextensions.CustomResourcePatch("kube-prometheus-stack-coredns-cluster-label", {
        apiVersion: "monitoring.coreos.com/v1",
        kind: "ServiceMonitor",
        metadata: {
            name: `${monitoringReleaseName}-coredns`,
            namespace: monitoringNamespace.metadata.name,
            annotations: {
                "pulumi.com/patchForce": "true",
            },
        },
        spec: {
            endpoints: [
                {
                    bearerTokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token",
                    port: "http-metrics",
                    relabelings: [
                        {
                            action: "replace",
                            replacement: "local",
                            targetLabel: "cluster",
                        },
                    ],
                },
            ],
            jobLabel: "jobLabel",
            namespaceSelector: {
                matchNames: ["kube-system"],
            },
            selector: {
                matchLabels: {
                    app: `${monitoringReleaseName}-coredns`,
                    release: monitoringReleaseName,
                },
            },
        },
    }, {
        dependsOn: [monitoringChart],
        retainOnDelete: true,
    });

    const blackboxLabels = { app: "blackbox-exporter" };
    const blackboxConfig = new k8s.core.v1.ConfigMap("blackbox-exporter-config", {
        metadata: {
            namespace: monitoringNamespace.metadata.name,
            name: "blackbox-exporter-config",
        },
        data: {
            "blackbox.yml": [
                "modules:",
                "  http_2xx:",
                "    prober: http",
                "    timeout: 5s",
                "    http:",
                "      preferred_ip_protocol: ip4",
                "      valid_http_versions: [\"HTTP/1.1\", \"HTTP/2.0\"]",
            ].join("\n"),
        },
    }, { dependsOn: [monitoringNamespace] });

    const blackboxDeployment = new k8s.apps.v1.Deployment("blackbox-exporter", {
        metadata: {
            name: "blackbox-exporter",
            namespace: monitoringNamespace.metadata.name,
        },
        spec: {
            selector: { matchLabels: blackboxLabels },
            template: {
                metadata: {
                    labels: blackboxLabels,
                },
                spec: {
                    containers: [
                        {
                            name: "blackbox-exporter",
                            image: "quay.io/prometheus/blackbox-exporter:v0.27.0",
                            args: ["--config.file=/etc/blackbox/blackbox.yml"],
                            ports: [{ containerPort: 9115, name: "http" }],
                            volumeMounts: [
                                {
                                    name: "blackbox-config",
                                    mountPath: "/etc/blackbox",
                                },
                            ],
                            resources: {
                                requests: { cpu: "100m", memory: "128Mi" },
                            },
                        },
                    ],
                    volumes: [
                        {
                            name: "blackbox-config",
                            configMap: {
                                name: blackboxConfig.metadata.name,
                            },
                        },
                    ],
                },
            },
        },
    }, { dependsOn: [blackboxConfig] });

    const blackboxService = new k8s.core.v1.Service("blackbox-exporter", {
        metadata: {
            namespace: monitoringNamespace.metadata.name,
            labels: blackboxLabels,
            name: "blackbox-exporter",
        },
        spec: {
            ports: [{ name: "http", port: 9115, targetPort: "http" }],
            selector: blackboxLabels,
        },
    }, { dependsOn: [blackboxDeployment] });

    const redisLeaderExporter = createRedisExporter("redis-leader", {
        monitoringChart,
        monitoringNamespaceName: monitoringNamespace.metadata.name,
        monitoringReleaseName,
        redisHost: pulumi.interpolate`redis://${args.redisLeaderServiceName}.default.svc.cluster.local:${args.redisServicePort}`,
    });

    const redisReplicaExporter = createRedisExporter("redis-replica", {
        monitoringChart,
        monitoringNamespaceName: monitoringNamespace.metadata.name,
        monitoringReleaseName,
        redisHost: pulumi.interpolate`redis://${args.redisReplicaServiceName}.default.svc.cluster.local:${args.redisServicePort}`,
    });

    const frontendTarget = pulumi.interpolate`http://${args.frontendServiceName}.default.svc.cluster.local:${args.frontendServicePort}`;

    new k8s.apiextensions.CustomResource("frontend-probe-service-monitor", {
        apiVersion: "monitoring.coreos.com/v1",
        kind: "ServiceMonitor",
        metadata: {
            namespace: monitoringNamespace.metadata.name,
            name: "frontend-probe",
            labels: {
                release: monitoringReleaseName,
            },
        },
        spec: {
            namespaceSelector: {
                matchNames: [monitoringNamespace.metadata.name],
            },
            selector: {
                matchLabels: blackboxLabels,
            },
            endpoints: [
                {
                    interval: "30s",
                    path: "/probe",
                    port: "http",
                    params: {
                        module: ["http_2xx"],
                        target: [frontendTarget],
                    },
                },
            ],
        },
    }, { dependsOn: [blackboxService, monitoringChart] });

    const guestbookDashboard = new k8s.core.v1.ConfigMap("guestbook-dashboard", {
        metadata: {
            namespace: monitoringNamespace.metadata.name,
            name: "guestbook-dashboard",
            labels: {
                grafana_dashboard: "1",
            },
        },
        data: {
            "guestbook-overview.json": createGuestbookDashboard(),
        },
    }, { dependsOn: [monitoringChart] });

    const grafanaUrl = pulumi.output("http://localhost:3000");

    return {
        grafanaUrl,
        grafanaAdminPassword: grafanaAdminPassword.result,
        grafanaAdminUser,
    };
}

interface RedisExporterArgs {
    monitoringChart: pulumi.Resource;
    monitoringNamespaceName: pulumi.Input<string>;
    monitoringReleaseName: string;
    redisHost: pulumi.Input<string>;
}

function createRedisExporter(name: string, args: RedisExporterArgs): k8s.core.v1.Service {
    const labels = { app: `${name}-exporter` };

    const deployment = new k8s.apps.v1.Deployment(`${name}-exporter`, {
        metadata: {
            name: `${name}-exporter`,
            namespace: args.monitoringNamespaceName,
        },
        spec: {
            selector: { matchLabels: labels },
            template: {
                metadata: {
                    labels,
                },
                spec: {
                    containers: [
                        {
                            name: "redis-exporter",
                            image: "oliver006/redis_exporter:v1.83.0",
                            env: [
                                {
                                    name: "REDIS_ADDR",
                                    value: args.redisHost,
                                },
                            ],
                            ports: [{ containerPort: 9121, name: "http" }],
                            resources: {
                                requests: { cpu: "100m", memory: "128Mi" },
                            },
                        },
                    ],
                },
            },
        },
    });

    const service = new k8s.core.v1.Service(`${name}-exporter`, {
        metadata: {
            namespace: args.monitoringNamespaceName,
            labels,
            name: `${name}-exporter`,
        },
        spec: {
            ports: [{ name: "http", port: 9121, targetPort: "http" }],
            selector: labels,
        },
    }, { dependsOn: [deployment] });

    new k8s.apiextensions.CustomResource(`${name}-exporter-service-monitor`, {
        apiVersion: "monitoring.coreos.com/v1",
        kind: "ServiceMonitor",
        metadata: {
            namespace: args.monitoringNamespaceName,
            name: `${name}-exporter`,
            labels: {
                release: args.monitoringReleaseName,
            },
        },
        spec: {
            namespaceSelector: {
                matchNames: [args.monitoringNamespaceName],
            },
            selector: {
                matchLabels: labels,
            },
            endpoints: [
                {
                    interval: "30s",
                    port: "http",
                },
            ],
        },
    }, { dependsOn: [service, args.monitoringChart] });

    return service;
}

function createGuestbookDashboard(): string {
    const dashboard = {
        annotations: {
            list: [
                {
                    builtIn: 1,
                    datasource: {
                        type: "grafana",
                        uid: "-- Grafana --",
                    },
                    enable: true,
                    hide: true,
                    iconColor: "rgba(0, 211, 255, 1)",
                    name: "Annotations & Alerts",
                    type: "dashboard",
                },
            ],
        },
        editable: true,
        graphTooltip: 0,
        panels: [
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        max: 1,
                        min: 0,
                        unit: "short",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 12, x: 0, y: 0 },
                id: 1,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "probe_success{namespace=\"monitoring\"}",
                        legendFormat: "{{instance}}",
                        refId: "A",
                    },
                ],
                title: "Frontend Probe Success",
                type: "timeseries",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        min: 0,
                        unit: "s",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 12, x: 12, y: 0 },
                id: 2,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "probe_duration_seconds{namespace=\"monitoring\"}",
                        legendFormat: "{{instance}}",
                        refId: "A",
                    },
                ],
                title: "Frontend Probe Latency",
                type: "timeseries",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        min: 0,
                        unit: "cores",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 12, x: 0, y: 8 },
                id: 3,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=\"default\", pod=~\"frontend-.*\", container=\"frontend\"}[5m]))",
                        legendFormat: "{{pod}}",
                        refId: "A",
                    },
                ],
                title: "Frontend Pod CPU Usage",
                type: "timeseries",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        min: 0,
                        unit: "bytes",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 12, x: 12, y: 8 },
                id: 4,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "sum by (pod) (container_memory_working_set_bytes{namespace=\"default\", pod=~\"frontend-.*\", container=\"frontend\"})",
                        legendFormat: "{{pod}}",
                        refId: "A",
                    },
                ],
                title: "Frontend Pod Memory Usage",
                type: "timeseries",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "thresholds",
                        },
                        mappings: [],
                        max: 1,
                        min: 0,
                        thresholds: {
                            mode: "absolute",
                            steps: [
                                {
                                    color: "red",
                                    value: null,
                                },
                                {
                                    color: "green",
                                    value: 1,
                                },
                            ],
                        },
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 12, x: 0, y: 16 },
                id: 5,
                options: {
                    colorMode: "value",
                    graphMode: "none",
                    justifyMode: "auto",
                    reduceOptions: {
                        calcs: ["lastNotNull"],
                        fields: "",
                        values: false,
                    },
                    showPercentChange: false,
                    textMode: "auto",
                },
                targets: [
                    {
                        expr: "min(redis_up)",
                        refId: "A",
                    },
                ],
                title: "Redis Up",
                type: "stat",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        min: 0,
                        unit: "bytes",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 6, x: 12, y: 16 },
                id: 6,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "redis_memory_used_bytes",
                        legendFormat: "{{instance}}",
                        refId: "A",
                    },
                ],
                title: "Redis Memory Used",
                type: "timeseries",
            },
            {
                datasource: {
                    type: "prometheus",
                    uid: "prometheus",
                },
                fieldConfig: {
                    defaults: {
                        color: {
                            mode: "palette-classic",
                        },
                        custom: {
                            axisBorderShow: false,
                            drawStyle: "line",
                            fillOpacity: 10,
                            lineInterpolation: "linear",
                            lineWidth: 2,
                            pointSize: 4,
                            showPoints: "never",
                        },
                        min: 0,
                        unit: "ops",
                    },
                    overrides: [],
                },
                gridPos: { h: 8, w: 6, x: 18, y: 16 },
                id: 7,
                options: {
                    legend: {
                        displayMode: "list",
                        placement: "bottom",
                        showLegend: true,
                    },
                    tooltip: {
                        mode: "single",
                        sort: "none",
                    },
                },
                targets: [
                    {
                        expr: "irate(redis_commands_processed_total[1m])",
                        legendFormat: "{{instance}}",
                        refId: "A",
                    },
                ],
                title: "Redis Command Throughput",
                type: "timeseries",
            },
        ],
        refresh: "30s",
        schemaVersion: 39,
        style: "dark",
        tags: ["guestbook", "monitoring"],
        templating: {
            list: [],
        },
        time: {
            from: "now-30m",
            to: "now",
        },
        timepicker: {},
        timezone: "",
        title: "Guestbook Overview",
        uid: "guestbook-overview",
        version: 1,
    };

    return JSON.stringify(dashboard, null, 2);
}
