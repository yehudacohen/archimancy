import { applicationReaggregateFailure } from '../src/application-failure-diagnostics.js';
// typecast-file-boundary: The fixed two-sibling fake daemon fixture narrows its
// literal context/port tuples to verify aliased-daemon physical behavior.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { localPostgresBootstrapScript } from '../src/local-postgres-bootstrap.js';
import { type ApplicationLocalPostgresExecutionInput, executeApplicationLocalPostgres,
  executeApplicationLocalPostgresWithinScope, assertApplicationLocalPostgresReadyRecordReference, type ApplicationLocalPostgresReadyRecordReference, observeApplicationLocalPostgresRetained } from '../src/local-postgres-execution.js';
import type { ApplicationLocalPostgresResourceInput } from '../src/local-postgres-resources.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { localPostgresInspectMounts } from './fixtures/local-postgres-inspect-mounts.js';

// Labelled fault injection after the REAL seal commit and before native effect-pending.
const preEffectSeal = vi.hoisted(() => ({ interruptOnce: false }));
vi.mock('../src/local-postgres-credential-custody.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-credential-custody.js')>();
  return { ...actual, async persistApplicationLocalPostgresOriginalCredentialCustody(...args: Parameters<typeof actual.persistApplicationLocalPostgresOriginalCredentialCustody>) {
    const epoch = await actual.persistApplicationLocalPostgresOriginalCredentialCustody(...args);
    if (preEffectSeal.interruptOnce) { preEffectSeal.interruptOnce = false; throw new Error('NEUTRAL_PRE_EFFECT_SEAL_INTERRUPTED'); }
    return epoch;
  } };
});

const image = `postgres@sha256:${'a'.repeat(64)}`;
const selectionDigest = `sha256:${'b'.repeat(64)}`;

async function fixture() {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-native-lease-'));
  const resources: ApplicationLocalPostgresResourceInput[] = [];
  for (const [name, context, port] of [['primary', 'one', 23111], ['rights', 'alias', 23112]] as const) {
    const directory = join(stateRoot, name);
    await mkdir(directory, { mode: 0o700 });
    const credentialFile = join(directory, 'admin');
    const runtimeCredential = join(directory, 'runtime');
    const scriptFile = join(directory, 'bootstrap');
    for (const file of [credentialFile, runtimeCredential]) await writeFile(file, 'private', { mode: 0o600 });
    await writeFile(scriptFile, localPostgresBootstrapScript('archimancy_runtime'), { mode: 0o600 });
    resources.push({ implementationId: `database.${name}`, context,
      containerName: `owned-${name}`, volumeName: `owned-${name}-data`, image, port,
      credentialFile, runtimeBootstrap: { credentialFile: runtimeCredential, scriptFile } });
  }
  const live = new Map<string, string>();
  const calls: string[] = [];
  const command: NonNullable<ApplicationLocalPostgresExecutionInput['dockerCommand']> = async (context, args) => {
    calls.push(`${context}:${args.join(' ')}`);
    if (args[0] === 'info') return 'shared-daemon';
    if (args[0] === 'volume') return resources.filter(entry => live.has(entry.implementationId)).map(entry => entry.volumeName).join('\n');
    if (args[0] === 'container' && args[1] === 'inspect') {
      const resource = resources.find(entry => live.get(entry.implementationId) === args.at(-1));
      if (!resource) throw new Error('missing');
      return JSON.stringify({ Id: live.get(resource.implementationId), Name: `/${resource.containerName}`, Config: { Image: image },
        HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
        NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
        Mounts: localPostgresInspectMounts(resource) });
    }
    if (args.includes('--filter')) {
      const port = Number(args.find(entry => entry.startsWith('publish='))?.slice(8));
      return resources.filter(entry => entry.port === port).map(entry => live.get(entry.implementationId)?.slice(0, 12)).filter(Boolean).join('\n');
    }
    if (args[0] === 'container') return resources.filter(entry => live.has(entry.implementationId)).map(entry => entry.containerName).join('\n');
    throw new Error('Unexpected Docker command');
  };
  const input: ApplicationLocalPostgresExecutionInput = { stateRoot, application: 'neutral', deploymentName: 'development',
    selectionDigest, resources, dockerCommand: command,
    async apply(resource, assertCurrent) {
      await assertCurrent();
      const containerId = resource.implementationId === 'database.primary' ? 'c'.repeat(64) : 'd'.repeat(64);
      live.set(resource.implementationId, containerId);
      return { containerId };
    },
    async ready(_resource, _identity, assertCurrent) { await assertCurrent(); },
  };
  return { input, live, calls, cleanup: () => rm(stateRoot, { recursive: true }) };
}

it('holds one operational lease across two aliased-context native effects and exact retained replay', async () => {
  const f = await fixture();
  try {
    const tokens: string[] = [];
    const original = f.input.apply;
    const admitted = await executeApplicationLocalPostgres({ ...f.input,
      apply: async (resource, assertCurrent, lease, token) => {
        tokens.push(token);
        return original(resource, assertCurrent, lease, token);
      },
    });
    expect(admitted.map(entry => [entry.implementationId, entry.daemonId])).toEqual([
      ['database.primary', 'shared-daemon'], ['database.rights', 'shared-daemon'],
    ]);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatch(/^[a-f0-9]{64}$/u);
    expect(tokens[1]).toBe(tokens[0]);
    let applied = false;
    await executeApplicationLocalPostgres({ ...f.input, apply: async () => { applied = true; throw new Error('reapplied'); } });
    expect(applied).toBe(false);
    expect(f.calls.some(call => call.includes('container inspect'))).toBe(true);
  } finally { await f.cleanup(); }
});

it('keeps the owning scope and same claim through every sibling readiness and awaited retirement', async () => {
  const f = await fixture();
  const events: string[] = [];
  let active = false;
  const original = f.input.apply;
  try {
    const result = await executeApplicationLocalPostgresWithinScope({ ...f.input,
      async apply(resource, current, lease, token) {
        expect(active).toBe(true); events.push(`apply:${resource.implementationId}`);
        return original(resource, current, lease, token);
      },
      async ready(resource, _identity, current) {
        expect(active).toBe(true); await current(); events.push(`ready:${resource.implementationId}`);
      },
    }, async ({ lease, volumeClaimToken, execute }) => {
      expect(volumeClaimToken).toMatch(/^[a-f0-9]{64}$/u);
      await lease.assertCurrent(); active = true; events.push('scope:open');
      try {
        const ready = await execute();
        await expect(execute()).rejects.toThrow('SCOPE_EXECUTION_REPLAY_FORBIDDEN');
        return ready;
      } finally {
        await lease.assertCurrent();
        await new Promise(resolve => setImmediate(resolve));
        events.push('scope:retired'); active = false;
      }
    });
    expect(result).toHaveLength(2);
    expect(events).toEqual(['scope:open', 'apply:database.primary', 'ready:database.primary',
      'apply:database.rights', 'ready:database.rights', 'scope:retired']);
    expect(active).toBe(false);
  } finally { await f.cleanup(); }
});

it('preserves an uncertain provider frontier while awaiting scope retirement after failure', async () => {
  const f = await fixture();
  const failure = new Error('inert-sql-readiness-failed');
  let retired = false;
  try {
    await expect(executeApplicationLocalPostgresWithinScope({ ...f.input,
      async ready() { throw failure; },
    }, async ({ lease, execute }) => {
      try { return await execute(); }
      finally { await lease.assertCurrent(); retired = true; }
    })).rejects.toBe(failure);
    expect(retired).toBe(true);
    await expect(executeApplicationLocalPostgres(f.input)).rejects.toThrow('EFFECT_OUTCOME_UNKNOWN');
  } finally { await f.cleanup(); }
});

it('rejects a fabricated scope result and revokes its captured execution before claim retirement', async () => {
  const f = await fixture();
  let late: (() => Promise<readonly unknown[]>) | undefined;
  try {
    await expect(executeApplicationLocalPostgresWithinScope(f.input, async ({ execute }) => {
      late = execute;
      return [];
    })).rejects.toThrow('SCOPE_EXECUTION_INCOMPLETE');
    if (!late) throw new Error('Missing captured execution');
    await expect(late()).rejects.toThrow('SCOPE_RETIRED');
    expect(f.live.size).toBe(0);
  } finally { await f.cleanup(); }
});

it('joins forgotten execution under the same claim and reports it as a contract failure', async () => {
  const f = await fixture();
  let enter = () => {};
  let resume = () => {};
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  let retired = false;
  let terminal = false;
  try {
    const execution = executeApplicationLocalPostgresWithinScope({ ...f.input,
      async ready(_resource, _identity, current) {
        enter(); await release; await current();
      },
    }, async ({ execute }) => {
      void execute().catch(() => {});
      await entered;
      retired = true;
      return [];
    });
    void execution.then(() => { terminal = true; }, () => { terminal = true; });
    await entered;
    await new Promise(resolve => setImmediate(resolve));
    expect(retired).toBe(true);
    expect(terminal).toBe(false);
    resume();
    await expect(execution).rejects.toThrow('SCOPE_EXECUTION_UNAWAITED');
  } finally { resume(); await f.cleanup(); }
});

it('re-observes only a complete ready retained deployment without entering an apply frontier', async () => {
  const f = await fixture();
  try {
    await expect(observeApplicationLocalPostgresRetained({
      stateRoot: f.input.stateRoot,
      application: f.input.application,
      deploymentName: f.input.deploymentName,
      selectionDigest: f.input.selectionDigest,
      resources: f.input.resources,
      ...(f.input.dockerCommand ? { dockerCommand: f.input.dockerCommand } : {}),
      ready: f.input.ready,
    })).rejects.toThrow('LOCAL_POSTGRES_RETAINED_STATE_MISSING');
    await executeApplicationLocalPostgres(f.input);
    let readiness = 0;
    const retained = await observeApplicationLocalPostgresRetained({
      stateRoot: f.input.stateRoot,
      application: f.input.application,
      deploymentName: f.input.deploymentName,
      selectionDigest: f.input.selectionDigest,
      resources: f.input.resources,
      ...(f.input.dockerCommand ? { dockerCommand: f.input.dockerCommand } : {}),
      async ready(_resource, _identity, assertCurrent) {
        readiness += 1;
        await assertCurrent();
      },
    });
    expect(readiness).toBe(2);
    expect(retained).toHaveLength(2);
    expect(f.live.size).toBe(2);
  } finally { await f.cleanup(); }
});

it('rejects a retained identity replaced while asynchronous SQL readiness is running', async () => {
  const f = await fixture();
  try {
    await executeApplicationLocalPostgres(f.input);
    let readiness = 0;
    await expect(observeApplicationLocalPostgresRetained({
      stateRoot: f.input.stateRoot,
      application: f.input.application,
      deploymentName: f.input.deploymentName,
      selectionDigest: f.input.selectionDigest,
      resources: f.input.resources,
      ...(f.input.dockerCommand ? { dockerCommand: f.input.dockerCommand } : {}),
      async ready(resource, _identity, assertCurrent) {
        readiness += 1;
        await assertCurrent();
        if (resource.implementationId === 'database.primary') {
          f.live.set(resource.implementationId, 'e'.repeat(64));
        }
      },
    })).rejects.toThrow('LOCAL_POSTGRES_RETAINED_IDENTITY_MISSING');
    expect(readiness).toBe(2);
  } finally { await f.cleanup(); }
});

it('borrows the API-owned fresh claim instead of acquiring a second operational lease', async () => {
  const f = await fixture();
  const identity = applicationAlchemyOperationalIdentity({ application: f.input.application,
    name: f.input.deploymentName });
  const lease = await acquireApplicationAlchemyOperationalLease(f.input.stateRoot, identity, {
    owner: 'api-owner', ttlMs: 30_000,
  });
  const members = f.input.resources.map(resource => ({ implementationId: resource.implementationId }));
  const observationDigest = `sha256:${'f'.repeat(64)}`;
  try {
    await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0,
      value: { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1,
        selection: { selectedPlanDigest: selectionDigest, members }, migration: { state: 'blocked' } } });
    await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 1,
      value: { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 2,
        operationId: f.input.deploymentName, epoch: lease.epoch,
        selection: { application: f.input.application, selectedPlanDigest: selectionDigest, members },
        migration: { state: 'fresh-activated', observationDigest,
          observedAt: '2026-10-02T12:00:00.000Z' },
        pending: { id: `fresh-activation:${observationDigest.slice(7)}`, epoch: lease.epoch } } });
    const result = await executeApplicationLocalPostgres({ ...f.input, lease });
    expect(result).toHaveLength(2);
    expect(await lease.listRecordKeys('')).toEqual(expect.arrayContaining([
      'local-native-operation/v1alpha1', 'native-postgres/execution-v1',
    ]));
    await lease.assertCurrent();
  } finally {
    await lease.release();
    await f.cleanup();
  }
});

it('rejects a borrowed claim without the exact fresh authority record before Docker or effects', async () => {
  const f = await fixture();
  const identity = applicationAlchemyOperationalIdentity({ application: f.input.application,
    name: f.input.deploymentName });
  const lease = await acquireApplicationAlchemyOperationalLease(f.input.stateRoot, identity, {
    owner: 'api-owner', ttlMs: 30_000,
  });
  let applied = false;
  try {
    await expect(executeApplicationLocalPostgres({ ...f.input, lease,
      apply: async () => { applied = true; throw new Error('unsafe'); },
    })).rejects.toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
    expect(applied).toBe(false);
    expect(f.calls).toEqual([]);
  } finally {
    await lease.release();
    await f.cleanup();
  }
});

it('persists an unknown effect frontier and refuses unsafe retry or changed selection', async () => {
  const f = await fixture();
  try {
    await expect(executeApplicationLocalPostgres({ ...f.input, apply: async () => { throw new Error('timeout'); } })).rejects.toThrow('timeout');
    await expect(executeApplicationLocalPostgres(f.input)).rejects.toThrow('LOCAL_POSTGRES_EFFECT_OUTCOME_UNKNOWN');
    await expect(executeApplicationLocalPostgres({ ...f.input, selectionDigest: `sha256:${'e'.repeat(64)}` })).rejects.toThrow('LOCAL_POSTGRES_STATE_OR_MIGRATION_MISMATCH');
  } finally { await f.cleanup(); }
});

it('preserves the first sibling when the second outcome is unknown, without replaying either effect', async () => {
  const f = await fixture();
  try {
    const first = f.input.apply;
    await expect(executeApplicationLocalPostgres({ ...f.input, apply: async (resource, assertCurrent, lease, volumeClaimToken) => {
      if (resource.implementationId === 'database.rights') throw new Error('ambiguous second apply');
      return first(resource, assertCurrent, lease, volumeClaimToken);
    } })).rejects.toThrow('ambiguous second apply');
    expect([...f.live.keys()]).toEqual(['database.primary']);
    let retried = false;
    await expect(executeApplicationLocalPostgres({ ...f.input, apply: async () => {
      retried = true;
      throw new Error('unsafe retry');
    } })).rejects.toThrow('LOCAL_POSTGRES_EFFECT_OUTCOME_UNKNOWN');
    expect(retried).toBe(false);
  } finally { await f.cleanup(); }
});

it('rejects a changed private bootstrap before any provider effect', async () => {
  const f = await fixture();
  try {
    const bootstrap = f.input.resources[0]?.runtimeBootstrap;
    if (!bootstrap) throw new Error('Missing fixture bootstrap');
    await writeFile(bootstrap.scriptFile, 'unsafe', { mode: 0o600 });
    let effect = false;
    await expect(executeApplicationLocalPostgres({ ...f.input, apply: async () => {
      effect = true;
      throw new Error('unsafe');
    } })).rejects.toThrow('LOCAL_POSTGRES_BOOTSTRAP_MIGRATION_REQUIRED');
    expect(effect).toBe(false);
  } finally { await f.cleanup(); }
});

it('snapshots and freezes a caller-held resource before an asynchronous effect', async () => {
  const f = await fixture();
  try {
    const original = f.input.apply;
    const resource = f.input.resources[0];
    if (!resource) throw new Error('Missing fixture resource');
    await executeApplicationLocalPostgres({ ...f.input, apply: async (snapshot, assertCurrent, lease, volumeClaimToken) => {
      if (snapshot.implementationId === resource.implementationId) {
        expect(Reflect.set(snapshot, 'port', 65535)).toBe(false);
        expect(Reflect.set(snapshot.runtimeBootstrap ?? {}, 'scriptFile', '/foreign')).toBe(false);
        expect(snapshot.port).toBe(23111);
      }
      return original(snapshot, assertCurrent, lease, volumeClaimToken);
    } });
    expect(resource.port).toBe(23111);
  } finally { await f.cleanup(); }
});

it('never invokes an effect for foreign names, shared-daemon port collisions or changed retained identities', async () => {
  const f = await fixture();
  try {
    f.live.set('database.primary', 'c'.repeat(64));
    let effects = 0;
    const input = { ...f.input, apply: async () => { effects += 1; throw new Error('unsafe'); } };
    await expect(executeApplicationLocalPostgres(input)).rejects.toThrow('LOCAL_POSTGRES_FOREIGN_RESOURCE_PRESENT');
    expect(effects).toBe(0);
  } finally { await f.cleanup(); }
  const duplicate = await fixture();
  try {
    const primary = duplicate.input.resources[0];
    const rights = duplicate.input.resources[1];
    if (!primary || !rights) throw new Error('Missing fixture sibling');
    await expect(executeApplicationLocalPostgres({ ...duplicate.input, resources: [
      primary, { ...rights, port: primary.port },
    ] })).rejects.toThrow('LOCAL_POSTGRES_PHYSICAL_IDENTITY_COLLISION');
  } finally { await duplicate.cleanup(); }
  const retained = await fixture();
  try {
    await executeApplicationLocalPostgres(retained.input);
    retained.live.set('database.rights', 'e'.repeat(64));
    await expect(executeApplicationLocalPostgres(retained.input)).rejects.toThrow('LOCAL_POSTGRES_RETAINED_IDENTITY_MISSING');
  } finally { await retained.cleanup(); }
});

it('lends immutable full-ready record custody only inside the original joined scope', async () => {
  const f = await fixture();
  let reference: ApplicationLocalPostgresReadyRecordReference | undefined;
  let borrowed: Parameters<typeof assertApplicationLocalPostgresReadyRecordReference>[1] | undefined;
  try {
    await executeApplicationLocalPostgresWithinScope(f.input, async scope => {
      borrowed = scope.lease;
      await expect(scope.readyReference()).rejects.toThrow('UNAVAILABLE');
      const result = await scope.execute();
      reference = await scope.readyReference();
      const original = await scope.lease.readRecord(reference.key);
      await assertApplicationLocalPostgresReadyRecordReference(reference, scope.lease);
      const current = scope.lease.assertCurrent;
      scope.lease.assertCurrent = async () => { throw 0; };
      try { await expect(assertApplicationLocalPostgresReadyRecordReference(reference, scope.lease)).rejects.toBe(0); }
      finally { scope.lease.assertCurrent = current; }
      await expect(assertApplicationLocalPostgresReadyRecordReference({ ...reference }, scope.lease)).rejects.toThrow('UNISSUED');
      expect(await scope.lease.readRecord(reference.key)).toEqual(original);
      expect(Object.keys(reference).sort()).toEqual(['contributionDigest','digest','key','revision','selectionDigest']);
      expect(JSON.stringify(reference)).not.toContain(scope.volumeClaimToken);
      return result;
    });
    if (!reference || !borrowed) throw new Error('Missing actual ready reference');
    await expect(assertApplicationLocalPostgresReadyRecordReference(reference, borrowed)).rejects.toThrow('UNISSUED');
  } finally { await f.cleanup(); }
});

it('refuses a changed original ready record instead of granting historical custody', async () => {
  const f = await fixture();
  try {
    await executeApplicationLocalPostgresWithinScope(f.input, async scope => {
      const result = await scope.execute(), reference = await scope.readyReference();
      const original = await scope.lease.readRecord(reference.key);
      if (!original) throw new Error('Missing native ready origin');
      await scope.lease.commitRecord({ key: reference.key, expectedRevision: original.revision, value: original.value });
      await expect(assertApplicationLocalPostgresReadyRecordReference(reference, scope.lease)).rejects.toThrow('CHANGED');
      return result;
    });
  } finally { await f.cleanup(); }
});

// Load the actual private configured-stack callback. The application branch is
// absent here; native execute, SQLite claim and unknown journal remain genuine.
// Only the existing neutral fixture's daemon/provider effects are inert.
async function initialPrefixCallback(execute: () => Promise<readonly import('../src/local-postgres-docker-authority.js').ApplicationLocalPostgresRetainedIdentity[]>,
  assertCurrent: () => Promise<void>, applicationPresent = true, freshRecordCreated = true, freshRootEmpty = true) {
  const path = new URL('../src/local-postgres-fenced-execution.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const callbacks: ts.ArrowFunction[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isReturnStatement(node.parent) && ts.isIdentifier(node.expression)
      && node.expression.text === 'withConfiguredApplicationAlchemyStack') {
      const callback = node.arguments[1];
      if (callback && ts.isArrowFunction(callback)) callbacks.push(callback);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  expect(callbacks).toHaveLength(1);
  const callback = callbacks[0];
  if (!callback) throw new Error('Missing source-owned configured root callback');
  const executable = ts.transpileModule(`const owning = (${callback.getText(parsed)}); owning;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const value: unknown = runInNewContext(executable, {
    // This older extracted-prefix fixture exercises only the fresh/prior path; real retained continuation is covered by native-fresh-root-destroy.
    execute, assertCurrent, freshRecordCreated, freshRootEmpty, readmittedRootEmpty: false, reopenRootEmpty: false, retiringFreshPrefix: false,
    application: applicationPresent ? {} : undefined, nativeRetained: [], stackRuntime: undefined,
    Object, Error, AggregateError, Promise, applicationReaggregateFailure,
  });
  if (typeof value !== 'function') throw new Error('Invalid source-owned callback extraction');
  // typecast: The AST proved this is the exact maintained async stack callback;
  // these controls execute only its initial native-prefix branch and destroy.
  return value as (stack: { destroy(): Promise<void> }) => ReturnType<typeof execute>;
}

it.each([new Error('inert restricted SQL refusal'), 0, false, undefined])
('cleans the same initial owned prefix and preserves its exact primary failure %s', async primary => {
  const f = await fixture();
  let destroys = 0;
  try {
    const result = executeApplicationLocalPostgresWithinScope({ ...f.input,
      async ready() { throw primary; },
    }, async ({ execute, lease }) => {
      const owning = await initialPrefixCallback(execute, () => lease.assertCurrent());
      return owning({ async destroy() {
        await lease.assertCurrent(); destroys += 1;
        expect([...f.live.keys()]).toEqual(['database.primary']);
        // Only the exact created neutral prefix is retired. Volumes/credentials
        // are not deleted, original records are not reset and no Ready is issued.
        f.live.delete('database.primary');
        await lease.assertCurrent();
      } });
    });
    await expect(result).rejects.toBe(primary);
    expect(destroys).toBe(1);
    expect(f.live.size).toBe(0);
    await expect(executeApplicationLocalPostgres(f.input)).rejects.toThrow('EFFECT_OUTCOME_UNKNOWN');
    expect(f.live.size).toBe(0);
  } finally { await f.cleanup(); }
});

it('joins initial-prefix cleanup before disclosing the original SQL failure', async () => {
  const f = await fixture(), primary = new Error('inert SQL failure');
  let entered: () => void = () => {}, release: () => void = () => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  const result = executeApplicationLocalPostgresWithinScope({ ...f.input, async ready() { throw primary; } },
    async ({ execute, lease }) => {
      const owning = await initialPrefixCallback(execute, () => lease.assertCurrent());
      return owning({ async destroy() {
        await lease.assertCurrent(); entered(); await gate;
        f.live.delete('database.primary'); await lease.assertCurrent();
      } });
    });
  void result.then(() => { settled = true; }, () => { settled = true; });
  try {
    await Promise.race([started, result.then(
      () => { throw new Error('Owning cleanup was not entered before terminal result'); },
      () => { throw new Error('Owning cleanup was not entered before primary failure'); },
    )]);
    expect(settled).toBe(false);
    expect(f.live.size).toBe(1);
    release();
    await expect(result).rejects.toBe(primary);
    expect(f.live.size).toBe(0);
  } finally { release(); await result.catch(() => {}); await f.cleanup(); }
});

it('keeps the primary including falsy values and a distinct cleanup failure at the owning seam', async () => {
  for (const primary of [new Error('inert initial SQL failure'), 0, false, undefined]) {
    const cleanup = new Error('inert destroy failure');
    const owning = await initialPrefixCallback(async () => { throw primary; }, async () => {});
    await expect(owning({ async destroy() { throw cleanup; } })).rejects.toMatchObject({
      name: 'AggregateError', cause: primary, errors: [primary, cleanup],
    });
    const repeated = await initialPrefixCallback(async () => { throw primary; }, async () => {});
    await expect(repeated({ async destroy() { throw primary; } })).rejects.toBe(primary);
  }
});

it('cannot invoke prefix destruction once the same source fence is revoked', async () => {
  const primary = new Error('inert initial SQL failure');
  let revoked = false, destroys = 0;
  const owning = await initialPrefixCallback(async () => { revoked = true; throw primary; }, async () => {
    if (revoked) throw false;
  });
  await expect(owning({ async destroy() { destroys += 1; } })).rejects.toMatchObject({
    name: 'AggregateError', cause: primary, errors: [primary, false],
  });
  expect(destroys).toBe(0);
});

it('does not add destruction to a successful initial native execute', async () => {
  let destroys = 0;
  const expected: readonly import('../src/local-postgres-docker-authority.js').ApplicationLocalPostgresRetainedIdentity[] = [];
  const owning = await initialPrefixCallback(async () => expected, async () => {}, false);
  expect(await owning({ async destroy() { destroys += 1; } })).toBe(expected);
  expect(destroys).toBe(0);
});

it('never destroys prior ready or nonempty Alchemy state on an initial readiness failure', async () => {
  for (const [freshRecordCreated, freshRootEmpty] of [[false, true], [true, false]]) {
    const primary = new Error('retained readiness failed'); let destroys = 0;
    const owning = await initialPrefixCallback(async () => { throw primary; }, async () => {}, true,
      freshRecordCreated, freshRootEmpty);
    await expect(owning({ async destroy() { destroys += 1; } })).rejects.toBe(primary);
    expect(destroys).toBe(0);
  }
});

it('does not grant fresh-prefix destruction from a genuinely persisted ready record', async () => {
  const f = await fixture(); const primary = new Error('retained SQL readiness failed'); let destroys = 0;
  try {
    await executeApplicationLocalPostgres(f.input);
    await expect(executeApplicationLocalPostgresWithinScope({ ...f.input, async ready() { throw primary; } },
      async ({ execute, lease, freshRecordCreated }) => {
        expect(freshRecordCreated).toBe(false);
        const original = await lease.readRecord('native-postgres/execution-v1');
        const owning = await initialPrefixCallback(execute, () => lease.assertCurrent(), true, freshRecordCreated, true);
        try { return await owning({ async destroy() { destroys += 1; f.live.clear(); } }); }
        finally { expect(await lease.readRecord('native-postgres/execution-v1')).toEqual(original); }
      })).rejects.toBe(primary);
    expect(destroys).toBe(0); expect(f.live.size).toBe(2);
  } finally { await f.cleanup(); }
});

it('continues a real admitted native record after interruption following the original seal commit, without rewriting custody', async () => {
  const f = await fixture();
  const identity = applicationAlchemyOperationalIdentity({ application: f.input.application, name: f.input.deploymentName });
  try {
    preEffectSeal.interruptOnce = true;
    await expect(executeApplicationLocalPostgres(f.input)).rejects.toThrow('NEUTRAL_PRE_EFFECT_SEAL_INTERRUPTED');
    expect(f.live.size).toBe(0);
    const observed = await acquireApplicationAlchemyOperationalLease(f.input.stateRoot, identity, { owner: 'neutral-window-observer' });
    let key = '', before: unknown;
    try {
      expect(await observed.readRecord('native-postgres/execution-v1')).toMatchObject({ value: { phase: 'admitted', retained: [] } });
      [key = ''] = await observed.listRecordKeys('native-postgres/original-credential-custody-v1/');
      if (!key) throw new Error('Missing actual persisted seal');
      before = await observed.readRecord(key);
    } finally { await observed.release(); }
    await expect(executeApplicationLocalPostgres(f.input)).resolves.toHaveLength(2);
    expect(f.live.size).toBe(2);
    const after = await acquireApplicationAlchemyOperationalLease(f.input.stateRoot, identity, { owner: 'neutral-completed-observer' });
    try { expect(await after.readRecord(key)).toEqual(before); }
    finally { await after.release(); }
  } finally { preEffectSeal.interruptOnce = false; await f.cleanup(); }
});
