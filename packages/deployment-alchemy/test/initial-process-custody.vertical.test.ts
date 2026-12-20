import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { createApplicationInitialProcessCustody } from '../src/initial-process-custody.js';

async function fixture(maximumAttempts = 4) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-initial-custody-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'neutral-custody', name: 'development' });
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'neutral-custody-owner' });
  const workloads = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  const declaration = workloads.processes[0]; if (!declaration) throw new Error('Missing genuine neutral declaration');
  const ledger = createApplicationInitialProcessCustody(lease, workloads, maximumAttempts);
  return { root, identity, lease, workloads, declaration, ledger,
    begin: () => ledger.custody.begin(declaration.nodeId, declaration.props.configurationDigest),
    cleanup: async () => { await lease.release(); await rm(root, { recursive: true, force: true }); } };
}

it('records fenced intent, actual spawn and joined close without treating an unfinished attempt as complete', async () => {
  const f = await fixture();
  try {
    const attempt = await f.begin(); if (!attempt) throw new Error('Missing initial attempt');
    const keys = await f.lease.listRecordKeys('native-application/initial-process-custody-v1/'); expect(keys).toHaveLength(1);
    const key = keys[0]; if (!key) throw new Error('Missing durable attempt key');
    expect(await f.lease.readRecord(key)).toMatchObject({ revision: 1, value: { state: 'intent', epoch: f.lease.epoch } });
    const pending = f.ledger.observation();
    expect(pending).toEqual({ selected: f.workloads.processes.length, pending: 1, spawned: 0, ready: 0, joined: 0, noSpawn: 0 });
    await attempt.spawned(12345);
    expect(f.ledger.observation()).toMatchObject({ pending: 0, spawned: 1, ready: 0 });
    expect(await f.lease.readRecord(key)).toMatchObject({ revision: 2, value: { state: 'spawned', pid: 12345 } });
    attempt.ready?.();
    expect(f.ledger.observation()).toMatchObject({ spawned: 1, ready: 1 });
    expect(await f.lease.readRecord(key)).toMatchObject({ revision: 2, value: { state: 'spawned', pid: 12345 } });
    await attempt.joinedClose(12345); await attempt.joinedClose(12345);
    expect(f.ledger.observation()).toMatchObject({ pending: 0, spawned: 0, ready: 0, joined: 1 });
    expect(pending).toMatchObject({ pending: 1, joined: 0 });
    const entries = [await f.lease.readRecord(key)];
    expect(entries[0]).toMatchObject({ revision: 3, value: { state: 'joined-close', pid: 12345, requirementsDigest: f.workloads.requirementsDigest } });
    expect(JSON.stringify(entries)).not.toContain(f.lease.token);
    expect(JSON.stringify(entries)).not.toContain('executable');
  } finally { await f.cleanup(); }
});

it('keeps an explicit no-spawn attempt distinct from a joined child', async () => {
  const f = await fixture();
  try {
    const attempt = await f.begin(); if (!attempt) throw new Error('Missing attempt');
    await attempt.noSpawn(); await attempt.noSpawn();
    expect(f.ledger.observation()).toMatchObject({ pending: 0, spawned: 0, ready: 0, joined: 0, noSpawn: 1 });
    const [key] = await f.lease.listRecordKeys('native-application/initial-process-custody-v1/');
    const entries = [key ? await f.lease.readRecord(key) : undefined]; expect(entries[0]).toMatchObject({ revision: 2, value: { state: 'no-spawn' } });
    expect(entries[0]?.value).not.toHaveProperty('pid');
  } finally { await f.cleanup(); }
});

it('refuses an unissued workload copy, unknown declaration and attempt overflow without another record', async () => {
  const f = await fixture(1);
  try {
    expect(() => createApplicationInitialProcessCustody(f.lease, { ...f.workloads })).toThrow('INPUT_INVALID');
    const attempt = await f.begin(); if (!attempt) throw new Error('Missing attempt');
    await attempt.spawned(12345); await attempt.joinedClose(12345);
    await expect(f.begin()).rejects.toThrow('OVERFLOW');
    expect(await f.lease.listRecordKeys('native-application/initial-process-custody-v1/')).toHaveLength(1);
  } finally { await f.cleanup(); }
  const other = await fixture();
  try {
    await expect(other.ledger.custody.begin('foreign-node', other.declaration.props.configurationDigest)).rejects.toThrow('DECLARATION_CHANGED');
    expect(await other.lease.listRecordKeys('native-application/initial-process-custody-v1/')).toEqual([]);
  } finally { await other.cleanup(); }
});

it('refuses PID substitution at joined close', async () => {
  const other = await fixture();
  try {
    const attempt = await other.begin(); if (!attempt) throw new Error('Missing attempt');
    await attempt.spawned(12345); await expect(attempt.joinedClose(54321)).rejects.toThrow('TRANSITION_INVALID');
  } finally { await other.cleanup(); }
});

it('does not record later restarts after initial apply succeeds, and preserves the completed initial attempt', async () => {
  const f = await fixture();
  try {
    const attempt = await f.begin(); if (!attempt) throw new Error('Missing attempt');
    await attempt.spawned(12345); f.ledger.finishInitialApply();
    expect(await f.begin()).toBeUndefined();
    await attempt.joinedClose(12345);
    const keys = await f.lease.listRecordKeys('native-application/initial-process-custody-v1/'); expect(keys).toHaveLength(1);
    expect(await f.lease.readRecord(keys[0] ?? '')).toMatchObject({ value: { state: 'joined-close', pid: 12345 } });
  } finally { await f.cleanup(); }
});

it('refuses a lost-epoch writer before any intent is committed', async () => {
  const f = await fixture();
  try {
    await f.lease.release(); await expect(f.begin()).rejects.toThrow();
    const successor = await acquireApplicationAlchemyOperationalLease(f.root, f.identity, { owner: 'neutral-successor' });
    try { expect(await successor.listRecordKeys('native-application/initial-process-custody-v1/')).toEqual([]); }
    finally { await successor.release(); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
