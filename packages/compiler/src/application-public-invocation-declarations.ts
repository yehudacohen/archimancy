import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { canonicalJsonV1String, type ApplicationGraph } from '@archimancy/core';
import { decodeApplicationPublicInvocationDeclarationV2, type ApplicationPublicInvocationDeclarationV2 } from '@archimancy/core/admission';

export const publicInvocationContentDigest = (value: unknown): string =>
  `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_SELECTED_CONFIGURATION_REQUIRED'); };
export interface ApplicationPublicInvocationRouteIntent {
  readonly declaration: ApplicationPublicInvocationDeclarationV2;
  readonly declarationDigest: string;
}
export interface SelectedApplicationPublicInvocationConfiguration {
  readonly profile: string;
  readonly profileDigest: string;
  readonly configurationDigest: string;
  readonly routes: readonly (ApplicationPublicInvocationRouteIntent & { readonly origin: string })[];
}

/** Intent only. Provenance is supplied by the existing private profile grant,
 * never by a graph/DTO/digest passed to this pure structural reader. */
export function applicationPublicInvocationRouteIntents(graph: ApplicationGraph): readonly ApplicationPublicInvocationRouteIntent[] {
  const routes: ApplicationPublicInvocationRouteIntent[] = [];
  for (const server of graph.nodes) {
    if (server.kind !== 'server') continue;
    for (const route of server.routes) {
      const native = route.functionNative;
      if (!native || native.publicInvocation === undefined) continue;
      if (routes.length >= 256) return unavailable();
      const declaration = decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(native.publicInvocation));
      if (route.method !== 'POST' || declaration.operationId !== `archimancy://http/${encodeURIComponent(server.name)}/operations/${encodeURIComponent(route.id)}`
        || route.authority?.classification !== 'public' || route.authority.anonymousAccess !== undefined
        || native.authorize || native.webhookAuthentication || native.workflowOrigins
        || native.requestBoundary.principal !== 'public-invocation'
        || native.requestBoundary.durableValues !== 'schema-normalized-only'
        || native.requestBoundary.rawRequestCapture !== 'rejected') return unavailable();
      routes.push(Object.freeze({ declaration, declarationDigest: publicInvocationContentDigest(declaration) }));
    }
  }
  routes.sort((left, right) => left.declaration.operationId < right.declaration.operationId ? -1 : left.declaration.operationId > right.declaration.operationId ? 1 : 0);
  if (new Set(routes.map(route => route.declaration.operationId)).size !== routes.length) return unavailable();
  return Object.freeze(routes);
}

/** Called by genuine profile selection only. Snapshot ONLY declared nonsecret
 * references from the selected host configuration; no ambient env, headers,
 * defaults, getters, inherited values or private provider configuration. */
export function resolveApplicationPublicInvocationConfiguration(
  graph: ApplicationGraph, profile: string, profileDigest: string,
  configuration: Readonly<Record<string, string | undefined>> | undefined,
): SelectedApplicationPublicInvocationConfiguration | undefined {
  const intents = applicationPublicInvocationRouteIntents(graph);
  if (intents.length === 0) return undefined;
  if (!configuration || types.isProxy(configuration)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(configuration))) return unavailable();
  const routes = intents.map(intent => {
    const descriptor = Object.getOwnPropertyDescriptor(configuration, intent.declaration.origin.reference);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string'
      || descriptor.value.length > 2_048) return unavailable();
    const value: string = descriptor.value;
    let url: URL;
    try { url = new URL(value); } catch { return unavailable(); }
    if (value !== url.origin || url.username || url.password || url.search || url.hash
      || !intent.declaration.origin.urlProtocols.includes(url.protocol === 'https:' ? 'https:' : 'http:')
      || (url.protocol !== 'https:' && !(intent.declaration.allowLoopbackHttp && url.protocol === 'http:'
        && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return unavailable();
    return Object.freeze({ ...intent, origin: url.origin });
  });
  const content = { profile, profileDigest, routes };
  return Object.freeze({ ...content, routes: Object.freeze(routes), configurationDigest: publicInvocationContentDigest(content) });
}
