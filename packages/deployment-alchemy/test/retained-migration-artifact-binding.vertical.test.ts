import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { withApplicationAlchemyDeploymentLease } from '../src/deployment-lease.js';
import { acquireApplicationAlchemyLease } from '../src/lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import {
  ApplicationRetainedMigrationArtifactBinding,
  applicationRetainedMigrationArtifactBindingProvider,
} from '../src/retained-migration-artifact-binding.js';

const props = {
  deploymentNodeId: 'artifact.retained',
  digest: `sha256:${'a'.repeat(64)}`,
  immutableReference: `drizzle-postgres-v7:sha256:${'a'.repeat(64)}`,
};

it('withholds the emitted readiness handle until retained reconciliation reports ready', async () => {
  const attempts: string[] = [];
  let ready = false;
  const layer = applicationRetainedMigrationArtifactBindingProvider({
    reconcile: async (deploymentNodeId) => {
      attempts.push(deploymentNodeId);
      return {
        artifactId: deploymentNodeId,
        executed: ready ? 'none' : 'record-exact-adoption',
        ready,
      };
    },
  });
  const reconcile = () => Effect.runPromise(Effect.gen(function* () {
    const provider = yield* ApplicationRetainedMigrationArtifactBinding.Provider;
    return yield* provider.reconcile({
      id: 'artifact.retained',
      fqn: 'fixture::artifact.retained',
      instanceId: 'fixture',
      news: props,
      olds: undefined,
      output: undefined,
      // typecast: the inert provider does not consume Alchemy session services.
      session: {} as never,
      bindings: [],
    });
  }).pipe(Effect.provide(layer)));

  await expect(reconcile()).rejects.toThrow(
    'POSTGRES_RETAINED_MIGRATION_PROGRESS_RECORDED:artifact.retained:record-exact-adoption',
  );
  ready = true;
  await expect(reconcile()).resolves.toEqual({
    deploymentNodeId: 'artifact.retained',
    digest: `sha256:${'a'.repeat(64)}`,
    immutableReference: `drizzle-postgres-v7:sha256:${'a'.repeat(64)}`,
    ready: true,
  });
  expect(attempts).toEqual(['artifact.retained', 'artifact.retained']);
});

it('reconciles every apply instead of trusting persisted readiness or old desired props', async () => {
  let attempts = 0;
  const layer = applicationRetainedMigrationArtifactBindingProvider({
    reconcile: async (deploymentNodeId) => {
      attempts++;
      return { artifactId: deploymentNodeId, executed: 'none', ready: true };
    },
  });
  const result = await Effect.runPromise(Effect.gen(function* () {
    const provider = yield* ApplicationRetainedMigrationArtifactBinding.Provider;
    const diff = provider.diff;
    if (!diff) throw new Error('Retained migration provider must define diff.');
    // typecast: model the persisted successful output, whose contract requires true.
    const output = { ...props, ready: true as const };
    const stable = yield* diff({
      id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
      olds: props, news: props, output, oldBindings: [], newBindings: [],
    });
    const changed = yield* diff({
      id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
      olds: props,
      news: { ...props, digest: `sha256:${'b'.repeat(64)}` },
      output,
      oldBindings: [],
      newBindings: [],
    });
    const refreshed = yield* provider.reconcile({
      id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
      olds: props, news: props, output,
      // typecast: the inert provider does not consume Alchemy session services.
      session: {} as never, bindings: [],
    });
    return { stable, changed, refreshed };
  }).pipe(Effect.provide(layer)));

  expect(result.stable).toEqual({
    action: 'update',
    stables: ['deploymentNodeId', 'digest', 'immutableReference', 'ready'],
  });
  expect(result.changed).toEqual({ action: 'update' });
  expect(result.refreshed.ready).toBe(true);
  expect(attempts).toBe(1);
});

it('defers sibling interruption through provider retirement and keeps the real deployment lease held', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-provider-interruption-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'retained', name: 'interruption' });
  let beginReconcile: (() => void) | undefined;
  const reconcileStarted = new Promise<void>(resolve => { beginReconcile = resolve; });
  let finishReconcile: (() => void) | undefined;
  const reconcileRetired = new Promise<void>(resolve => { finishReconcile = resolve; });
  let deploymentSettled = false;
  const layer = applicationRetainedMigrationArtifactBindingProvider({
    reconcile: async (deploymentNodeId) => {
      beginReconcile?.();
      await reconcileRetired;
      return { artifactId: deploymentNodeId, executed: 'none', ready: true };
    },
  });
  try {
    const deployment = withApplicationAlchemyDeploymentLease(
      { stateRoot: root, owner: 'retained-owner', leaseTtlMs: 2_000 },
      identity,
      async () => Effect.runPromise(Effect.gen(function* () {
        const provider = yield* ApplicationRetainedMigrationArtifactBinding.Provider;
        yield* Effect.all([
          provider.reconcile({
            id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
            olds: props, news: props, output: { ...props, ready: true },
            // typecast: the inert provider does not consume Alchemy session services.
            session: {} as never, bindings: [],
          }),
          Effect.tryPromise({
            try: async () => {
              await reconcileStarted;
              throw new Error('SIBLING_PROVIDER_FAILED');
            },
            catch: cause => cause instanceof Error ? cause : new Error(String(cause)),
          }),
        ], { concurrency: 'unbounded' });
      }).pipe(Effect.provide(layer))),
    ).finally(() => { deploymentSettled = true; });

    await reconcileStarted;
    await Promise.resolve();
    expect(deploymentSettled).toBe(false);
    await expect(acquireApplicationAlchemyLease(root, identity, {
      owner: 'competing-owner', ttlMs: 2_000, acquireTimeoutMs: 30, retryIntervalMs: 5,
    })).rejects.toThrow('locked by retained-owner');

    finishReconcile?.();
    await expect(deployment).rejects.toThrow('SIBLING_PROVIDER_FAILED');
    const successor = await acquireApplicationAlchemyLease(root, identity, { owner: 'successor' });
    await successor.release();
  } finally {
    finishReconcile?.();
    await rm(root, { recursive: true, force: true });
  }
});
