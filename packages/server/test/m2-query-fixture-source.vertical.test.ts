// In-process template/TypeScript-parse checks. No isolated discovery, build,
// allocation, port scan, credential read, application or provider effect runs.
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { type M2QueryFixtureAllocation, m2QueryFixturePrefix,renderM2QueryFixtureSource } from './fixtures/m2-query-fixture-source.js';

const template = await readFile(new URL('./fixtures/m2-authenticated-query-application.ts', import.meta.url), 'utf8');
function allocation(): M2QueryFixtureAllocation { return { application: 'neutral-owned-pair', namespace: 'neutral-owned-system',
  eventLogName: 'neutral-owned-events', hostName: 'neutral-owned-host', cursorPrefix: 'neutral-owned',
  hostPort: 26001, alphaPort: 26002, betaPort: 26003, postgres: { context: 'qualified-fixture-context',
    image: 'docker.io/library/postgres@sha256:' + 'b'.repeat(64), port: 26004, containerName: 'neutral-owned-postgres', volumeName: 'neutral-owned-data' } }; }
it('renders every physical/name/audience literal consistently without changing the response-only edit seam', () => {
  const source = renderM2QueryFixtureSource(template, allocation());
  expect(source).not.toContain("'native-m2-query'"); expect(source).not.toContain('inert-m2-daemon');
  expect(source.match(/audience: \["neutral-owned-pair"\]/gu)).toHaveLength(2);
  for (const port of [26001, 26002, 26003, 26004]) expect(source).toContain('port: ' + port);
  for (const name of ['neutral-owned-events', 'neutral-owned-postgres', 'neutral-owned-data', 'neutral-owned-alpha-cursors', 'neutral-owned-beta-cursors']) expect(source).toContain(JSON.stringify(name));
  expect(source).toContain('IdentityProvider.fromEvidence(authenticateM2Fixture');
  expect(source.match(/alpha-initial/gu)).toHaveLength(1); expect(source.match(/beta-unchanged/gu)).toHaveLength(1);
  const parsed = ts.createSourceFile('neutral.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  expect(parsed.statements.length).toBeGreaterThan(10);
  const options = { noLib: true, noResolve: true, noEmit: true };
  const base = ts.createCompilerHost(options);
  const program = ts.createProgram([parsed.fileName], options, { ...base,
    getSourceFile: name => name.endsWith(parsed.fileName) ? parsed : undefined,
    fileExists: name => name.endsWith(parsed.fileName), readFile: () => undefined,
    writeFile: () => { throw new Error('MUST_NOT_EMIT'); },
  });
  expect(program.getSyntacticDiagnostics()).toEqual([]);
  expect(source).not.toContain("'a'.repeat(64)");
});
it('renders independent lifetimes with separate explicit physical identities and the same query semantics', () => {
  const first = renderM2QueryFixtureSource(template, allocation()), next = allocation();
  const second = renderM2QueryFixtureSource(template, { ...next, application: 'neutral-next-pair', namespace: 'neutral-next-system',
    eventLogName: 'neutral-next-events', hostName: 'neutral-next-host', cursorPrefix: 'neutral-next',
    hostPort: 26101, alphaPort: 26102, betaPort: 26103,
    postgres: { ...next.postgres, port: 26104, containerName: 'neutral-next-postgres', volumeName: 'neutral-next-data' } });
  expect(second).not.toBe(first); expect(second).toContain('alpha-initial'); expect(second).toContain('beta-unchanged');
  expect(second).not.toContain('neutral-owned');
});
it.each([0, -1, 0.5, 65536, Number.NaN, Number.POSITIVE_INFINITY])('refuses invalid explicit listener port %s', port => {
  expect(() => renderM2QueryFixtureSource(template, { ...allocation(), alphaPort: port })).toThrow('M2_FIXTURE_ALLOCATION_INVALID');
});
it('refuses colliding ports, unpinned images, missing/unsafe names, and a changed template before returning output', () => {
  const initial = allocation();
  for (const changed of [{ ...initial, betaPort: initial.alphaPort }, { ...initial, application: '' }, { ...initial, namespace: 'bad/name' },
    { ...initial, postgres: { ...initial.postgres, image: 'postgres:latest' } }, { ...initial, postgres: { ...initial.postgres, context: '' } }]) {
    expect(() => renderM2QueryFixtureSource(template, changed)).toThrow('M2_FIXTURE_ALLOCATION_INVALID');
  }
  expect(() => renderM2QueryFixtureSource(template.replace('port: 25493', 'port: 1'), initial)).toThrow('M2_FIXTURE_TEMPLATE_CHANGED');
  expect(() => renderM2QueryFixtureSource(template + "\nconst duplicate = 'native-m2-query';", initial)).toThrow('M2_FIXTURE_TEMPLATE_CHANGED');
});

it('keeps exact claim-scoped fixture names disjoint from retained prior attempts',()=>{
  const first=m2QueryFixturePrefix('11111111-2222-4333-8444-555555555555'),next=m2QueryFixturePrefix('11111111-2222-4333-8444-555555555556');
  expect(first).toBe('neutral-m2-11111111222243338444555555555555');expect(next).not.toBe(first);
  for(const suffix of ['','-system','-events','-host','-postgres','-data','-alpha-cursors','-beta-cursors'])expect((first+suffix).length).toBeLessThanOrEqual(63);
  for(const value of ['','../other','11111111-2222-4333-8444-555555555555-extra'])expect(()=>m2QueryFixturePrefix(value)).toThrow('M2_FIXTURE_ALLOCATION_INVALID');
});
