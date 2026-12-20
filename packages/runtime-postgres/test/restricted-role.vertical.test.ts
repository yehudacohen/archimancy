import { expect, it } from 'vitest';
import { assertApplicationPostgresRestrictedRole as verify } from '../src/sql.js';

const expected = { database: 'owned', role: 'runtime' };
const admitted = {
  database: 'owned', role: 'runtime', session_role: 'runtime', row_security: 'on',
  rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false,
  rolreplication: false, rolinherit: false, rolcanlogin: true, has_membership: false,
};

it('checks the actual connected role with read-only catalog SQL', async () => {
  const queries: string[] = [];
  const result = await verify({ async unsafe(query) { queries.push(query); return [admitted]; } }, expected);
  expect(result).toEqual(expected);
  expect(Object.isFrozen(result)).toBe(true);
  expect(queries).toHaveLength(1);
  expect(queries[0]).toContain('current_user');
  expect(queries[0]).toContain('pg_catalog.pg_auth_members');
});

it('rejects privileged, switched, ambiguous and incomplete sessions', async () => {
  for (const rows of [[], [admitted, admitted],
    ...['rolsuper', 'rolbypassrls', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolinherit', 'has_membership']
      .flatMap(key => [[{ ...admitted, [key]: true }], [{ ...admitted, [key]: undefined }]]),
    ...Object.entries({ database: 'foreign', role: 'admin', session_role: 'admin', row_security: 'off', rolcanlogin: false })
      .map(([key, value]) => [{ ...admitted, [key]: value }]),
  ]) {
    await expect(verify({ unsafe: async () => rows }, expected)).rejects.toThrow('could not be verified');
  }
});

it('captures expected identity before query completion and withholds provider diagnostics', async () => {
  const source = { ...expected };
  const result = await verify({ async unsafe() {
    source.role = 'admin'; source.database = 'foreign'; return [admitted];
  } }, source);
  expect(result).toEqual(expected);
  await expect(verify({ unsafe: async () => { throw new Error('private-provider-credential'); } }, expected))
    .rejects.toThrow(/^PostgreSQL restricted runtime identity could not be verified\.$/);
});
