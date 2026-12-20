import { expect, it } from 'vitest';
import { applicationMigrationStepList, frameworkMigrationSql, psqlMigrationScript, sha256 } from '../src/application-migrations/script.js';
import { localApplicationFrameworkPostgresSchema, localApplicationMigrationSteps } from '../src/local-framework-schema.js';

it('uses the ordered migration owner\'s exact framework-only schema', () => {
  const schema = localApplicationFrameworkPostgresSchema();
  expect(schema).toBe(frameworkMigrationSql([]));
  expect(schema).toContain('CREATE TABLE IF NOT EXISTS archimancy_authority_revisions');
  expect(schema).toContain('CREATE TABLE IF NOT EXISTS archimancy_model_changes');
  expect(schema).not.toContain('ENABLE ROW LEVEL SECURITY');
});

it('lists the psql script\'s ordered steps, keys and digests as data for embedded stores', () => {
  const sources = [
    { key: '0000_create', sql: 'CREATE TYPE "state" AS ENUM (\'open\');' },
    { key: '0001_extend', sql: 'ALTER TYPE "state" ADD VALUE \'closed\';\n--> statement-breakpoint\nCREATE TABLE "things" ("state" "state" DEFAULT \'closed\');' },
  ];
  const steps = localApplicationMigrationSteps(sources);
  const framework = localApplicationFrameworkPostgresSchema();
  const frameworkDigest = sha256(`framework\0${framework}`);
  expect(steps.map(({ kind, key }) => `${kind} ${key}`)).toEqual([
    'application 0000_create',
    'application-preparation ["0001_extend",0]',
    'application 0001_extend',
    `framework ${frameworkDigest}`,
  ]);
  expect(steps.at(-1)).toMatchObject({ key: frameworkDigest, sql: framework, digest: frameworkDigest });
  // The psql script records the same history keys and digests for the same SQL.
  const applicationSources = sources.map(({ key, sql }) => ({ key, sql, digest: sha256(`application\0${key}\0${sql}`) }));
  const script = psqlMigrationScript('local', 'local', applicationSources, framework, frameworkDigest);
  for (const step of steps) {
    expect(script).toContain(`'${step.digest}'`);
    expect(script).toContain(step.kind === 'framework' ? step.sql : step.sql.trim());
    expect(script).toContain(`'${step.key}'`);
  }
  expect(applicationMigrationStepList(applicationSources, framework, 'sha256:f')).toEqual(steps.map(step => step.kind === 'framework' ? { ...step, key: 'sha256:f', digest: 'sha256:f' } : step));
});
