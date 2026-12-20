import { expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

const model = (name: string, tableName: string): ApplicationRuntimeModelContract => ({
  name, tableName, provider: 'postgres', database: 'neutral', clusterName: 'neutral',
  secretName: 'neutral', secretKey: 'uri', connectionEnvName: 'UNUSED_NEUTRAL',
  constraints: [], indexes: [], retention: { mode: 'retain' },
});
const primary = model('Primary', 'mutation_lifetime_primary');
const secondary = model('Secondary', 'mutation_lifetime_secondary');

it('joins an unawaited participant after its lock has finished but its DML is still pending', async () => {
  let releaseDml!: () => void, enteredDml!: () => void;
  const waiting = new Promise<void>(resolve => { releaseDml = resolve; });
  const entered = new Promise<void>(resolve => { enteredDml = resolve; });
  const statements: string[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => JSON.stringify(value),
    async unsafe(query) {
      statements.push(query);
      if (query.startsWith('SELECT') && query.includes('FROM "mutation_lifetime_primary"'))
        return [{ id: 'one', spec: { count: 0 }, revision: 'original' }];
      if (query.startsWith('SELECT') && query.includes('FROM "mutation_lifetime_secondary"'))
        return [{ id: 'two', spec: { count: 0 }, revision: 'original' }];
      if (query.startsWith('UPDATE "mutation_lifetime_secondary"')) {
        enteredDml(); await waiting;
        return [{ id: 'two', spec: { count: 1 }, revision: 'changed' }];
      }
      return [];
    },
  };
  let late: Promise<unknown> | undefined, returned = false;
  const result = executePostgresModelCommand({
    transaction, model: primary, models: [secondary], bindingId: 'neutral.mutation-lifetime',
    command: { name: 'neutral.mutation-lifetime', version: 'v1' }, preserveUnchangedTarget: true,
    message: { id: 'one', input: {}, targetKey: 'one', idempotencyKey: 'one' },
    async handler(_target, _input, context) {
      const participant = context.models.Secondary;
      if (!participant) throw new Error('neutral participant missing');
      late = participant.patch({ id: 'two' }, { spec: { count: 1 } }).catch(error => error);
      await entered;
      return {};
    },
  }).then(value => { returned = true; return value; }, error => { returned = true; return error; });
  await entered;
  for (let step = 0; step < 12; step++) await Promise.resolve();
  expect(returned).toBe(false);
  releaseDml();
  expect(String(await result)).toMatch(/recording-clock-(observation-pending|poisoned)/);
  expect(String(await late)).toContain('participant-expired');
  expect(statements.some(query => query.startsWith('INSERT INTO archimancy_model_history'))).toBe(false);
  expect(statements.some(query => query.startsWith('INSERT INTO archimancy_command_results'))).toBe(false);
});
