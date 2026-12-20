/**
 * Preserve the actual generated readiness contract in the runtime inventory.
 * The selected local compiler maps this workload port to its own allocated
 * host port; it must not infer readiness from an alive PID or an artifact role.
 */
export function typeKroRuntimeReadinessReference(resources: readonly { readonly kind: string; readonly spec?: unknown }[]): {
  readonly readiness?: { readonly path: string; readonly port: number };
} {
  const probes: { path: string; port: number }[] = [];
  for (const resource of resources) {
    if (resource.kind !== 'Deployment' && resource.kind !== 'StatefulSet') continue;
    const spec = record(resource.spec), template = record(spec?.template), pod = record(template?.spec);
    if (!Array.isArray(pod?.containers)) continue;
    for (const candidate of pod.containers) {
      const container = record(candidate), probe = record(container?.readinessProbe), http = record(probe?.httpGet);
      if (!http || (http.scheme !== undefined && http.scheme !== 'HTTP') || http.httpHeaders !== undefined
        || typeof http.path !== 'string' || !/^\/(?!\/)[^?#\r\n\0]*$/u.test(http.path) || http.path.includes('${')) continue;
      let port = http.port;
      if (typeof port === 'string' && Array.isArray(container?.ports)) {
        port = container.ports.map(record).find(value => value?.name === http.port)?.containerPort;
      }
      if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) continue;
      probes.push({ path: http.path, port });
    }
  }
  // A multi-container or otherwise ambiguous workload needs an explicit
  // environment-scope placement; never arbitrarily select its first probe.
  if (probes.length !== 1) return {};
  const readiness = probes[0];
  if (!readiness) return {};
  return { readiness };
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
