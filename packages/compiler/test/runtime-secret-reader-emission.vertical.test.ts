import type { ApplicationProviderNode, ApplicationRuntimeSecretNode } from '@archimancy/core';
import { applicationPrivatePostgresConnectionIdentity, applicationRuntimeSecretConnectionAlias, applicationRuntimeSecretRequestKeyEnvironmentName } from '@archimancy/deployment-contract';
import { afterEach, expect, it } from 'vitest';
import { privateProviderDatabaseConsumerNodeIds, type WorkflowPrivateProviderBranchContract } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderRuntimeVariable } from '../src/application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource } from '../src/application-workflows/source.js';

const provider: ApplicationProviderNode = { id: 'provider.neutral', kind: 'provider', name: 'neutral',
  stability: 'stable', interface: 'NeutralReader', implementation: 'external' };
const secret: ApplicationRuntimeSecretNode = {
  id: 'runtime-secret.signing-key', kind: 'runtimeSecret', name: 'signing-key', stability: 'stable',
  value: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
  retainGenerations: 3, database: { name: 'records', nodeId: 'provider.transactional-database' },
  readers: [{ implementation: 'neutral-reader' }, { implementation: 'other-reader' }], custodian: { implementation: 'other-reader' },
};
const implementationId = 'implementation:neutral-reader';
const connection = applicationPrivatePostgresConnectionIdentity(implementationId, applicationRuntimeSecretConnectionAlias('signing-key'));
const custodianKey = applicationRuntimeSecretRequestKeyEnvironmentName('signing-key', 'custodian');

afterEach(() => {
  delete process.env[connection.environmentName];
  delete process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH;
  delete process.env[custodianKey];
});

async function construct(implementation: string, runtimeSecret: ApplicationRuntimeSecretNode = secret, variant = 'local') {
  const branch: WorkflowPrivateProviderBranchContract = { variant, postgres: [], runtime: {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation,
    construct: { source: '() => ({})' }, validate: { source: '() => true' }, credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' } } };
  const { imports, initialization } = generatedWorkflowPrivateProviderSource({
    privateProviderEffects: {
      providers: [{ provider, selectedBy: 'neutral', implementationId, branches: [branch] }],
      runtimeSecrets: { application: 'neutral-app', secrets: [runtimeSecret], writers: { 'signing-key': ['workflow-worker.neutral'] } },
    },
    worker: { deployment: { taskSlots: 1 } },
  });
  const calls: Record<string, unknown[]> = { vault: [], custody: [], reader: [], postgres: [], ensured: [], custodians: [], destroyed: [], listened: [] };
  let runtime: { readonly runtimeSecrets?: Readonly<Record<string, unknown>> } | undefined;
  const run = new Function('stubs', 'globalThis', `
    const { createApplicationRuntimeSecretReader, createFileApplicationRuntimeSecretKeyCustody, createPostgresApplicationRuntimeSecretVault,
      normalizeRuntimeSecretSchema, createApplicationProviderPrivatePostgresRuntime, construct, validate,
      startApplicationRuntimeSecretCustodian, listenApplicationPostgresChannel } = stubs;
    const ${privateProviderBranchVariable(provider.id, variant, 'construct')} = () => construct;
    const ${privateProviderBranchVariable(provider.id, variant, 'validate')} = () => validate;
    const requiredEnv = () => ${JSON.stringify(variant)};
    return (async () => { ${initialization} return ${privateProviderRuntimeVariable(provider.id)}; })();`);
  await run({
    createApplicationRuntimeSecretReader: (options: { validate(value: unknown): unknown }) => {
      calls.reader?.push(options);
      return { kind: 'reader', validate: options.validate };
    },
    createFileApplicationRuntimeSecretKeyCustody: (options: unknown) => {
      calls.custody?.push(options);
      return { kind: 'custody', destroy: async (secret: string, keyIds: readonly string[]) => { calls.destroyed?.push({ secret, keyIds }); return true; } };
    },
    startApplicationRuntimeSecretCustodian: (options: unknown) => { calls.custodians?.push(options); return { stop: async () => {} }; },
    listenApplicationPostgresChannel: async (url: string, channel: string) => { calls.listened?.push({ url, channel }); return { unlisten: async () => {} }; },
    createPostgresApplicationRuntimeSecretVault: (options: unknown) => {
      calls.vault?.push(options);
      return { kind: 'vault', ensureSealingKey: async (name: string) => { calls.ensured?.push(name); return { keyId: 'key', created: true }; } };
    },
    normalizeRuntimeSecretSchema: () => ({ validate: (value: unknown) => typeof value === 'object' ? { ok: true, value } : { ok: false } }),
    createApplicationProviderPrivatePostgresRuntime: (url: string, database: string) => {
      calls.postgres?.push({ url, database });
      return { runtime: { sql: { kind: 'sql' } }, end: async () => {} };
    },
    construct: (value: typeof runtime) => { runtime = value; return {}; },
    validate: () => true,
  }, {});
  return { imports, runtime, calls };
}

it('gives a reader runtime secrets opened through its own connection and Local custody', async () => {
  process.env[connection.environmentName] = 'postgres://reader';
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  const { imports, runtime, calls } = await construct('neutral-reader');
  expect(imports).toContain("from '@archimancy/operations'");
  expect(Object.keys(runtime?.runtimeSecrets ?? {})).toEqual(['signing-key']);
  expect(calls.postgres).toEqual([{ url: 'postgres://reader', database: 'records' }]);
  expect(calls.custody).toEqual([{ path: '/state/runtime-secret-keys.json', capabilities: ['open'] }]);
  expect(calls.ensured).toEqual([]);
  expect(calls.vault).toEqual([expect.objectContaining({ application: 'neutral-app', sql: { kind: 'sql' } })]);
  expect(calls.reader).toEqual([expect.objectContaining({ secret: 'signing-key', actor: { id: 'provider:neutral-reader' } })]);
  // typecast: the stub reader records the generated options object it received.
  const reader = calls.reader?.[0] as { validate(value: unknown): unknown };
  expect(() => reader.validate('not an object')).toThrow(/does not match its declared schema/u);
});

it('gives only the custodian reader key creation and destruction', async () => {
  process.env[connection.environmentName] = 'postgres://custodian';
  process.env[custodianKey] = Buffer.alloc(32, 9).toString('base64url');
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  const { calls } = await construct('other-reader');
  expect(calls.custody).toEqual([{ path: '/state/runtime-secret-keys.json', capabilities: ['create', 'open', 'destroy'] }]);
  expect(calls.ensured).toEqual(['signing-key']);
});

it('treats the installed reader as custodian when the custodian is the selected profile runtime', async () => {
  process.env[connection.environmentName] = 'postgres://selected';
  process.env[custodianKey] = Buffer.alloc(32, 9).toString('base64url');
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  const { calls } = await construct('neutral-reader', { ...secret, custodian: { selected: true } });
  expect(calls.custody).toEqual([{ path: '/state/runtime-secret-keys.json', capabilities: ['create', 'open', 'destroy'] }]);
  expect(calls.ensured).toEqual(['signing-key']);
});

it('makes whichever profile runtime of a single reader entry is installed the custodian', async () => {
  // One readers entry for an implementation whose runtimes differ per profile.
  const single: ApplicationRuntimeSecretNode = { ...secret, readers: [{ implementation: 'neutral-reader' }], custodian: { implementation: 'neutral-reader' } };
  process.env[connection.environmentName] = 'postgres://installed';
  process.env[custodianKey] = Buffer.alloc(32, 9).toString('base64url');
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  for (const variant of ['starter', 'dedicated']) {
    const { calls } = await construct('neutral-reader', single, variant);
    expect(calls.custody).toEqual([{ path: '/state/runtime-secret-keys.json', capabilities: ['create', 'open', 'destroy'] }]);
    expect(calls.ensured).toEqual(['signing-key']);
  }
});

it('runs the custodian loop for the declared writers with the custodian key, and re-creates a key after a destroy', async () => {
  process.env[connection.environmentName] = 'postgres://custodian';
  process.env[custodianKey] = Buffer.alloc(32, 9).toString('base64url');
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  const { imports, calls } = await construct('other-reader');
  expect(imports).toContain('startApplicationRuntimeSecretCustodian');
  // typecast: the stub records the generated custodian options.
  const loop = calls.custodians?.[0] as { application: string; secrets: { name: string; custodianKey: Buffer; writers: string[] }[];
    sql: { listen?(channel: string, notify: () => void): Promise<unknown> }; destroy(secret: string, keyIds: string[]): Promise<boolean> };
  expect(calls.custodians).toHaveLength(1);
  expect(loop.application).toBe('neutral-app');
  expect(loop.secrets).toEqual([{ name: 'signing-key', custodianKey: Buffer.alloc(32, 9), writers: ['workflow-worker.neutral'] }]);
  await loop.sql.listen?.('archimancy_runtime_secret_requests', () => {});
  expect(calls.listened).toEqual([{ url: 'postgres://custodian', channel: 'archimancy_runtime_secret_requests' }]);
  await expect(loop.destroy('signing-key', ['rsk_one'])).resolves.toBe(true);
  expect(calls.destroyed).toEqual([{ secret: 'signing-key', keyIds: ['rsk_one'] }]);
  expect(calls.ensured).toEqual(['signing-key', 'signing-key']);
});

it('runs no custodian loop in a reader that is not the custodian, and refuses a custodian without its key', async () => {
  process.env[connection.environmentName] = 'postgres://reader';
  process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH = '/state/runtime-secret-keys.json';
  const { calls } = await construct('neutral-reader');
  expect(calls.custodians).toEqual([]);
  await expect(construct('other-reader')).rejects.toMatchObject({ code: 'ARCHIMANCY_RUNTIME_SECRET_CUSTODIAN_KEY_MISSING' });
});

it('emits nothing for a private runtime that reads no runtime secret', async () => {
  const { imports, runtime } = await construct('unrelated');
  expect(imports).not.toContain('@archimancy/operations');
  expect(runtime?.runtimeSecrets).toBeUndefined();
});

it('refuses to construct a reader outside Local until cluster custody is wired', async () => {
  process.env[connection.environmentName] = 'postgres://reader';
  await expect(construct('neutral-reader')).rejects.toMatchObject({ code: 'ARCHIMANCY_RUNTIME_SECRET_CUSTODY_UNAVAILABLE' });
});

it('declares the reader secret slot as a database consumer of the reader workload', () => {
  const branch: WorkflowPrivateProviderBranchContract = { variant: 'local', postgres: [], runtime: {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'neutral-reader',
    construct: { source: '() => ({})' }, validate: { source: '() => true' }, credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' } } };
  expect(privateProviderDatabaseConsumerNodeIds({
    providers: [{ provider, selectedBy: 'neutral', implementationId, branches: [branch] }],
    runtimeSecrets: { application: 'neutral-app', secrets: [secret] },
  })).toEqual([connection.consumerNodeId]);
});
