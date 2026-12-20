import { app, applicationGraphFor, defineApplicationProvider, defineApplicationProviderRuntime } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { validateApplicationGraphStructure } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { createApplicationRuntimeSecretReader } from '@archimancy/operations';
import { createTestApplicationRuntimeSecretVault, installTestApplicationRuntimeSecretWriter } from '@archimancy/operations/runtime-secret-conformance';
import { installApplicationRuntimeSecretWriterResolver } from '../src/application-runtime-secrets.js';

interface Verifier { readonly kind: 'verifier'; verify(payload: string): Promise<boolean> }
const isVerifier = (value: unknown): value is Verifier => typeof value === 'object' && value !== null && Reflect.get(value, 'kind') === 'verifier';
const Signing = defineApplicationProvider<Verifier>({ interface: 'NeutralSignatureVerifier', version: 'v1', accepts: isVerifier }).named('primary');
const reader = (implementation: string) => defineApplicationProviderRuntime(Signing, {
  implementation,
  validate: isVerifier,
  construct: async () => ({ kind: 'verifier' as const, async verify() { return true; } }),
});

function fixture() {
  const application = app('runtime-secret-fixture');
  const records = pgTable('records', { id: text('id').primaryKey() });
  application.database.postgres('records', { schema: { records } });
  return application;
}

describe('app.runtimeSecret', () => {
  it('declares a typed secret with its readers, custodian, database and retention', () => {
    const application = fixture();
    application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [reader('remote-verifier')] });
    const graph = applicationGraphFor(application.composition);
    const node = graph?.nodes.find(candidate => candidate.kind === 'runtimeSecret');
    expect(graph && validateApplicationGraphStructure(graph).filter(diagnostic => diagnostic.message.includes('runtime secret'))).toEqual([]);
    expect(node).toMatchObject({
      id: 'runtime-secret.signing-key', name: 'signing-key', retainGenerations: 2,
      database: { name: 'records', nodeId: expect.stringContaining('transactional-database') }, readers: [{ implementation: 'remote-verifier' }],
      custodian: { implementation: 'remote-verifier' },
    });
  });

  it('takes one readers entry for per-profile runtimes of the same implementation', () => {
    const application = fixture();
    // Two profiles' runtimes of one implementation.
    const starter = reader('profile-verifier'), dedicated = reader('profile-verifier');
    expect(() => application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [starter, dedicated] }))
      .toThrow(/take one readers entry/u);
    application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [starter] });
    const node = applicationGraphFor(application.composition)?.nodes.find(candidate => candidate.kind === 'runtimeSecret');
    expect(node).toMatchObject({ readers: [{ implementation: 'profile-verifier' }], custodian: { implementation: 'profile-verifier' } });
  });

  it('makes the installed reader the custodian when the readers are one runtime per profile', () => {
    const application = fixture();
    application.runtimeSecret('signing-key', { value: type({ key: 'string' }),
      readers: ['starter', 'local', 'dedicated'].map(profile => reader(`verifier-${profile}`)) });
    const node = applicationGraphFor(application.composition)?.nodes.find(candidate => candidate.kind === 'runtimeSecret');
    expect(node).toMatchObject({ readers: [{ implementation: 'verifier-starter' }, { implementation: 'verifier-local' },
      { implementation: 'verifier-dedicated' }], custodian: { selected: true } });
  });

  it('refuses readers that are not private runtimes, and several readers without a custodian', () => {
    const application = fixture();
    expect(() => application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [{}] }))
      .toThrow(/must be private provider runtimes/u);
    const Other = defineApplicationProvider<Verifier>({ interface: 'OtherSignatureVerifier', version: 'v1', accepts: isVerifier }).named('primary');
    const otherReader = defineApplicationProviderRuntime(Other, {
      implementation: 'other-provider', validate: isVerifier,
      construct: async () => ({ kind: 'verifier' as const, async verify() { return true; } }),
    });
    expect(() => application.runtimeSecret('other-key', { value: type({ key: 'string' }), readers: [reader('first'), otherReader] }))
      .toThrow(/name the one whose workload holds the keys/u);
    const second = reader('second');
    application.runtimeSecret('third-key', { value: type({ key: 'string' }), readers: [reader('first'), second], custodian: second });
    expect(() => application.runtimeSecret('Bad Name', { value: type({ key: 'string' }), readers: [second] })).toThrow(/DNS label/u);
  });

  it('records the secrets a workflow step writes on its task handler', () => {
    const application = fixture();
    const secret = application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [reader('remote-verifier')] });
    application.workflow('neutral.redeem.v1', { input: type({ key: 'string' }), output: type({ generation: 'number' }) }, {
      __generatedCalls: [secret.store],
      __generatedBindings: { 'secret.store': secret.store },
    }, async () => ({ generation: 1 }));
    const graph = applicationGraphFor(application.composition);
    expect(graph?.nodes).toContainEqual(expect.objectContaining({
      kind: 'taskHandler', name: 'neutral.redeem.v1.step', runtimeSecrets: [{ nodeId: 'runtime-secret.signing-key' }],
    }));
  });

  it('writes only inside a workflow step and validates the value without returning it', async () => {
    const application = fixture();
    const secret = application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [reader('remote-verifier')] });
    await expect(secret.store({ key: 'value' })).rejects.toThrow(/APPLICATION_RUNTIME_SECRET_WRITER_UNAVAILABLE/u);
    const stored: unknown[] = [];
    const remove = installApplicationRuntimeSecretWriterResolver(() => ({
      async current() { return stored.length ? { generation: stored.length } : undefined; },
      async store(_name, value) { stored.push(value); return { secret: 'signing-key', generation: stored.length, storedAt: '2026-11-17T00:00:00.000Z' }; },
      async revoke() { return { secret: 'signing-key', generations: [1], keyDestroyed: true, revokedAt: '2026-11-17T00:00:00.000Z' }; },
    }));
    try {
      await expect(secret.rotate({ key: 'value' })).rejects.toThrow(/APPLICATION_RUNTIME_SECRET_ABSENT/u);
      // typecast: deliberately invalid input proves runtime validation.
      await expect(secret.store({ key: 1 } as unknown as { key: string })).rejects.toThrow();
      const first = await secret.store({ key: 'value' });
      expect(first).toEqual({ secret: 'signing-key', generation: 1, storedAt: '2026-11-17T00:00:00.000Z' });
      await expect(secret.rotate({ key: 'next' })).resolves.toMatchObject({ generation: 2 });
      await expect(secret.revoke()).resolves.toMatchObject({ keyDestroyed: true });
      expect(stored).toEqual([{ key: 'value' }, { key: 'next' }]);
    } finally {
      remove();
    }
  });

  it('lets application tests store through the handle and read without key material', async () => {
    const application = fixture();
    const secret = application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [reader('remote-verifier')] });
    const vault = createTestApplicationRuntimeSecretVault();
    const restore = installTestApplicationRuntimeSecretWriter(vault);
    try {
      await expect(secret.store({ key: 'injected' })).resolves.toMatchObject({ generation: 1 });
      const opened = createApplicationRuntimeSecretReader<{ key: string }>({ vault, secret: 'signing-key', actor: { id: 'test-reader' },
        validate: value => ({ key: String(Reflect.get(Object(value), 'key')) }) });
      await expect(opened.use(value => value.key)).resolves.toBe('injected');
      await expect(secret.revoke()).resolves.toMatchObject({ generations: [1], keyDestroyed: true });
    } finally {
      restore();
    }
    await expect(secret.store({ key: 'after' })).rejects.toThrow(/WRITER_UNAVAILABLE/u);
  });
});
