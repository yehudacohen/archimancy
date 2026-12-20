// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual source-generator write coordination on neutral files only.
// Generated modules are DATA and never imported/evaluated. No SDK or provider.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { writeWorkflowGeneratedInput } from '../src/application-workflows/generated-input.js';
import type { WorkflowPrivateProviderEffectsContract } from '../src/application-workflows/contracts.js';
import { writeWorkflowPrivateProviderModules } from '../src/application-workflows/source.js';
const faults = vi.hoisted(() => ({
  jobs: [] as Promise<unknown>[], started: 0, slowIndex: -1, failIndex: -1,
  gate: Promise.resolve(), failure: undefined as unknown, failAfterWrite: false, paths: [] as string[],
})); // typecast: neutral owned write-promise list; no runtime/authority object.
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: (...args: Parameters<typeof actual.writeFile>) => {
    const index = faults.started++;
    const job = (async () => {
      if (index === faults.slowIndex) await faults.gate;
      if (index === faults.failIndex && !faults.failAfterWrite) throw faults.failure;
      faults.paths.push(String(args[0]));
      await actual.writeFile(...args);
      if (index === faults.failIndex && faults.failAfterWrite) throw faults.failure;
    })();
    faults.jobs.push(job); return job;
  } };
});
afterEach(() => { faults.jobs.length = 0; faults.started = 0; faults.slowIndex = -1; faults.failIndex = -1; faults.gate = Promise.resolve(); faults.failure = undefined; faults.failAfterWrite = false; faults.paths.length = 0; });
const effects: WorkflowPrivateProviderEffectsContract = { providers: [{
  provider: { id: 'provider.neutral', kind: 'provider', name: 'neutral', stability: 'stable', interface: 'Neutral', implementation: 'external' },
  selectedBy: 'neutral', branches: [{ variant: 'local', postgres: [],
    runtime: { apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'neutral',
      construct: { source: '() => ({})' }, validate: { source: '() => true' }, credentials: [], postgres: [],
      isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' } } }],
}] };
it('joins an already-started sibling write before exposing the original failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-generated-write-'));
  let release: () => void = () => {};
  faults.started = 0; faults.jobs.length = 0; faults.slowIndex = 1; faults.failIndex = 0; faults.failure = Object.freeze({ neutral: 'write' });
  faults.gate = new Promise<void>(resolve => { release = resolve; });
  let completed = false;
  const pending = writeWorkflowPrivateProviderModules(root, { privateProviderEffects: effects })
    .then(value => { completed = true; return value; }, cause => { completed = true; throw cause; });
  void pending.catch(() => {});
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(faults.started).toBe(2);
    expect(completed).toBe(false);
    release();
    await expect(pending).rejects.toBe(faults.failure);
  } finally {
    release(); await Promise.allSettled(faults.jobs); await pending.catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

it('records exact UTF-8 generator bytes after the original write completes and binds the actual absolute path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-generated-write-')), path = join(root, 'worker.generated.ts'), body = 'export const value = "é";';
  try {
    const row = await writeWorkflowGeneratedInput(path, body);
    expect(row).toEqual({ path: resolve(path), bytes: Buffer.byteLength(body), digest: createHash('sha256').update(body).digest('hex') });
    expect(faults.paths).toEqual([resolve(path)]);
    expect(await readFile(path, 'utf8')).toBe(body); expect(Object.isFrozen(row)).toBe(true);
    expect(JSON.stringify(row)).not.toContain(body);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it.each([false, true])('never returns an intended-byte record after an actual write failure (completeBytes=%s)', async completeBytes => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-generated-write-')), path = join(root, 'worker.generated.ts'), body = 'export const value = 1;';
  try {
    faults.failIndex = 0; faults.failAfterWrite = completeBytes; faults.failure = Object.freeze({ neutral: 'failed-write' });
    await expect(writeWorkflowGeneratedInput(path, body)).rejects.toBe(faults.failure);
    if (completeBytes) expect(await readFile(path, 'utf8')).toBe(body);
  } finally { await Promise.allSettled(faults.jobs); await rm(root, { recursive: true, force: true }); }
});
it('returns only completed generator records for the actual private-module family', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-generated-write-'));
  try {
    const rows = await writeWorkflowPrivateProviderModules(root, { privateProviderEffects: effects });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const bytes = await readFile(row.path);
      expect(row.bytes).toBe(bytes.byteLength); expect(row.digest).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(Object.isFrozen(row)).toBe(true);
    }
  } finally { await Promise.allSettled(faults.jobs); await rm(root, { recursive: true, force: true }); }
});

it.each([undefined, false, 0])('retains the original falsy write failure after joining all siblings (%s)', async cause => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-generated-write-'));
  try {
    faults.failIndex = 0; faults.failure = cause;
    let rejected = false, observed: unknown = 'not-observed';
    try { await writeWorkflowPrivateProviderModules(root, { privateProviderEffects: effects }); } catch (value) { rejected = true; observed = value; }
    expect(rejected).toBe(true); expect(observed).toBe(cause);
    expect(faults.jobs).toHaveLength(2); expect(await Promise.allSettled(faults.jobs)).toHaveLength(2);
  } finally { await Promise.allSettled(faults.jobs); await rm(root, { recursive: true, force: true }); }
});
