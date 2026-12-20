// Conformance suite for ApplicationRuntimeSecretVault implementations, and an
// in-memory vault for application tests that need no key material.
import assert from 'node:assert/strict';
import {
  type ApplicationRuntimeSecretActor,
  ApplicationRuntimeSecretError,
  type ApplicationRuntimeSecretGeneration,
  type ApplicationRuntimeSecretVault,
} from './runtime-secrets.js';

export interface ApplicationRuntimeSecretVaultConformanceHarness {
  readonly describe: (name: string, body: () => void) => void;
  readonly it: (name: string, body: () => Promise<void>) => void;
}

/**
 * `makeVault` returns a fresh, empty vault that keeps two generations. The
 * suite provisions each secret with `rotateSealingKey`, which creates the
 * first sealing key.
 */
export function applicationRuntimeSecretVaultConformance(
  harness: ApplicationRuntimeSecretVaultConformanceHarness,
  makeVault: () => Promise<ApplicationRuntimeSecretVault>,
): void {
  const { describe, it } = harness;
  const actor: ApplicationRuntimeSecretActor = { id: 'conformance-workload' };
  const sentinel = 'conformance-secret-value-7f3a';
  const rejectsWith = async (work: Promise<unknown>, code: string) => {
    await assert.rejects(work, (error: unknown) => {
      assert.ok(error instanceof ApplicationRuntimeSecretError, 'expected ApplicationRuntimeSecretError');
      assert.equal(error.code, code);
      assert.ok(!String(error.message).includes(sentinel), 'error message must not contain the value');
      return true;
    });
  };
  const read = (vault: ApplicationRuntimeSecretVault, secret: string, generation?: number) =>
    vault.use({ secret, actor, ...(generation === undefined ? {} : { generation }) }, (value, use) => ({ value, use }));

  describe('runtime secret vault conformance', () => {
    it('stores, reads and numbers generations without returning the value', async () => {
      const vault = await makeVault();
      await vault.rotateSealingKey('api-key', actor);
      const first = await vault.store('api-key', { token: sentinel }, actor);
      const second = await vault.store('api-key', { token: `${sentinel}-2` }, actor);
      assert.equal(first.generation, 1);
      assert.equal(second.generation, 2);
      for (const metadata of [first, second, await vault.current('api-key')]) {
        assert.ok(!JSON.stringify(metadata).includes(sentinel), 'metadata must not contain the value');
      }
      assert.deepEqual(await read(vault, 'api-key'), { value: { token: `${sentinel}-2` }, use: { secret: 'api-key', generation: 2 } });
      assert.deepEqual((await read(vault, 'api-key', 1)).value, { token: sentinel });
    });

    it('keeps only the retained generations', async () => {
      const vault = await makeVault();
      await vault.rotateSealingKey('api-key', actor);
      for (let index = 1; index <= 3; index += 1) await vault.store('api-key', `${sentinel}-${index}`, actor);
      assert.equal((await read(vault, 'api-key', 2)).value, `${sentinel}-2`);
      await rejectsWith(read(vault, 'api-key', 1), 'RUNTIME_SECRET_GENERATION_ABSENT');
    });

    it('refuses to store before a sealing key exists, and refuses unknown secrets without leaking values', async () => {
      const vault = await makeVault();
      await rejectsWith(vault.store('unprovisioned', sentinel, actor), 'RUNTIME_SECRET_SEALING_KEY_ABSENT');
      await rejectsWith(read(vault, 'absent-secret'), 'RUNTIME_SECRET_ABSENT');
      await rejectsWith(vault.store('Not A Name', sentinel, actor), 'RUNTIME_SECRET_NAME_INVALID');
      assert.equal(await vault.current('absent-secret'), undefined);
    });

    it('revokes with a receipt that says the key was destroyed', async () => {
      const vault = await makeVault();
      await vault.rotateSealingKey('api-key', actor);
      await vault.store('api-key', sentinel, actor);
      await vault.store('api-key', `${sentinel}-2`, actor);
      const receipt = await vault.revoke('api-key', actor);
      assert.equal(receipt.secret, 'api-key');
      assert.deepEqual([...receipt.generations], [1, 2]);
      assert.equal(receipt.keyDestroyed, true);
      assert.ok(!Number.isNaN(Date.parse(receipt.revokedAt)));
      assert.ok(!JSON.stringify(receipt).includes(sentinel));
      await rejectsWith(read(vault, 'api-key'), 'RUNTIME_SECRET_ABSENT');
      assert.equal(await vault.current('api-key'), undefined);
      await rejectsWith(vault.store('api-key', sentinel, actor), 'RUNTIME_SECRET_SEALING_KEY_ABSENT');
    });

    it('rotates the sealing key and keeps every retained generation readable', async () => {
      const vault = await makeVault();
      const initial = await vault.rotateSealingKey('api-key', actor);
      assert.deepEqual([...initial.resealedGenerations], []);
      await vault.store('api-key', sentinel, actor);
      await vault.store('api-key', `${sentinel}-2`, actor);
      const rotation = await vault.rotateSealingKey('api-key', actor);
      assert.notEqual(rotation.keyId, initial.keyId);
      assert.deepEqual([...rotation.previousKeyIds], [initial.keyId]);
      assert.deepEqual([...rotation.resealedGenerations], [1, 2]);
      assert.equal((await read(vault, 'api-key', 1)).value, sentinel);
      const next = await vault.store('api-key', `${sentinel}-3`, actor);
      assert.equal(next.keyId, rotation.keyId);
      assert.equal((await read(vault, 'api-key')).value, `${sentinel}-3`);
    });

    it('keeps secrets independent', async () => {
      const vault = await makeVault();
      await vault.rotateSealingKey('first-key', actor);
      await vault.rotateSealingKey('second-key', actor);
      await vault.store('first-key', 'first', actor);
      await vault.store('second-key', 'second', actor);
      await vault.revoke('first-key', actor);
      assert.equal((await read(vault, 'second-key')).value, 'second');
    });
  });
}

/**
 * An in-memory vault for application tests: values are injected directly and
 * no key material exists. It follows the same contract as a real vault.
 */
export function createTestApplicationRuntimeSecretVault(options: {
  /** Values to start with, stored as generation 1 under a provisioned key. */
  readonly values?: Readonly<Record<string, unknown>>;
  readonly retainGenerations?: number;
} = {}): ApplicationRuntimeSecretVault {
  const retain = options.retainGenerations ?? 2;
  const secrets = new Map<string, { keyId: string; last: number; generations: Map<number, { value: string; storedAt: string }> }>();
  let keys = 0;
  const name = (secret: string) => {
    if (!/^[a-z][a-z0-9-]{0,62}$/u.test(secret)) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_NAME_INVALID', JSON.stringify(secret.slice(0, 64)));
    return secret;
  };
  const metadata = (secret: string, keyId: string, generation: number, storedAt: string): ApplicationRuntimeSecretGeneration =>
    Object.freeze({ secret, generation, keyId, storedAt });
  const vault: ApplicationRuntimeSecretVault = {
    async current(secret) {
      const entry = secrets.get(name(secret));
      const latest = entry ? Math.max(0, ...entry.generations.keys()) : 0;
      const row = entry?.generations.get(latest);
      return entry && row ? metadata(secret, entry.keyId, latest, row.storedAt) : undefined;
    },
    async store(secret, value, _actor) {
      const entry = secrets.get(name(secret));
      if (!entry) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_SEALING_KEY_ABSENT', secret);
      const encoded = JSON.stringify(value);
      if (encoded === undefined) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_VALUE_INVALID', secret);
      entry.last += 1;
      const storedAt = new Date().toISOString();
      entry.generations.set(entry.last, { value: encoded, storedAt });
      for (const generation of [...entry.generations.keys()]) if (generation <= entry.last - retain) entry.generations.delete(generation);
      return metadata(secret, entry.keyId, entry.last, storedAt);
    },
    async use(request, callback) {
      const entry = secrets.get(name(request.secret));
      const generation = request.generation ?? (entry ? Math.max(0, ...entry.generations.keys()) : 0);
      const row = entry?.generations.get(generation);
      if (!row) throw new ApplicationRuntimeSecretError(request.generation === undefined ? 'RUNTIME_SECRET_ABSENT' : 'RUNTIME_SECRET_GENERATION_ABSENT', request.secret);
      return callback(JSON.parse(row.value), Object.freeze({ secret: request.secret, generation }));
    },
    async revoke(secret, _actor) {
      const entry = secrets.get(name(secret));
      secrets.delete(secret);
      return Object.freeze({
        secret,
        generations: Object.freeze(entry ? [...entry.generations.keys()].sort((left, right) => left - right) : []),
        keyDestroyed: true,
        revokedAt: new Date().toISOString(),
      });
    },
    async rotateSealingKey(secret, _actor) {
      const entry = secrets.get(name(secret));
      keys += 1;
      const keyId = `test-key-${keys}`;
      if (!entry) {
        secrets.set(secret, { keyId, last: 0, generations: new Map() });
        return Object.freeze({ secret, keyId, previousKeyIds: Object.freeze([]), resealedGenerations: Object.freeze([]) });
      }
      const previous = entry.keyId;
      entry.keyId = keyId;
      return Object.freeze({ secret, keyId, previousKeyIds: Object.freeze([previous]),
        resealedGenerations: Object.freeze([...entry.generations.keys()].sort((left, right) => left - right)) });
    },
  };
  const actor = { id: 'test' };
  const seeded = Object.entries(options.values ?? {});
  const ready = Promise.all(seeded.map(async ([secret, value]) => {
    await vault.rotateSealingKey(secret, actor);
    await vault.store(secret, value, actor);
  }));
  const awaitSeed = <TArgs extends unknown[], TResult>(operation: (...args: TArgs) => Promise<TResult>) =>
    async (...args: TArgs): Promise<TResult> => { await ready; return operation(...args); };
  return Object.freeze({
    current: awaitSeed(vault.current),
    store: awaitSeed(vault.store),
    use: <T>(request: Parameters<ApplicationRuntimeSecretVault['use']>[0], callback: (value: unknown, use: { readonly secret: string; readonly generation: number }) => T | Promise<T>) =>
      ready.then(() => vault.use(request, callback)),
    revoke: awaitSeed(vault.revoke),
    rotateSealingKey: awaitSeed(vault.rotateSealingKey),
  });
}

// Same global resolver slot that generated workflow workers fill; see
// installApplicationRuntimeSecretWriterResolver in @archimancy/archimancy.
const writerResolverSymbol = Symbol.for('@archimancy/runtime-secret-writer-resolver');

/**
 * For application tests: makes runtime secret handles (`store`, `rotate`,
 * `revoke`) write to `vault`, as they would inside a workflow step. Readers in
 * the test use `createApplicationRuntimeSecretReader({ vault, ... })`. Returns
 * a function that restores the previous writer.
 */
export function installTestApplicationRuntimeSecretWriter(
  vault: ApplicationRuntimeSecretVault,
  actor: ApplicationRuntimeSecretActor = { id: 'test-workflow' },
): () => void {
  const writer = Object.freeze({
    current: (secret: string) => vault.current(secret),
    async store(secret: string, value: unknown) {
      // A test has no custodian startup, so provision the first key here.
      if (!(await vault.current(secret))) {
        if (vault.ensureSealingKey) await vault.ensureSealingKey(secret, actor);
        else await vault.rotateSealingKey(secret, actor);
      }
      const generation = await vault.store(secret, value, actor);
      return Object.freeze({ secret: generation.secret, generation: generation.generation, storedAt: generation.storedAt });
    },
    async revoke(secret: string) {
      const receipt = await vault.revoke(secret, actor);
      return Object.freeze({ secret: receipt.secret, generations: receipt.generations, keyDestroyed: receipt.keyDestroyed, revokedAt: receipt.revokedAt });
    },
  });
  const previous = Reflect.get(globalThis, writerResolverSymbol);
  const resolver = () => writer;
  Reflect.set(globalThis, writerResolverSymbol, resolver);
  return () => {
    if (Reflect.get(globalThis, writerResolverSymbol) !== resolver) return;
    if (previous === undefined) Reflect.deleteProperty(globalThis, writerResolverSymbol);
    else Reflect.set(globalThis, writerResolverSymbol, previous);
  };
}
