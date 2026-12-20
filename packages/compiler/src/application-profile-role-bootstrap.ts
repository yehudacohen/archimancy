import { createHash } from 'node:crypto';
import { types } from 'node:util';
import {
  canonicalJsonV1String,
  type ApplicationGraph,
  type ApplicationIdentityReference,
  type ApplicationProfileRoleBootstrapDeclaration,
  type ApplicationStaticAuthorityManifest,
  type ApplicationStaticRoleBootstrapDefinition,
} from '@archimancy/core';

const unavailable = (): never => { throw new Error('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED'); };
const identityKinds = new Set(['human', 'service', 'workload', 'oauth-client', 'mcp-client', 'external']);
const bounded = (value: unknown, maximum: number): value is string => typeof value === 'string'
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the pattern deliberately refuses control characters.
  && value.length > 0 && value.length <= maximum && value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  return Reflect.ownKeys(value).every(key => typeof key === 'string'
    && Object.getOwnPropertyDescriptor(value, key)?.enumerable === true
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}
function exact(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).sort().join(',') === [...fields].sort().join(',');
}
function identityKind(value: unknown): value is ApplicationProfileRoleBootstrapDeclaration['identity']['kind'] {
  return typeof value === 'string' && identityKinds.has(value);
}
function decode(value: unknown): ApplicationProfileRoleBootstrapDeclaration {
  if (!record(value) || !exact(value, ['apiVersion', 'profile', 'roleId', 'identityProviderNodeId', 'identity', 'reason'])
    || value.apiVersion !== 'archimancy.profileRoleBootstrap/v1alpha1'
    || !bounded(value.profile, 128) || !bounded(value.roleId, 512)
    || !bounded(value.identityProviderNodeId, 512) || !bounded(value.reason, 1024)
    || !record(value.identity) || !exact(value.identity, ['kind', 'idReference', 'issuerReference', 'subjectReference'])
    || !identityKind(value.identity.kind) || !bounded(value.identity.idReference, 256)
    || !bounded(value.identity.issuerReference, 256) || !bounded(value.identity.subjectReference, 256)) return unavailable();
  return Object.freeze({ apiVersion: 'archimancy.profileRoleBootstrap/v1alpha1', profile: value.profile,
    roleId: value.roleId, identityProviderNodeId: value.identityProviderNodeId, reason: value.reason,
    identity: Object.freeze({ kind: value.identity.kind, idReference: value.identity.idReference,
      issuerReference: value.identity.issuerReference, subjectReference: value.identity.subjectReference }) });
}
export function applicationProfileRoleBootstrapDeclarations(graph: ApplicationGraph): readonly ApplicationProfileRoleBootstrapDeclaration[] {
  const authorities = graph.nodes.filter(node => node.kind === 'authorityManifest');
  const values: ApplicationProfileRoleBootstrapDeclaration[] = [];
  for (const node of authorities) {
    if (node.profileRoleBootstrapDeclarations === undefined) continue;
    if (authorities.length !== 1 || !Array.isArray(node.profileRoleBootstrapDeclarations)
      || node.profileRoleBootstrapDeclarations.length > 32) return unavailable();
    for (const value of node.profileRoleBootstrapDeclarations) {
      const row = decode(value);
      if (!node.manifest.roles.some(role => role.id === row.roleId)
        || !row.roleId.startsWith(`role:${node.manifest.application}:`)) return unavailable();
      values.push(row);
    }
  }
  if (new Set(values.map(value => JSON.stringify([value.profile, value.roleId]))).size !== values.length) return unavailable();
  return Object.freeze(values);
}
export interface SelectedApplicationProfileRoleBootstrapConfiguration {
  readonly profile: string;
  readonly profileDigest: string;
  readonly declarationsDigest: string;
  readonly configurationDigest: string;
  readonly values: readonly { readonly declaration: ApplicationProfileRoleBootstrapDeclaration; readonly identity: ApplicationIdentityReference }[];
}
const digest = (value: unknown): string => `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;

/** Fill selected identity bindings for a source preview so the existing
 * authority projection can verify the complete graph shape. */
export function applicationProfileRoleBootstrapPreviewValues(
  graph: ApplicationGraph, profile: string, lookup: (reference: string) => string | undefined,
): Readonly<Record<string, string>> {
  const values = new Map<string, string>();
  for (const { identity, profile: declaredProfile } of applicationProfileRoleBootstrapDeclarations(graph)) {
    if (declaredProfile !== profile) continue;
    const bindings = [
      { reference: identity.idReference, prefix: 'identity:preview:' },
      { reference: identity.issuerReference, prefix: 'https://configuration.invalid/' },
      { reference: identity.subjectReference, prefix: 'preview-' },
    ];
    for (const { reference, prefix } of bindings) {
      if (values.has(reference)) continue;
      const supplied = lookup(reference);
      values.set(reference, supplied === undefined || supplied === '' ? `${prefix}${digest(reference).slice(7, 39)}` : supplied);
    }
  }
  return Object.freeze(Object.fromEntries(values));
}

/** Structural resolver only; the caller must prove the genuine selected owner,
 * plan and every exact provider binding before attaching this private snapshot. */
export function resolveApplicationProfileRoleBootstrapConfiguration(
  graph: ApplicationGraph, profile: string, profileDigest: string, profileNames: readonly string[],
  selectedProviderNodeIds: readonly string[], configuration: Readonly<Record<string, string | undefined>> | undefined,
): SelectedApplicationProfileRoleBootstrapConfiguration | undefined {
  const declarations = applicationProfileRoleBootstrapDeclarations(graph);
  if (declarations.length === 0) return undefined;
  if (!/^sha256:[a-f0-9]{64}$/u.test(profileDigest)
    || declarations.some(row => !profileNames.includes(row.profile))) return unavailable();
  const active = declarations.filter(row => row.profile === profile);
  // Inactive profiles neither inspect the caller's configuration object nor
  // introduce any candidate identity/tuple into their selected manifest.
  if (active.length && (!configuration || types.isProxy(configuration)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(configuration)))) return unavailable();
  const read = (reference: string): string => {
    if (!configuration) return unavailable();
    const descriptor = Object.getOwnPropertyDescriptor(configuration, reference);
    if (!descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, 'value') || !bounded(descriptor.value, 2048)) return unavailable();
    return descriptor.value;
  };
  const values = active.map(declaration => {
    const provider = graph.nodes.find(node => node.id === declaration.identityProviderNodeId);
    if (provider?.kind !== 'provider' || provider.interface !== 'IdentityProvider'
      || !selectedProviderNodeIds.includes(provider.id)) return unavailable();
    return Object.freeze({ declaration, identity: Object.freeze({ kind: declaration.identity.kind,
      id: read(declaration.identity.idReference), issuer: read(declaration.identity.issuerReference),
      subject: read(declaration.identity.subjectReference) }) });
  });
  const snapshot = { profile, profileDigest, declarationsDigest: digest(declarations), values: Object.freeze(values) };
  return Object.freeze({ ...snapshot, configurationDigest: digest(snapshot) });
}

// Retain the existing static-authority manifest revision encoding. This is a
// data projection; it creates no admitted principal, provider proof or grant.
function legacyStable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(legacyStable).join(',')}]`;
  return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${legacyStable(entry)}`).join(',')}}`;
}
function withRevision(manifest: ApplicationStaticAuthorityManifest): ApplicationStaticAuthorityManifest {
  const content = { application: manifest.application, identities: manifest.identities, permissions: manifest.permissions,
    roles: manifest.roles, grants: manifest.grants, roleBootstraps: manifest.roleBootstraps ?? [], outcomes: manifest.outcomes };
  return Object.freeze({ ...manifest, revision: `sha256:${createHash('sha256').update(legacyStable(content)).digest('hex')}` });
}
function compatible<T>(current: readonly T[], incoming: readonly T[], key: (value: T) => string): readonly T[] {
  const rows = new Map(current.map(value => [key(value), value]));
  for (const value of incoming) {
    const existing = rows.get(key(value));
    if (existing && canonicalJsonV1String(existing) !== canonicalJsonV1String(value)) return unavailable();
    rows.set(key(value), value);
  }
  return Object.freeze([...rows.values()].sort((a, b) => key(a).localeCompare(key(b))));
}
/** Only the private selected-owner wrapper calls this in production. Keeping
 * matching declarations outside the manifest permits worker-parent reproof. */
export function projectApplicationProfileRoleBootstrapManifest(
  graph: ApplicationGraph, snapshot: SelectedApplicationProfileRoleBootstrapConfiguration,
): ApplicationGraph {
  const declarations = applicationProfileRoleBootstrapDeclarations(graph);
  if (snapshot.declarationsDigest !== digest(declarations)
    && digest(snapshot.values.map(row => row.declaration)) !== digest(declarations)) return unavailable();
  return { ...graph, nodes: graph.nodes.map(node => {
    if (node.kind !== 'authorityManifest' || node.profileRoleBootstrapDeclarations === undefined) return node;
    const { profileRoleBootstrapDeclarations: _declarations, ...base } = node;
    const rows = snapshot.values;
    if (!rows.length) return base;
    const issuedBy: ApplicationIdentityReference = { id: `identity:${node.manifest.application}:application`, kind: 'service',
      issuer: `archimancy://${node.manifest.application}`, subject: 'application-authority' };
    const bootstraps: ApplicationStaticRoleBootstrapDefinition[] = rows.map(({ declaration, identity }) => {
      const role = node.manifest.roles.find(value => value.id === declaration.roleId);
      if (!role) return unavailable();
      return { id: `bootstrap:${node.manifest.application}:role:${role.name}`, roleId: role.id,
        identity, issuedBy, reason: declaration.reason };
    });
    const manifest = withRevision({ ...node.manifest,
      identities: compatible(node.manifest.identities, [...rows.map(row => row.identity), issuedBy], row => row.id),
      roleBootstraps: compatible(node.manifest.roleBootstraps ?? [], bootstraps, row => row.id) });
    return { ...base, manifest, profileRoleBootstrapDeclarations: Object.freeze(rows.map(row => row.declaration)) };
  }) };
}
