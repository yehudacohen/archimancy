// typecast-file-boundary: the generated hub modules are imported at run time and typed by this test.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import {
  analyzeApplicationSatellite,
  applicationSatelliteManifest,
  applicationSatellitePlanSection,
  prepareApplicationSatellites,
  renderApplicationSatellitePlan,
  type SatelliteDiagnosticCode,
} from '../src/application-satellites/index.js';

const fixture = fileURLToPath(new URL('./fixtures/satellite-hub/', import.meta.url));
const hubEntry = join(fixture, 'src/index.ts');
const fieldEntry = join(fixture, 'satellites/field/satellite.ts');
const scratch: string[] = [];

afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A hub root beside the fixture with the fixture's hub sources and one satellite written from `source`. */
function hubWithSatellite(name: string, source: string, extra: Readonly<Record<string, string>> = {}): { root: string; entry: string } {
  const root = mkdtempSync(join(fixture, '..', '.satellite-hub-'));
  scratch.push(root);
  cpSync(join(fixture, 'src'), join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'neutral-satellite-hub-variant', version: '2.0.0', private: true, type: 'module' }));
  mkdirSync(join(root, 'satellites', name), { recursive: true });
  writeFileSync(join(root, 'satellites', name, 'satellite.ts'), source);
  for (const [path, contents] of Object.entries(extra)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return { root, entry: join(root, 'satellites', name, 'satellite.ts') };
}

const header = `import { satellite } from '@archimancy/archimancy';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';
export const probe = satellite(hub, 'probe', { role: FieldOperator });
`;

function codesOf(source: string, extra?: Readonly<Record<string, string>>): readonly SatelliteDiagnosticCode[] {
  const { root, entry } = hubWithSatellite('probe', source, extra);
  return analyzeApplicationSatellite({ entry, root }).diagnostics.map(diagnostic => diagnostic.code);
}

describe('pass 1: the satellite manifest, from source alone', () => {
  test('infers calls, pulls, the relay manifest and local events, and names the release by the hub version and a source digest', () => {
    const analysis = analyzeApplicationSatellite({ entry: fieldEntry, root: fixture });
    expect(analysis.diagnostics).toEqual([]);
    const manifest = applicationSatelliteManifest(analysis, { root: fixture, version: '1.4.0' });
    expect(manifest).toMatchObject({
      name: 'field',
      entry: 'satellites/field/satellite.ts',
      membersModule: 'src/members.ts',
      role: { export: 'FieldOperator', module: 'src/roles.ts' },
      scope: { workspace: 'workspaceId' },
      calls: ['SiteSummary'],
      pulls: [{ member: 'Visits', subscriptions: ['field.acceptVisit'], predicates: { 'field.acceptVisit': expect.stringMatching(/^\(function openSites\(event, \{ me \}\) \{/u) } }],
      relay: [{ eventId: 'neutral.reading-taken.v1', name: 'neutral.reading-taken', version: 'v1', export: 'ReadingTaken', module: 'src/contracts.ts' }],
      localEvents: ['field.reading-noted.v1'],
      usesMe: false,
    });
    expect(manifest.release).toMatch(/^1\.4\.0\+[0-9a-f]{12}$/u);
    // Root-relative inputs: the same sources give the same release from another checkout.
    const copy = hubWithSatellite('field', '');
    cpSync(join(fixture, 'satellites/field'), join(copy.root, 'satellites/field'), { recursive: true });
    const again = applicationSatelliteManifest(analyzeApplicationSatellite({ entry: copy.entry, root: copy.root }), { root: copy.root, version: '1.4.0' });
    expect(again.release).toBe(manifest.release);
  });

  test.each<[string, string, SatelliteDiagnosticCode, Readonly<Record<string, string>>?]>([
    ['a declaration without a namespace hub', `import { satellite } from '@archimancy/archimancy';\nimport { SiteSummary } from '../../src/members.js';\nimport { FieldOperator } from '../../src/roles.js';\nexport const probe = satellite(SiteSummary, 'probe', { role: FieldOperator });\n`, 'SATELLITE_DECLARATION_INVALID'],
    ['dynamic hub access', `${header}const name = 'SiteSummary';\nexport const call = async (context: any) => context.hub[name]();\n`, 'SATELLITE_DYNAMIC_HUB_ACCESS'],
    ['passing the hub on', `${header}declare function helper(value: unknown): void;\nexport const call = (context: any) => helper(context.hub);\n`, 'SATELLITE_HUB_ESCAPES'],
    ['a hub call inside an operation', `${header}declare const Model: any;\nexport const Op = Model.operation('op', {}, async (input: any, context: any) => { await context.hub.SiteSummary({}); });\n`, 'SATELLITE_HUB_CALL_IN_TRANSACTION'],
    ['an unnamed pulled handler', `${header}probe.hub.Visits.onEvent(async () => {});\n`, 'SATELLITE_SUBSCRIPTION_HANDLER_UNNAMED'],
    ['a pulled predicate that reads the satellite\'s own state', `${header}const closed = 'site-closed';\nprobe.hub.Visits.where(function open(event: any) { return event.detail.siteId !== closed; }).onEvent(async function take() {});\n`, 'SATELLITE_PREDICATE_INVALID'],
    ['an unnamed pulled predicate', `${header}probe.hub.Visits.where((event: any) => true).onEvent(async function take() {});\n`, 'SATELLITE_PREDICATE_INVALID'],
    ['two pulled handlers with one name', `${header}probe.hub.Visits.onEvent(async function take() {});\nprobe.hub.Visits.onEvent({}, async function take() {});\n`, 'SATELLITE_SUBSCRIPTION_ID_CONFLICT'],
    ['a relayed contract that imports the hub', `${header}import { Leaky } from '../../src/leaky-contracts.js';\ndeclare const Model: any;\nexport const Op = Model.operation('op', { events: [Leaky] }, async () => {});\n`, 'SATELLITE_CONTRACTS_MODULE_INVALID',
      { 'src/leaky-contracts.ts': `import { event, type } from '@archimancy/archimancy';\nimport { RenameSite } from './members.js';\nexport const Leaky = event('neutral.leaky.v1', { payload: type({ id: 'string' }) });\nexport const keep = RenameSite;\n` }],
  ])('refuses %s', (_label, source, code, extra) => {
    expect(codesOf(source, extra)).toContain(code);
  });
});

describe('pass 2: the generated hub entry', () => {
  test('binds the relayed contract to its satellite before any hub module runs, and generates a role whose grant is exactly what the satellite uses', async () => {
    const prepared = prepareApplicationSatellites({ entrypoint: hubEntry });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    expect(prepared.entrypoint).toBe(join(fixture, 'src/index.satellite-hub.ts'));
    const [manifest] = prepared.manifests;
    expect(manifest?.release).toMatch(/^1\.4\.0\+[0-9a-f]{12}$/u);

    // static-import-exception: generated modules exist only after this test prepares or builds them.
    const hub = await import(prepared.entrypoint) as Record<string, unknown> & { satelliteReleases: readonly { generatedRole?: string; grant: readonly unknown[] }[] };
    // static-import-exception: generated modules exist only after this test prepares or builds them.
    const archimancy = await import('@archimancy/archimancy');
    // static-import-exception: temp fixture contracts module is written per test run.
    const contracts = await import(join(fixture, 'src/contracts.ts'));
    expect(archimancy.applicationSatelliteEventProducer(contracts.ReadingTaken)).toEqual({ kind: 'satellite', id: 'field' });

    const [release] = hub.satelliteReleases;
    expect(release).toMatchObject({
      satellite: 'field',
      release: manifest?.release,
      operatorRole: 'field-operator',
      generatedRole: `satellite:field@${manifest?.release}`,
      relay: ['neutral.reading-taken'],
    });
    expect(release?.grant).toEqual([
      { member: 'neutral.reading-taken.v1', use: 'emit', target: 'neutral.reading-taken.v1', scope: 'certificate' },
      { member: 'Visits', use: 'pull', target: ['field.acceptVisit'], scope: { scope: 'workspace' } },
      expect.objectContaining({ member: 'SiteSummary', use: 'query' }),
    ]);

    // The generated role holds exactly the query permission, not the operator role's RenameSite.
    const authority = archimancy.applicationGraphFor(hub.application as object)?.nodes.find(node => node.kind === 'authorityManifest');
    if (authority?.kind !== 'authorityManifest') throw new Error('Expected the hub authority manifest.');
    const roles = authority.manifest.roles;
    const operator = roles.find(role => role.name === 'field-operator');
    const generated = roles.find(role => role.name === release?.generatedRole);
    expect(operator?.permissionIds).toHaveLength(2);
    expect(generated?.permissionIds).toHaveLength(1);
    const permission = authority.manifest.permissions.find(candidate => candidate.id === generated?.permissionIds[0]);
    expect(permission?.operationIds).toEqual([expect.stringContaining('siteSummary')]);
    expect(operator?.permissionIds).toContain(generated?.permissionIds[0]);

    const plan = renderApplicationSatellitePlan(prepared.manifests, hub.satelliteReleases as never, { field: { composed: ['store:pglite', 'operations', 'processors', 'outbox-relay'], stubs: ['SiteSummary', 'Visits'] } });
    expect(plan).toContain(`satellite field@${manifest?.release} (role field-operator, scope workspace=workspaceId)`);
    expect(plan).toContain(`inferred grant -> generated role satellite:field@${manifest?.release}`);
    expect(plan).toMatch(/SiteSummary\s+query\s+scope as the operator role/u);
    expect(plan).toMatch(/Visits\s+pull\s+scope workspace/u);
    expect(plan).toMatch(/neutral\.reading-taken\.v1\s+emit\s+context from certificate/u);
    expect(plan).toContain('bundle: 2 hub stubs (SiteSummary, Visits), no hub server code');
    // `archimancy plan` appends the same section from the hub entry alone.
    const section = await applicationSatellitePlanSection(hubEntry);
    expect(section).toContain(`inferred grant -> generated role satellite:field@${manifest?.release}`);
    const plain = mkdtempSync(join(fixture, '..', 'plain-hub-'));
    scratch.push(plain);
    writeFileSync(join(plain, 'index.ts'), 'export const plain = true;\n');
    expect(await applicationSatellitePlanSection(join(plain, 'index.ts'))).toBeUndefined();

    // Defect #1: a non-hub secondary entry (e.g. an operator entry) in a hub package is not wrapped.
    const operatorEntry = join(fixture, 'src/operator-secondary.ts');
    writeFileSync(operatorEntry, 'export const operatorOnly = true;\n');
    try {
      const secondary = prepareApplicationSatellites({ entrypoint: operatorEntry, root: fixture });
      expect(secondary).toEqual({ ok: true, entrypoint: operatorEntry, hubEntrypoint: operatorEntry, manifests: [] });
    } finally {
      rmSync(operatorEntry, { force: true });
    }
  }, 60_000);

  test('refuses a satellite that reaches a hub member its operator role can never use', async () => {
    const { root } = hubWithSatellite('field', `import { satellite } from '@archimancy/archimancy';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';
export const field = satellite(hub, 'field', { role: FieldOperator });
export async function retire(siteId: string, context: any) { await context.hub.RetireSite({ request: { siteId } }); }
`);
    const prepared = prepareApplicationSatellites({ entrypoint: join(root, 'src/index.ts') });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    // static-import-exception: generated modules exist only after this test prepares or builds them.
    await expect(import(prepared.entrypoint)).rejects.toThrow(/SATELLITE_HUB_MEMBER_NOT_GRANTED: satellite field calls hub member RetireSite/u);
  }, 60_000);

  test('refuses a second satellite relaying the same contract', () => {
    const { root } = hubWithSatellite('field', `import { satellite } from '@archimancy/archimancy';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';
import { ReadingTaken } from '../../src/contracts.js';
export const field = satellite(hub, 'field', { role: FieldOperator });
declare const Model: any;
export const Op = Model.operation('op', { events: [ReadingTaken] }, async () => {});
`, {
      'satellites/other/satellite.ts': `import { satellite } from '@archimancy/archimancy';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';
import { ReadingTaken } from '../../src/contracts.js';
export const other = satellite(hub, 'other', { role: FieldOperator });
declare const Model: any;
export const Op = Model.operation('op', { events: [ReadingTaken] }, async () => {});
`,
    });
    const prepared = prepareApplicationSatellites({ entrypoint: join(root, 'src/index.ts') });
    expect(prepared).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: 'SATELLITE_EVENT_PRODUCER_CONFLICT' })] });
  });
});
