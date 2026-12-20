import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const families = [
  ['transactional-database-postgres-runtime.ts', 'modelDatabase'],
  ['application-runtime-modules.ts', 'modelDatabase'],
  ['model-command-postgres-runtime.ts', 'postgresCommandDatabase'],
] as const;
const model = { name: 'Note', connectionEnvName: 'NEUTRAL_MODEL_URL' };

function runtime(file: string, name: string, environment: Record<string, string | undefined>) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}\n', start);
  if (start < 0 || end < start) throw new Error('Missing maintained database function.');
  const body = stripTypeScriptTypes(source.slice(start, end + 3), { mode: 'strip' });
  const connections: string[] = [];
  const selected = (url: string) => { connections.push(url); return { selected: url }; };
  const call: unknown = runInNewContext(`${body}\n${name}`, {
    process: { env: { ...environment } },
    transactionalDatabaseConnections: new Map(),
    commandConnections: new Map(),
    createApplicationPostgresDrizzle: async (url: string) => ({ client: {}, database: selected(url) }),
    createApplicationPostgresSql: async (url: string) => selected(url),
    leaseApplicationPostgresClient: (url: string) => selected(url),
    postgres: selected,
    drizzle: (client: { selected: string }) => client,
    transactionalDatabaseDiagnosticError: ({ message }: { message: string }) => new Error(message),
  });
  if (typeof call !== 'function') throw new Error('Maintained database function did not load.');
  return { invoke: (...args: unknown[]): unknown => call(...args), connections };
}

describe.each(families)('declared PostgreSQL binding: %s', (file, name) => {
  it('does not discover an unrelated ambient DATABASE_URL', () => {
    const value = runtime(file, name, { DATABASE_URL: 'postgres://neutral.invalid/ambient' });
    expect(() => value.invoke(model)).toThrow('archimancy-transactional-database-missing-credentials');
    expect(value.connections).toEqual([]);
  });

  it('refuses an empty named binding even when ambient credentials exist', () => {
    const value = runtime(file, name, { NEUTRAL_MODEL_URL: '', DATABASE_URL: 'postgres://neutral.invalid/ambient' });
    expect(() => value.invoke(model)).toThrow('NEUTRAL_MODEL_URL');
    expect(value.connections).toEqual([]);
  });

  it('uses only the declared named binding', async () => {
    const url = 'postgres://neutral.invalid/selected';
    const value = runtime(file, name, { NEUTRAL_MODEL_URL: url, DATABASE_URL: 'postgres://neutral.invalid/ambient' });
    expect(await value.invoke(model)).toEqual({ selected: url });
    expect(value.connections).toEqual([url]);
  });

  it('still permits DATABASE_URL when it is the explicitly declared key', async () => {
    const url = 'postgres://neutral.invalid/declared-common-key';
    const value = runtime(file, name, { DATABASE_URL: url });
    expect(await value.invoke({ ...model, connectionEnvName: 'DATABASE_URL' })).toEqual({ selected: url });
    expect(value.connections).toEqual([url]);
  });
});

it('preserves the command processor explicit database override', async () => {
  const value = runtime('model-command-postgres-runtime.ts', 'postgresCommandDatabase', {
    NEUTRAL_MODEL_URL: 'postgres://neutral.invalid/named',
    DATABASE_URL: 'postgres://neutral.invalid/ambient',
  });
  const override = 'postgres://neutral.invalid/explicit';
  expect(await value.invoke(model, override)).toEqual({ selected: override });
  expect(value.connections).toEqual([override]);
});

it('does not replace an explicitly empty command override with another binding', () => {
  const value = runtime('model-command-postgres-runtime.ts', 'postgresCommandDatabase', {
    NEUTRAL_MODEL_URL: 'postgres://neutral.invalid/named',
    DATABASE_URL: 'postgres://neutral.invalid/ambient',
  });
  expect(() => value.invoke(model, '')).toThrow('NEUTRAL_MODEL_URL');
  expect(value.connections).toEqual([]);
});
