import { createHash } from 'node:crypto';
import { decodeApplicationPublicInvocationDeclarationV2 } from '@archimancy/core/admission';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';
import { decodePublicInvocationPolicyRecord } from '../src/public-invocation-policy-record.js';
import { createApplicationPublicInvocationPolicySet } from '../src/public-invocation-policy-projection.js';
import { applicationConfigurationBindingVersion, canonicalJsonV1String, type ApplicationOperationCatalog, type ApplicationOperationDescriptor } from '@archimancy/core';
import { expect, it } from 'vitest';
import { decodePublicInvocationNativeChildren, assertPublicInvocationNativeChildrenCatalog,
  assertPublicInvocationNativePermissionsCurrent } from '../src/public-invocation-native-child.js';
import { publicNativeChildFixture, publicNativeChildOperation } from './public-invocation-native-child-fixture.js';

const child = publicNativeChildFixture();
const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral',
  revision: 'catalog-1', digest: `sha256:${'c'.repeat(64)}`, state: 'active', operations: [publicNativeChildOperation()] };
const encode = (changes: Record<string, unknown> = {}) => JSON.stringify([{ ...child, ...changes }]);
function permissionRecord(changes: Record<string, unknown> = {}) {
  return JSON.stringify({ ...child.permission, apiVersion: 'archimancy.permission/v1alpha1', origin: 'application',
    manifestRevision: child.authorityManifestRevision, catalogRevision: catalog.revision, createdAt: '2026-01-01T00:00:00.000Z', ...changes });
}
it('round-trips closed native policy DATA with independently immutable permission and operation scopes', () => {
  const children = decodePublicInvocationNativeChildren(encode());
  expect(canonicalJsonV1String(children)).toBe(canonicalJsonV1String([child]));
  expect(Object.isFrozen(children)).toBe(true); expect(Object.isFrozen(children[0]?.permission.scope)).toBe(true);
  expect(Object.isFrozen(children[0]?.operationScope)).toBe(true);
  expect(() => assertPublicInvocationNativeChildrenCatalog(children, catalog)).not.toThrow();
  expect(children[0]).not.toHaveProperty('principal'); expect(children[0]).not.toHaveProperty('admitted');
});
it.each([
  { operationId: 'archimancy://models/Foreign/operations/create' }, { operationVersion: '' }, { authorityManifestRevision: 'caller-label' },
  { permission: { ...child.permission, grantable: true } }, { permission: { ...child.permission, authorizationUse: 'result-read' } },
  { permission: { ...child.permission, audiences: ['private'] } }, { permission: { ...child.permission, transports: ['event'] } },
  { permission: { ...child.permission, operationIds: [...child.permission.operationIds, 'archimancy://models/Other/operations/create'] } },
  { permission: { ...child.permission, id: 'permission:' } }, { unexpectedGrant: true },
])('rejects malformed/widened native-child policy %j', change => {
  expect(() => decodePublicInvocationNativeChildren(encode(change))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it.each(['principal', 'trusted-context', 'event', 'resource'])('rejects unproved scope reference source %s', source => {
  expect(() => decodePublicInvocationNativeChildren(encode({ permission: { ...child.permission,
    scope: { kind: 'compare', field: 'owner', operator: 'eq', value: { kind: 'reference', source, path: 'id' } } } })))
    .toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it('retains supported target/input scopes as DATA and refuses unsupported or oversized scope structures', () => {
  const scoped = { ...child.permission, scope: { kind: 'compare', field: 'id', operator: 'eq', value: { kind: 'reference', source: 'input', path: 'id' } } };
  expect(decodePublicInvocationNativeChildren(encode({ permission: scoped }))[0]?.permission.scope).toEqual(scoped.scope);
  let expression: unknown = { kind: 'all' }; for (let n = 0; n < 10; n++) expression = { kind: 'not', expression };
  for (const scope of [expression, { kind: 'relationship', from: 'private', name: 'owner', to: 'other', target: { kind: 'all' } },
    { kind: 'compare', field: '__proto__.id', operator: 'eq', value: { kind: 'literal', value: 'x' } },
    { kind: 'and', expressions: Array.from({ length: 17 }, () => ({ kind: 'all' })) }]) {
    expect(() => decodePublicInvocationNativeChildren(encode({ operationScope: scope }))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  }
});
it('rejects absent/duplicate/excessive child rows and bounded-byte overflow rather than silently dropping children', () => {
  for (const rows of [[], [child, child], Array.from({ length: 33 }, () => child)]) {
    expect(() => decodePublicInvocationNativeChildren(JSON.stringify(rows))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  }
  expect(() => decodePublicInvocationNativeChildren(' '.repeat(8193))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
const catalogChanges: readonly Partial<ApplicationOperationDescriptor>[] = [
  { version: 'changed-version' }, { kind: 'model.read' }, { kind: 'workflow.start' },
  { authority: { ...publicNativeChildOperation().authority, classification: 'public' } },
  { authority: { ...publicNativeChildOperation().authority, grantable: true } },
  { authority: { ...publicNativeChildOperation().authority, checks: ['execution'] } },
  { authority: { ...publicNativeChildOperation().authority, defaultScope: { kind: 'none', reason: 'changed scope' } } },
];
it.each(catalogChanges)('does not treat changed/public/query/unproved catalog child as eligible %j', change => {
  const changed = { ...catalog, operations: [{ ...publicNativeChildOperation(), ...change }] };
  expect(() => assertPublicInvocationNativeChildrenCatalog(decodePublicInvocationNativeChildren(encode()), changed))
    .toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it('requires the exact current application-owned permission through fixed existing authority SQL', async () => {
  const calls: { query: string; parameters: readonly unknown[] }[] = [];
  await assertPublicInvocationNativePermissionsCurrent({ async unsafe(query, parameters = []) {
    calls.push({ query, parameters }); return [{ document: permissionRecord() }];
  } }, 'neutral', catalog, decodePublicInvocationNativeChildren(encode()));
  expect(calls).toHaveLength(1); expect(calls[0]?.parameters).toEqual(['neutral', 'permission', child.permission.id]);
  expect(calls[0]?.query).toContain('SELECT document::text');
  expect(calls[0]?.query).not.toMatch(/INSERT|UPDATE|DELETE|CREATE/u);
});
it.each([
  { origin: 'runtime' }, { retiredAt: '2026-02-01T00:00:00.000Z' }, { manifestRevision: `sha256:${'e'.repeat(64)}` },
  { catalogRevision: 'other-catalog' }, { id: 'permission:other:wrong' }, { authorizationUse: 'result-read' },
  { grantable: true }, { audiences: [] }, { transports: ['http', 'event'] }, { scope: { kind: 'none', reason: 'withdrawn' } },
  { lifecycleOwner: 'different-source-owner' }, { createdAt: 'not-a-time' },
])('refuses changed/retired/foreign current permission %j', async change => {
  await expect(assertPublicInvocationNativePermissionsCurrent({ async unsafe() { return [{ document: permissionRecord(change) }]; } },
    'neutral', catalog, decodePublicInvocationNativeChildren(encode()))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it('refuses missing/duplicate/read-failed permission observations, never interpreting failure as authorization', async () => {
  const children = decodePublicInvocationNativeChildren(encode()), cause = new Error('NEUTRAL_PERMISSION_READ_FAILED');
  for (const rows of [[], [{ document: permissionRecord() }, { document: permissionRecord() }], [{ document: null }]]) {
    await expect(assertPublicInvocationNativePermissionsCurrent({ async unsafe() { return rows; } }, 'neutral', catalog, children))
      .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  }
  await expect(assertPublicInvocationNativePermissionsCurrent({ async unsafe() { throw cause; } }, 'neutral', catalog, children)).rejects.toBe(cause);
  let reads = 0;
  await assertPublicInvocationNativePermissionsCurrent({ async unsafe() { reads++; return []; } }, 'neutral', catalog, undefined);
  expect(reads).toBe(0);
});

function rootDeclaration(nativePermissionIds: unknown = [child.permission.id]) {
  const contract = publicPolicyContractFixture();
  return { apiVersion: 'archimancy.public-invocation-declaration/v2', operationId: 'archimancy://http/api/operations/submit',
    enabled: true, transport: contract.transport, credentialHandling: contract.credentialHandling,
    origin: { apiVersion: applicationConfigurationBindingVersion, kind: 'config', source: 'environment', reference: 'PUBLIC_ORIGIN',
      valueType: 'url', required: true, urlProtocols: ['https:'] },
    allowLoopbackHttp: false, maximumLifetimeMs: 5000, budgets: contract.budgets, replay: contract.replay,
    resultVisibility: contract.resultVisibility, effects: contract.effects, nativePermissionIds };
}
function policyWithChildren(nativeChildren: unknown) {
  const content = { ...publicPolicyContractFixture(), apiVersion: 'archimancy.public-invocation-policy/v2', application: 'neutral',
    catalogRevision: catalog.revision, catalogDigest: catalog.digest, operationId: 'archimancy://http/api/operations/submit',
    operationVersion: 'root-1', policyRevision: 'policy-1', origin: 'https://public.example.test', allowLoopbackHttp: false,
    enabled: true, maximumLifetimeMs: 5000, nativeChildren };
  return { ...content, policyDigest: `sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}` };
}
it('retains bounded explicit permission IDs as declaration DATA, without accepting malformed/duplicate/empty lists', () => {
  expect(decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(rootDeclaration())).nativePermissionIds).toEqual([child.permission.id]);
  for (const ids of [[], [child.permission.id, child.permission.id], ['permission:'], ['permission:bad\nvalue'],
    [true], Array.from({ length: 33 }, (_, n) => 'permission:neutral:' + n)]) {
    expect(() => decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(rootDeclaration(ids)))).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  }
});
it('binds all child purpose/scope/manifest/version bytes into the existing expected policy digest', () => {
  const initial = policyWithChildren([child]);
  expect(decodePublicInvocationPolicyRecord(JSON.stringify(initial), initial.policyDigest).nativeChildren).toEqual([child]);
  const changed = policyWithChildren([{ ...child, operationVersion: 'different-child-version' }]);
  expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(changed), initial.policyDigest)).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  expect(() => decodePublicInvocationPolicyRecord(JSON.stringify({ ...changed, policyDigest: initial.policyDigest }))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it('refuses noncanonical child ordering instead of returning normalized content with a digest covering different bytes', () => {
  const next = { ...child, operationId: 'archimancy://models/Second/operations/create',
    permission: { ...child.permission, id: 'permission:neutral:second-create', operationIds: ['archimancy://models/Second/operations/create'] } };
  const rows = [child, next].sort((left, right) => left.operationId < right.operationId ? 1 : -1);
  expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policyWithChildren(rows)))).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
it('requires exact declaration-to-child permission equality even for pure policy projection', () => {
  const root = { ...publicNativeChildOperation(), id: 'archimancy://http/api/operations/submit' as const, version: 'root-1', name: 'submit',
    kind: 'http.route' as const, authority: { classification: 'public' as const, grantable: false, delegable: false,
      checks: ['admission', 'execution', 'pre-commit'] as const, defaultScope: { kind: 'all' as const } },
    transports: [{ id: 'submit', transport: 'http' as const, route: { name: 'submit', method: 'POST' as const, path: '/submit' } }],
    placement: { nodeId: 'server.api', runtime: 'server' as const } };
  const complete = { ...catalog, state: 'proposed' as const, operations: [root, publicNativeChildOperation()] };
  const declaration = decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(rootDeclaration()));
  const input = { declaration, origin: 'https://public.example.test', policyRevision: 'child-purpose-1', nativeChildren: [child] };
  expect(createApplicationPublicInvocationPolicySet(complete, [input]).policies[0]?.nativeChildren).toEqual([child]);
  const { nativeChildren: _children, ...withoutChildren } = input;
  expect(() => createApplicationPublicInvocationPolicySet(complete, [withoutChildren])).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  const { nativePermissionIds: _discard, ...without } = rootDeclaration();
  expect(() => createApplicationPublicInvocationPolicySet(complete, [{ ...input,
    declaration: decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(without)) }])).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
});
