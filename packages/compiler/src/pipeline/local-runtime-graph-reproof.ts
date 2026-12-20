import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { type ApplicationGraph, applicationGraphNodeKinds } from '@archimancy/core';
import { applicationDeploymentCanonicalJsonV1Policy } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';

/** Private diagnostic metadata only; never a graph, source or admission proof. */
// typecast: Fixed source-owned member vocabulary, never supplied by an application.
export const localRuntimeGraphMemberKinds = ['graph', 'edge', ...applicationGraphNodeKinds] as const;
// typecast: Fixed source-owned path classes expose no authored fields or values.
export const localRuntimeGraphPathClasses = ['metadata', 'structure', 'schema', 'configuration', 'callback-source', 'callback-structure', 'source-location', 'provider', 'ordering'] as const;
export type LocalRuntimeGraphMemberKind = typeof localRuntimeGraphMemberKinds[number];
export type LocalRuntimeGraphPathClass = typeof localRuntimeGraphPathClasses[number];
export interface LocalRuntimeGraphMismatch {
  readonly memberKind: LocalRuntimeGraphMemberKind;
  readonly pathClass: LocalRuntimeGraphPathClass;
}
export interface LocalRuntimeGraphFingerprint {
  readonly graphDigest: string;
  readonly rows: readonly (LocalRuntimeGraphMismatch & { readonly digest: string })[];
}
const locations = new Set(['sourceLocation', 'handlerSourceLocation', 'authorizationLocation', 'partitionLocation', 'namespaceLocation', 'filterLocation', 'compareLocation', 'projectLocation', 'labelSelectorLocation', 'fieldSelectorLocation']);
const schemas = new Set(['input', 'output', 'payload', 'key', 'state', 'schema', 'contract']);
const sources = new Set(['handlerSource', 'authorizationSource', 'partitionSource', 'namespaceSource', 'filterSource', 'compareSource', 'projectSource', 'labelSelectorSource', 'fieldSelectorSource']);
const dependencies = new Set(['handlerDependencies', 'authorizationDependencies', 'partitionDependencies', 'namespaceDependencies', 'filterDependencies', 'compareDependencies', 'projectDependencies', 'labelSelectorDependencies', 'fieldSelectorDependencies']);
const providers = new Set(['interface', 'implementation', 'provider', 'providerBindings', 'requirements', 'assemblyBinding']);
// Only the typed gateway callback fields below receive callback classes. Unknown
// gateway fields and callback-shaped provider configuration remain structural.
const gatewayCallbackClasses = new Map<string, LocalRuntimeGraphPathClass>([
  ['authenticationSource', 'callback-source'], ['authenticationDependencies', 'callback-structure'],
  ['authenticationLocation', 'source-location'], ['authenticationUnresolved', 'callback-structure'],
  ['identityReadinessSource', 'callback-source'], ['identityReadinessDependencies', 'callback-structure'],
  ['identityReadinessLocation', 'source-location'], ['identityReadinessUnresolved', 'callback-structure'],
  ['authorizationReadinessSource', 'callback-source'], ['authorizationReadinessDependencies', 'callback-structure'],
  ['authorizationReadinessLocation', 'source-location'], ['authorizationReadinessUnresolved', 'callback-structure'],
  ['commandAuthorizationSource', 'callback-source'], ['commandAuthorizationDependencies', 'callback-structure'],
  ['commandAuthorizationLocation', 'source-location'], ['commandAuthorizationUnresolved', 'callback-structure'],
]);
const gatewayDependencies = new Set(['authenticationDependencies', 'identityReadinessDependencies',
  'authorizationReadinessDependencies', 'commandAuthorizationDependencies']);
const gatewayProfiles = new Set(['authenticationProfile', 'identityReadinessProfile']);

const memberKinds = new Set<string>(localRuntimeGraphMemberKinds);
const pathClasses = new Set<string>(localRuntimeGraphPathClasses);

export function isLocalRuntimeGraphMismatch(value: unknown): value is LocalRuntimeGraphMismatch {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes('memberKind') || !keys.includes('pathClass')) return false;
  const member = Object.getOwnPropertyDescriptor(value, 'memberKind');
  const path = Object.getOwnPropertyDescriptor(value, 'pathClass');
  return !!member?.enumerable && Object.hasOwn(member, 'value') && typeof member.value === 'string' && memberKinds.has(member.value)
    && !!path?.enumerable && Object.hasOwn(path, 'value') && typeof path.value === 'string' && pathClasses.has(path.value);
}

/** Class hashes stay inside bound private IPC. IDs, paths and field values never
 * leave hashing. Unknown fields remain structural; provider config is never
 * interpreted as callback metadata. Bounds disable diagnostics, not compilation. */
export function localRuntimeGraphFingerprint(graph: ApplicationGraph): LocalRuntimeGraphFingerprint | undefined {
  try {
    if (graph.nodes.length > 100_000 || graph.edges.length > 200_000) return undefined;
    let bytes = 0;
    const rows = new Map<string, ReturnType<typeof createHash>>();
    const add = (memberKind: LocalRuntimeGraphMemberKind, pathClass: LocalRuntimeGraphPathClass, path: string, value: unknown) => {
      if (value === undefined) return;
      const encoded = canonicalJsonV1String([path, value], applicationDeploymentCanonicalJsonV1Policy);
      bytes += Buffer.byteLength(encoded);
      if (bytes > 256 * 1024 * 1024) throw new Error('Graph diagnostic bound exceeded.');
      const key = `${memberKind}:${pathClass}`;
      const hash = rows.get(key) ?? createHash('sha256').update('archimancy.graph-class-fingerprint/v1\0');
      hash.update(String(Buffer.byteLength(encoded))).update(':').update(encoded);
      rows.set(key, hash);
    };
    const serializedCallback = (memberKind: LocalRuntimeGraphMemberKind, path: string, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { add(memberKind, 'callback-structure', path, value); return; }
      add(memberKind, 'callback-structure', path, true);
      for (const field of Object.keys(value).sort()) {
        const child: unknown = Reflect.get(value, field);
        if (field === 'dependencies' && child && typeof child === 'object' && !Array.isArray(child)) {
          add(memberKind, 'callback-structure', `${path}/${field}`, true);
          for (const key of Object.keys(child).sort()) add(memberKind,
            key === 'resolveDir' ? 'source-location' : key === 'source' || key === 'analysisSource' ? 'callback-source' : 'callback-structure',
            `${path}/${field}/${key}`, Reflect.get(child, key));
        } else add(memberKind, field === 'source' ? 'callback-source' : field === 'location' ? 'source-location' : 'callback-structure', `${path}/${field}`, child);
      }
    };
    const profiledCallback = (memberKind: LocalRuntimeGraphMemberKind, path: string, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { add(memberKind, 'callback-structure', path, value); return; }
      add(memberKind, 'callback-structure', path, true);
      for (const field of Object.keys(value).sort()) {
        const child: unknown = Reflect.get(value, field), childPath = `${path}/${field}`;
        if (field === 'default') serializedCallback(memberKind, childPath, child);
        else if (field === 'cases' && child && typeof child === 'object' && !Array.isArray(child)) {
          add(memberKind, 'callback-structure', childPath, true);
          for (const key of Object.keys(child).sort()) serializedCallback(memberKind, `${childPath}/${key}`, Reflect.get(child, key));
        } else add(memberKind, 'callback-structure', childPath, child);
      }
    };
    for (const key of Object.keys(graph).sort()) {
      if (key === 'nodes' || key === 'edges') continue;
      add('graph', key === 'metadata' ? 'metadata' : 'structure', key, Reflect.get(graph, key));
    }
    const orderedNodes = graph.nodes.map(node => [node.kind, node.id]);
    add('graph', 'ordering', 'nodes', orderedNodes);
    const seen = new Set<string>();
    for (const node of [...graph.nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
      if (!memberKinds.has(node.kind) || seen.has(node.id)) return undefined;
      seen.add(node.id);
      add(node.kind, 'structure', node.id, true);
      for (const key of Object.keys(node).sort()) {
        const value: unknown = Reflect.get(node, key), path = `${node.id}/${key}`;
        if (value === undefined) continue;
        const gatewayClass = node.kind === 'gateway' ? gatewayCallbackClasses.get(key) : undefined;
        if (node.kind === 'gateway' && gatewayProfiles.has(key)) {
          profiledCallback(node.kind, path, value);
        } else if (node.kind === 'server' && key === 'routes' && Array.isArray(value)) {
          add(node.kind, 'structure', path, value.length);
          for (const [index, route] of value.entries()) {
            if (!route || typeof route !== 'object') { add(node.kind, 'structure', `${path}/${index}`, route); continue; }
            for (const field of Object.keys(route).sort()) {
              const child: unknown = Reflect.get(route, field), routePath = `${path}/${index}/${field}`;
              if (field === 'functionNative' && child && typeof child === 'object' && !Array.isArray(child)) {
                add(node.kind, 'structure', routePath, true);
                for (const key of Object.keys(child).sort()) {
                  const value: unknown = Reflect.get(child, key);
                  if (['handler', 'authorize', 'webhookAuthentication', 'webhookVerification'].includes(key)) serializedCallback(node.kind, `${routePath}/${key}`, value);
                  else add(node.kind, schemas.has(key) ? 'schema' : 'structure', `${routePath}/${key}`, value);
                }
              } else add(node.kind, locations.has(field) ? 'source-location' : 'structure', routePath, child);
            }
          }
        } else if ((dependencies.has(key) || node.kind === 'gateway' && gatewayDependencies.has(key)) && value && typeof value === 'object' && !Array.isArray(value)) {
          add(node.kind, 'callback-structure', path, true);
          for (const field of Object.keys(value).sort()) add(node.kind,
            field === 'resolveDir' ? 'source-location' : field === 'source' || field === 'analysisSource' ? 'callback-source' : 'callback-structure',
            `${path}/${field}`, Reflect.get(value, field));
        } else add(node.kind, gatewayClass ?? (key === 'config' ? 'configuration' : locations.has(key) ? 'source-location'
          : sources.has(key) ? 'callback-source' : dependencies.has(key) ? 'callback-structure'
          : providers.has(key) ? 'provider' : schemas.has(key) ? 'schema' : 'structure'), path, value);
      }
    }
    const edgeDigests = graph.edges.map(edge => digestApplicationDeploymentValue(edge));
    add('edge', 'structure', 'edges', [...edgeDigests].sort());
    add('graph', 'ordering', 'edges', edgeDigests);
    const result: (LocalRuntimeGraphMismatch & { readonly digest: string })[] = [];
    for (const memberKind of localRuntimeGraphMemberKinds) for (const pathClass of localRuntimeGraphPathClasses) {
      const hash = rows.get(`${memberKind}:${pathClass}`);
      if (hash) result.push(Object.freeze({ memberKind, pathClass, digest: `sha256:${hash.digest('hex')}` }));
    }
    if (result.length > 512) return undefined;
    return Object.freeze({ graphDigest: digestApplicationDeploymentValue(graph), rows: Object.freeze(result) });
  } catch { return undefined; }
}

/** First differing class in fixed kind/class order, not first raw graph leaf.
 * Report ordering only for a proven content-preserving permutation. Whole graph
 * equality remains the sole acceptance gate even if all class hashes agree. */
export function firstLocalRuntimeGraphMismatch(expected: LocalRuntimeGraphFingerprint, observed: LocalRuntimeGraphFingerprint): LocalRuntimeGraphMismatch | undefined {
  const before = new Map(expected.rows.map(row => [`${row.memberKind}:${row.pathClass}`, row.digest]));
  const after = new Map(observed.rows.map(row => [`${row.memberKind}:${row.pathClass}`, row.digest]));
  for (const memberKind of localRuntimeGraphMemberKinds) for (const pathClass of localRuntimeGraphPathClasses) {
    if (pathClass === 'ordering') continue;
    if (before.get(`${memberKind}:${pathClass}`) !== after.get(`${memberKind}:${pathClass}`)) return Object.freeze({ memberKind, pathClass });
  }
  if (before.get('graph:ordering') !== after.get('graph:ordering')) return Object.freeze({ memberKind: 'graph', pathClass: 'ordering' });
  return undefined;
}
