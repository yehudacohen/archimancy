// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, config, secret, IdentityProvider } from '@archimancy/archimancy';
import type { ApplicationGraph } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { captureDiscoveredApplicationProfileAuthority, inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority, materializeSelectedApplicationInstallationGraph,
  projectSelectedApplicationProfileRoleBootstraps, selectedApplicationImplementationPlanAuthority } from '../src/application-profile-authority.js';

import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const Accounts = IdentityProvider.named('accounts');
const references = () => ({ kind: 'human' as const, id: config.env('OPERATOR_ID'),
  issuer: config.env('OPERATOR_ISSUER'), subject: config.env('OPERATOR_SUBJECT') });
const configured = { OPERATOR_ID: 'neutral-operator', OPERATOR_ISSUER: 'https://identity.example.test',
  OPERATOR_SUBJECT: 'neutral-subject' };
function manifest(graph: ApplicationGraph) {
  const node = graph.nodes.find(node => node.kind === 'authorityManifest');
  if (node?.kind !== 'authorityManifest') throw new Error('NEUTRAL_AUTHORITY_MISSING');
  return node;
}
function fixture(profile = 'local', concrete = false, reason?: string) {
  const application = app('neutral-profile-bootstrap');
  const identity = IdentityProvider.fromEvidence(async () => undefined);
  application.profile('local', selected => selected.provide(Accounts, identity));
  application.profile('hosted', selected => selected.provide(Accounts, identity));
  application.inject(Accounts);
  const role = application.role('operator');
  if (concrete) role.bootstrap({ kind: 'human', id: configured.OPERATOR_ID,
    issuer: configured.OPERATOR_ISSUER, subject: configured.OPERATOR_SUBJECT }, reason ? { reason } : {});
  else role.bootstrapFromProfile('local', Accounts, references(), reason ? { reason } : {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('NEUTRAL_GRAPH_MISSING');
  const plan = application.implementationPlan(profile);
  captureDiscoveredApplicationProfileAuthority(graph);
  const selection = applicationImplementationGraphSelection(graph, plan);
  const bindings = selection.bindings.map(binding => {
    const implementation = plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION_MISSING');
    return { ...binding, profileDigest: plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  return { application, role, graph, plan, selection, bindings, profile };
}
function select(owned: ReturnType<typeof fixture>, values: Readonly<Record<string, string | undefined>> | undefined = configured) {
  expect(inheritSelectedApplicationAssemblyProfileAuthority(owned.graph, owned.selection.graph,
    owned.profile, ['local', 'hosted'], owned.bindings, owned.plan, values)).toBe(true);
  return owned.selection.graph;
}

it('keeps profile intent outside the shared manifest and preserves it through later policy changes', () => {
  const application = app('neutral-registration-only');
  const role = application.role('operator');
  const before = applicationGraphFor(application.composition);
  if (!before) throw new Error('NEUTRAL_GRAPH_MISSING');
  const shared = structuredClone(manifest(before).manifest);
  role.bootstrapFromProfile('local', Accounts, references());
  const pending = applicationGraphFor(application.composition);
  if (!pending) throw new Error('NEUTRAL_GRAPH_MISSING');
  expect(manifest(pending).manifest).toEqual(shared);
  expect(manifest(pending).profileRoleBootstrapDeclarations).toHaveLength(1);
  role.bootstrapFromProfile('local', Accounts, references());
  application.role('reader'); application.serviceIdentity('worker');
  const later = applicationGraphFor(application.composition);
  if (!later) throw new Error('NEUTRAL_GRAPH_MISSING');
  expect(manifest(later).profileRoleBootstrapDeclarations).toHaveLength(1);
  expect(manifest(later).manifest.roleBootstraps).toEqual([]);
  expect(manifest(later).manifest.grants).toEqual([]);
  expect(JSON.stringify(later)).not.toContain(configured.OPERATOR_SUBJECT);
});

it('projects exactly the existing concrete bootstrap ABI only after genuine selection and leaves grants unchanged', () => {
  const owned = fixture(), original = structuredClone(manifest(owned.graph).manifest);
  const graph = projectSelectedApplicationProfileRoleBootstraps(select(owned));
  expect(manifest(graph).manifest).toEqual(manifest(fixture('local', true).graph).manifest);
  expect(manifest(graph).manifest.grants).toEqual([]);
  expect(manifest(owned.graph).manifest).toEqual(original);
  expect(manifest(graph).profileRoleBootstrapDeclarations).toHaveLength(1);
  expect(projectSelectedApplicationProfileRoleBootstraps(graph)).toEqual(graph);
});

it('does not read configuration or emit the Local identity/tuple for another selected profile', () => {
  let reads = 0;
  const values = new Proxy({}, { get() { reads++; throw new Error('UNEXPECTED_CONFIG_GET'); },
    getOwnPropertyDescriptor() { reads++; throw new Error('UNEXPECTED_CONFIG_DESCRIPTOR'); },
    getPrototypeOf() { reads++; throw new Error('UNEXPECTED_CONFIG_PROTOTYPE'); } });
  const owned = fixture('hosted');
  const graph = projectSelectedApplicationProfileRoleBootstraps(select(owned, values));
  expect(reads).toBe(0);
  expect(manifest(graph).profileRoleBootstrapDeclarations).toBeUndefined();
  expect(manifest(graph).manifest.roleBootstraps).toEqual([]);
  expect(manifest(graph).manifest.grants).toEqual([]);
  expect(JSON.stringify(graph)).not.toContain(configured.OPERATOR_SUBJECT);
});

it.each(['missing', 'inherited', 'getter', 'nonenumerable', 'proxy', 'oversize', 'control'])(
  'refuses %s selected configuration without invoking accessors', mode => {
    let reads = 0;
    let values: Readonly<Record<string, string | undefined>> = { ...configured };
    if (mode === 'missing') values = {};
    if (mode === 'inherited') values = Object.create(configured);
    if (mode === 'getter') values = Object.defineProperty({ ...configured }, 'OPERATOR_ID',
      { enumerable: true, get() { reads++; return configured.OPERATOR_ID; } });
    if (mode === 'nonenumerable') values = Object.defineProperty({ ...configured }, 'OPERATOR_ID',
      { enumerable: false, value: configured.OPERATOR_ID });
    if (mode === 'proxy') values = new Proxy(configured, { get() { reads++; return 'unexpected'; } });
    if (mode === 'oversize') values = { ...configured, OPERATOR_SUBJECT: 's'.repeat(2049) };
    if (mode === 'control') values = { ...configured, OPERATOR_SUBJECT: 'subject\n' };
    expect(() => select(fixture(), values)).toThrow('PROFILE_ROLE_BOOTSTRAP_SELECTED_CONFIGURATION_REQUIRED');
    expect(reads).toBe(0);
  });

it('requires an exact selected provider/plan, not a copied graph or the installation discriminator', () => {
  const owned = fixture();
  expect(() => projectSelectedApplicationProfileRoleBootstraps(owned.selection.graph)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  const selected = select(owned);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(structuredClone(selected))).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  const changed = { ...selected, nodes: selected.nodes.map(node => node.kind === 'provider'
    && node.config?.assemblyBinding ? { ...node, config: { ...node.config, selectedCallbackRuntimeDigest: `sha256:${'f'.repeat(64)}` } } : node) };
  expect(inheritApplicationProfileAuthority(selected, changed)).toBe(true);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(changed)).toThrow('callback runtime digest');
  const missing = fixture();
  expect(() => inheritSelectedApplicationAssemblyProfileAuthority(missing.graph, missing.selection.graph,
    'local', ['local', 'hosted'], missing.bindings, undefined, configured)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  const wrong = fixture();
  expect(() => inheritSelectedApplicationAssemblyProfileAuthority(wrong.graph, wrong.selection.graph,
    'hosted', ['local', 'hosted'], wrong.bindings, wrong.plan, configured)).toThrow('exact selected implementation plan');
  const other = fixture();
  expect(() => inheritApplicationProfileAuthority(other.graph, selected)).toThrow('across application owners');
});

it('rejects mismatched identity-provider qualification and unknown authored profile before projecting eligibility', () => {
  for (const [profile, token] of [['unknown', Accounts], ['local', IdentityProvider.named('other')]] as const) {
    const owned = fixture();
    // Replace only this test role's inert declaration through an independent authoring instance.
    const application = app('neutral-invalid-profile');
    application.profile('local', selected => selected.provide(Accounts, IdentityProvider.fromEvidence(async () => undefined)));
    application.inject(Accounts); application.role('operator').bootstrapFromProfile(profile, token, references());
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('NEUTRAL_GRAPH_MISSING');
    const plan = application.implementationPlan('local');
    captureDiscoveredApplicationProfileAuthority(graph);
    const selection = applicationImplementationGraphSelection(graph, plan);
    const bindings = selection.bindings.map(binding => ({ ...binding, profileDigest: plan.profile.digest,
      configurationDigest: plan.implementations.find(value => value.id === binding.implementationId)!.identity.configurationDigest }));
    expect(() => inheritSelectedApplicationAssemblyProfileAuthority(graph, selection.graph,
      'local', ['local'], bindings, plan, configured)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
    expect(manifest(owned.graph).manifest.roleBootstraps).toEqual([]);
  }
});

it('revokes old selected projections when the same owner changes bootstrap policy, even after restoration', () => {
  const owned = fixture(); const selected = select(owned);
  const authority = manifest(owned.graph), original = authority.manifest;
  Object.defineProperty(authority, 'manifest', { configurable: true, value: { ...original,
    roles: [...original.roles, { id: 'role:neutral-profile-bootstrap:auditor', name: 'auditor', permissionIds: [] }] } });
  captureDiscoveredApplicationProfileAuthority(owned.graph);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(selected)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  Object.defineProperty(authority, 'manifest', { configurable: true, value: original });
  captureDiscoveredApplicationProfileAuthority(owned.graph);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(selected)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
});

it('snapshots declared values only and preserves literal installation-expression strings through lowering', async () => {
  const reason = 'Literal ${schema.spec.name} is policy text.';
  const owned = fixture('local', false, reason);
  const values = { ...configured, OPERATOR_SUBJECT: '${schema.spec.name}', UNUSED_PRIVATE: 'never-projected' };
  const selected = select(owned, values); values.OPERATOR_SUBJECT = 'changed-after-selection';
  const materialized = await materializeSelectedApplicationInstallationGraph(selected, { name: 'replacement' });
  const graph = projectSelectedApplicationProfileRoleBootstraps(materialized);
  expect(manifest(graph).manifest.roleBootstraps?.[0]).toMatchObject({ reason, identity: { subject: '${schema.spec.name}' } });
  expect(JSON.stringify(graph)).not.toContain('never-projected');
  const other = fixture('hosted', false, reason);
  const inactive = projectSelectedApplicationProfileRoleBootstraps(
    await materializeSelectedApplicationInstallationGraph(select(other, {}), {}));
  expect(manifest(inactive).manifest.roleBootstraps).toEqual([]);
});

it('reproofs worker-style serialized active declarations using a new owner/configuration instead of a portable grant', () => {
  const graph = projectSelectedApplicationProfileRoleBootstraps(select(fixture()));
  const copy: ApplicationGraph = structuredClone(graph);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(copy)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
  captureDiscoveredApplicationProfileAuthority(copy);
  const owned = fixture();
  expect(inheritSelectedApplicationAssemblyProfileAuthority(copy, copy, 'local', ['local'], owned.bindings, owned.plan, configured)).toBe(true);
  expect(projectSelectedApplicationProfileRoleBootstraps(copy)).toEqual(graph);
  const conflicting: ApplicationGraph = structuredClone(graph);
  captureDiscoveredApplicationProfileAuthority(conflicting);
  expect(inheritSelectedApplicationAssemblyProfileAuthority(conflicting, conflicting, 'local', ['local'], owned.bindings, owned.plan,
    { ...configured, OPERATOR_SUBJECT: 'different' })).toBe(true);
  expect(() => projectSelectedApplicationProfileRoleBootstraps(conflicting)).toThrow('SELECTED_CONFIGURATION_REQUIRED');
});

it('refuses conflicting static/profile eligibility and secret, optional or nonstring references at authoring', () => {
  const owned = fixture();
  expect(() => owned.role.bootstrap({ kind: 'human', id: 'other', issuer: 'issuer', subject: 'subject' })).toThrow('DECLARATION_REQUIRED');
  expect(() => owned.role.bootstrapFromProfile('local', Accounts, { ...references(), subject: config.env('OTHER_SUBJECT') })).toThrow('DECLARATION_REQUIRED');
  const concrete = fixture('local', true);
  expect(() => concrete.role.bootstrapFromProfile('local', Accounts, references())).toThrow('DECLARATION_REQUIRED');
  const role = app('neutral-invalid-references').role('operator');
  expect(() => role.bootstrapFromProfile('local', Accounts, { ...references(),
    // @ts-expect-error Secrets cannot become nonsecret bootstrap eligibility configuration.
    subject: secret.env('SECRET_SUBJECT') })).toThrow('DECLARATION_REQUIRED');
  expect(() => role.bootstrapFromProfile('local', Accounts, { ...references(),
    // @ts-expect-error Optional references cannot declare the exact bootstrap identity.
    subject: config.env.optional('OPTIONAL_SUBJECT') })).toThrow('DECLARATION_REQUIRED');
  expect(() => role.bootstrapFromProfile('local', Accounts, { ...references(),
    // @ts-expect-error Numeric configuration is not an identity reference.
    subject: config.env.integer('NUMERIC_SUBJECT', { default: 1 }) })).toThrow('DECLARATION_REQUIRED');
});

// This integration control needs a normal current compiler build: discovery's
// owned Worker loads the emitted compiler, not Vitest's parent Source aliases.
it('recaptures the real emitted Worker before requiring its private source-owner binding proof', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-profile-bootstrap-'));
  const entrypoint = join(root, 'application.ts');
  try {
    await writeFile(entrypoint, `import { app, config, IdentityProvider } from '@archimancy/archimancy';
      const application = app('neutral-worker-bootstrap');
      const Accounts = IdentityProvider.named('accounts');
      const identity = IdentityProvider.fromEvidence(async () => undefined);
      application.profile('local', profile => profile.provide(Accounts, identity));
      application.profile('hosted', profile => profile.provide(Accounts, identity));
      application.inject(Accounts);
      application.role('operator').bootstrapFromProfile('local', Accounts, {
        kind: 'human', id: config.env('OPERATOR_ID'), issuer: config.env('OPERATOR_ISSUER'), subject: config.env('OPERATOR_SUBJECT'),
      });
      export const composition = application.composition;`, { mode: 0o600 });
    for (const profile of ['local', 'hosted']) {
      const result = await discoverApplicationGraphWithExports(entrypoint, 'composition', {
        profile, configuration: profile === 'local' ? configured : {}, isolation: 'worker', timeoutMs: 30_000,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('NEUTRAL_WORKER_DISCOVERY_REFUSED');
      expect(selectedApplicationImplementationPlanAuthority(result.value.graph)).toEqual(result.value.selectedImplementationPlan);
      expect(result.value.selectedImplementationPlan?.profile.id).toBe(profile);
      const node = manifest(result.value.graph);
      expect(node.manifest.grants).toEqual([]);
      if (profile === 'local') {
        expect(node.manifest.roleBootstraps).toHaveLength(1);
        expect(node.manifest.roleBootstraps?.[0]?.identity).toEqual({ kind: 'human', id: configured.OPERATOR_ID,
          issuer: configured.OPERATOR_ISSUER, subject: configured.OPERATOR_SUBJECT });
      } else {
        expect(node.manifest.roleBootstraps).toEqual([]);
        expect(node.profileRoleBootstrapDeclarations).toBeUndefined();
        expect(JSON.stringify(node)).not.toContain(configured.OPERATOR_ID);
      }
    }
    const missing = await discoverApplicationGraphWithExports(entrypoint, 'composition', {
      profile: 'local', configuration: {}, isolation: 'worker', timeoutMs: 30_000,
    });
    expect(missing.ok).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
