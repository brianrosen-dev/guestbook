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

    const monitoringChart = new k8s.helm.v4.Chart("kube-prometheus-stack", {
        chart: "kube-prometheus-stack",
        namespace: monitoringNamespace.metadata.name,
        repositoryOpts: {
            repo: "https://prometheus-community.github.io/helm-charts",
        },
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
        redisHost: pulumi.interpolate`redis://${args.redisLeaderServiceName}.default.svc.cluster.local:${args.redisServicePort}`,
    });

    const redisReplicaExporter = createRedisExporter("redis-replica", {
        monitoringChart,
        monitoringNamespaceName: monitoringNamespace.metadata.name,
        redisHost: pulumi.interpolate`redis://${args.redisReplicaServiceName}.default.svc.cluster.local:${args.redisServicePort}`,
    });

    const frontendTarget = pulumi.interpolate`http://${args.frontendServiceName}.default.svc.cluster.local:${args.frontendServicePort}`;

    new k8s.apiextensions.CustomResource("frontend-probe-service-monitor", {
        apiVersion: "monitoring.coreos.com/v1",
        kind: "ServiceMonitor",
        metadata: {
            namespace: monitoringNamespace.metadata.name,
            name: "frontend-probe",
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
