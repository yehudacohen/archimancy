/** Selection of a bounded signal from the shared Envoy proxy. */
export interface ApplicationAwsPlatformAccessLog {
  readonly host: string;
  readonly signal: string;
  readonly method?: 'GET' | 'POST';
  readonly paths?: readonly string[];
  readonly pathPrefixes?: readonly string[];
}

export interface ApplicationAwsPlatformCloudWatch {
  /** Exact Amazon CloudWatch Observability EKS add-on version. */
  readonly version: string;
  /** Export only these classified records from the shared gateway. */
  readonly gatewayAccessLogs?: readonly ApplicationAwsPlatformAccessLog[];
}

export function applicationAwsPlatformAccessLogs(
  config: ApplicationAwsPlatformCloudWatch,
): readonly ApplicationAwsPlatformAccessLog[] {
  if (!/^v[5-9]\.\d+\.\d+-eksbuild\.\d+$/u.test(config.version)) {
    throw new Error('CloudWatch Observability requires a pinned EKS add-on version supporting enhanced Container Insights.');
  }
  const entries = config.gatewayAccessLogs ?? [];
  if (entries.length > 50) throw new Error('Envoy Gateway accepts at most 50 access-log settings.');
  const seen = new Set<string>();
  for (const { host, signal, method, paths, pathPrefixes } of entries) {
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(host)
      || !/^[a-z][a-z0-9-]{0,39}$/u.test(signal)
      || (method !== undefined && method !== 'GET' && method !== 'POST')
      || [...(paths ?? []), ...(pathPrefixes ?? [])].some((path) => !/^\/[a-zA-Z0-9/_-]*$/u.test(path))) {
      throw new Error('CloudWatch gateway access logs require a literal DNS host, signal, optional GET/POST, and literal paths.');
    }
    const key = `${host}/${signal}`;
    if (seen.has(key)) throw new Error(`CloudWatch gateway access log ${key} is declared twice.`);
    seen.add(key);
  }
  return entries;
}

/** The AWS add-on retains its native metrics and forwards classified Envoy records only. */
export function applicationAwsPlatformCloudWatchAddon(gatewayNamespace: string, logGroup?: string) {
  return {
    agent: { config: { logs: { metrics_collected: { kubernetes: { enhanced_container_insights: true, accelerated_compute_metrics: false } } } } },
    applicationSignals: { enabled: false },
    containerLogs: logGroup ? {
      enabled: true,
      fluentBit: { config: {
        customParsers: '[PARSER]\n    Name archimancy_gateway_json\n    Format json\n',
        extraFiles: {
          'application-log.conf': `
[INPUT]
    Name tail
    Tag archimancy.gateway
    Path /var/log/containers/*_${gatewayNamespace}_envoy-*.log
    multiline.parser docker, cri
    DB /var/fluent-bit/state/flb_archimancy_gateway.db
    Mem_Buf_Limit 5MB
    Skip_Long_Lines On
[FILTER]
    Name parser
    Match archimancy.gateway
    Key_Name log
    Parser archimancy_gateway_json
[FILTER]
    Name grep
    Match archimancy.gateway
    Regex event ^archimancy[.]gateway[.]access$
[FILTER]
    Name record_modifier
    Match archimancy.gateway
    Allowlist_key event
    Allowlist_key host
    Allowlist_key signal
    Allowlist_key status
    Allowlist_key durationMs
[OUTPUT]
    Name cloudwatch_logs
    Match archimancy.gateway
    region \${AWS_REGION}
    log_group_name ${logGroup}
    log_stream_prefix \${HOST_NAME}-
    auto_create_group false
`,
          'dataplane-log.conf': '',
          'host-log.conf': '',
        },
      } },
    } : { enabled: false },
  };
}
