// typecast-file-boundary: the emission test passes a partial worker contract and inspects stub-recorded options.
import type { ApplicationRuntimeSecretNode } from '@archimancy/core';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { generatedWorkflowRuntimeSecretWriter } from '../src/application-workflows/source.js';

const secret: ApplicationRuntimeSecretNode = {
  id: 'runtime-secret.signing-key', kind: 'runtimeSecret', name: 'signing-key', stability: 'stable',
  value: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
  retainGenerations: 3, database: { name: 'records', nodeId: 'provider.transactional-database' },
  readers: [{ implementation: 'neutral-reader' }], custodian: { implementation: 'neutral-reader' },
};

interface Writer {
  current(name: string): Promise<unknown>;
  store(name: string, value: unknown): Promise<unknown>;
  revoke(name: string): Promise<unknown>;
}

async function emitted(scope?: { readonly runtimeSecretExecution?: { readonly idempotencyKey: string } }) {
  const source = generatedWorkflowRuntimeSecretWriter({
    runtimeSecretWriters: { application: 'neutral-app', secrets: [secret] },
    worker: { id: 'workflow-worker.neutral' } as never,
  });
  const vaults: { readonly options: Record<string, unknown>; readonly stored: unknown[] }[] = [];
  const revokes: Record<string, unknown>[] = [];
  let resolver: (() => Writer) | undefined;
  const run = new Function('stubs', `const { installApplicationRuntimeSecretWriterResolver, createPostgresApplicationRuntimeSecretVault, revokeApplicationRuntimeSecretWithCustodian, leaseApplicationPostgresClient, requiredEnv, createHash, directOperationScope } = stubs;\n${source}`);
  run({
    installApplicationRuntimeSecretWriterResolver: (value: () => Writer) => { resolver = value; },
    createPostgresApplicationRuntimeSecretVault: (options: Record<string, unknown>) => {
      const record = { options, stored: [] as unknown[] };
      vaults.push(record);
      return {
        current: async () => undefined,
        store: async (name: string, value: unknown, actor: unknown) => {
          record.stored.push({ name, value, actor });
          return { secret: name, generation: 1, keyId: 'key-1', storedAt: '2026-11-17T00:00:00.000Z' };
        },
      };
    },
    revokeApplicationRuntimeSecretWithCustodian: async (options: Record<string, unknown>) => {
      revokes.push(options);
      return { secret: options.secret, generations: [1], keyDestroyed: true, revokedAt: '2026-11-17T00:00:00.000Z' };
    },
    leaseApplicationPostgresClient: (url: string) => ({ url }),
    requiredEnv: (name: string) => name.endsWith('_WRITER_KEY') ? Buffer.alloc(32, 7).toString('base64url') : `postgres://${name}`,
    createHash,
    directOperationScope: { getStore: () => scope },
  });
  if (!resolver) throw new Error('writer resolver was not installed');
  return { source, writer: resolver(), vaults, revokes };
}

it('stores through the secret database connection without any key custody', async () => {
  const { writer, vaults } = await emitted();
  await expect(writer.store('signing-key', { key: 'value' })).resolves.toEqual({
    secret: 'signing-key', generation: 1, storedAt: '2026-11-17T00:00:00.000Z',
  });
  expect(vaults).toHaveLength(1);
  const options = vaults[0]?.options ?? {};
  expect(options.sql).toEqual({ url: 'postgres://ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_DATABASE_URL' });
  expect(options.application).toBe('neutral-app');
  // The writer workload has no path to private key material.
  expect(options.custody).toEqual({});
  expect(Object.keys(options.custody as object)).toEqual([]);
  expect(vaults[0]?.stored).toEqual([{ name: 'signing-key', value: { key: 'value' }, actor: { id: 'workflow-worker:workflow-worker.neutral' } }]);
});

it('refuses undeclared secrets, and revoke outside a workflow step', async () => {
  const { writer } = await emitted();
  await expect(writer.store('other-key', {})).rejects.toThrow(/ARCHIMANCY_RUNTIME_SECRET_UNDECLARED/u);
  await expect(writer.revoke('signing-key')).rejects.toMatchObject({ code: 'ARCHIMANCY_RUNTIME_SECRET_REVOKE_UNAVAILABLE' });
});

it('revokes through the custodian with the writer key, one request per execution and secret', async () => {
  const { writer, revokes } = await emitted({ runtimeSecretExecution: { idempotencyKey: 'execution-1' } });
  await expect(writer.revoke('signing-key')).resolves.toMatchObject({ secret: 'signing-key', keyDestroyed: true });
  await writer.revoke('signing-key');
  expect(revokes).toHaveLength(2);
  const [first, second] = revokes;
  expect(first).toMatchObject({ application: 'neutral-app', secret: 'signing-key', execution: 'execution-1',
    workload: 'workflow-worker.neutral', sql: { url: 'postgres://ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_DATABASE_URL' } });
  expect(first?.writerKey).toEqual(Buffer.alloc(32, 7));
  expect(first?.requestId).toMatch(/^rsr_[a-f0-9]{48}$/u);
  expect(second?.requestId).toBe(first?.requestId);
});

it('emits nothing when the worker writes no runtime secret', () => {
  expect(generatedWorkflowRuntimeSecretWriter({ worker: { id: 'workflow-worker.neutral' } as never })).toBe('');
});
