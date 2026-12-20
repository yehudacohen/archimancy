// Opt-in real emitted-entry checkpoint. Canonical packages + exclusive heavy
// claim required. No Docker/SQL/server/application code execution in this gate.
import { mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { withGeneratedExecutionFileFinalization, assertFinalizedGeneratedExecutionArtifact } from '../src/application-containers/execution-file-finalization.js';
import { applyGeneratedApplicationSourceMapPolicy } from '../src/pipeline/index.js';
import { typeKroContainerArtifactReference } from '../src/pipeline/application-artifacts.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { withIsolatedNativeRuntimePreflight, withNativeRuntimePreflightBatchQualification } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { packRetainedDebugCapsule } from '../src/artifacts/retained-debug-capsule.js';
import { writeArtifactInventory } from '../src/artifacts/storage.js';

const owned = vi.hoisted(() => ({ parsers: [] as ChildProcess[] })); // typecast: Passive recording of real spawned children, never a PID selector.
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    if (args[2]?.detached === true) {
      owned.parsers.push(child);
      // Observe the returned child before any reply/bootstrap; never use log
      // text as a PID selector. Missing output leaves outer custody unproven.
      try { if (child.pid) console.info(JSON.stringify({ gate:'neutral-query-parser-launched',pid:child.pid,pgid:child.pid })); }
      catch { /* Observation failure must not interrupt the actual spawn owner. */ }
    }
    return child;
  } };
});
function absent(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (cause) { return cause !== null && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH'; }
}

// Fixed checkpoint sizes, not a caller-selected admission/DEV policy. The 85
// case exercises member-count scale, not the original's bytes/import complexity.
it.runIf(process.env.ARCHIMANCY_LOCAL_REACTIVE_EXECUTION_GATE === '1').each([10, 85])('admits %i real neutral query receivers across map retention policies', async receiverCount => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-map-entry-')));
  let joined = false;
  try {
    const application = app('query-map-entry', { namespace: 'query-map-entry' });
    const records = pgTable('query_map_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    for (let index = 0; index < receiverCount; index++) {
      const query = application.query(`records.read${index}.v1`, { input: type({}), output: type({ ok: 'boolean' }),
        database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
      application.gateway(`reads${index}`, { queries: [query], deployment: { namespace: 'query-map-entry',
        cursorSecret: { name: 'query-map-cursor', key: 'secret' }, authenticate: async () => { throw new Error('Neutral checkpoint denies authentication'); } } });
    }
    const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('NEUTRAL_GRAPH_MISSING');
    // Native compiler emission explicitly disables runtime packing. This gate
    // covers that native path plus lossless diagnostic-only packing; retained
    // runtime loader-stub digest compatibility is a distinct unqualified path.
    for (const mode of ['disabled', 'diagnostic-capsule'] as const) {
      const outDir = join(root, mode), began = performance.now();
      const artifacts = await withGeneratedExecutionFileFinalization(outDir, { emit: mode !== 'disabled' }, () =>
        emitGeneratedApplicationReactive({ graph, outDir: join(outDir, 'reactive'), entrypoint: import.meta.filename,
          executionTarget: 'local', packRetainedRuntime: false }));
      expect(artifacts).toHaveLength(receiverCount);
      // This is the native bundle handoff format; producer entries/containers
      // are real outputs, never patched to omit a declared member.
      const manifest = join(outDir, 'bundle.json');
      await writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
        spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, reactive: artifacts.map(artifact => ({ name: artifact.name,
          nodeId: artifact.nodeId, source: artifact.sourcePath, digest: artifact.digest, container: typeKroContainerArtifactReference(artifact.container),
          executionNodeIds: [artifact.nodeId], databaseConsumerNodeIds: artifact.databaseConsumerNodeIds })) } }), { mode: 0o600 });
      await applyGeneratedApplicationSourceMapPolicy(outDir, { emit: mode !== 'disabled' });
      const capsule = await packRetainedDebugCapsule(outDir);
      for (const [index, artifact] of artifacts.entries()) await assertFinalizedGeneratedExecutionArtifact(artifact, outDir, index, 'post-packing');
      const storage = await writeArtifactInventory(outDir, { retention: 'retained', retainedOutputBudgetBytes: 700 * 1024 * 1024 });
      expect(storage.logicalBytes).toBeLessThan(700 * 1024 * 1024);
      const entrySizes = await Promise.all(artifacts.map(async artifact => (await stat(artifact.sourcePath)).size));
      const entryBytes = entrySizes.reduce((sum, bytes) => sum + bytes, 0);
      // Same bytes and resolver locations in both arms. Rotate order across
      // map modes; these are paired component clocks, not original speedup.
      const arms = mode === 'disabled' ? ['serial','batch'] as const : ['batch','serial'] as const;
      const results = new Map<string, Awaited<ReturnType<typeof readLocalRuntimeArtifacts>>>();
      for (const arm of arms) {
        const firstParser = owned.parsers.length, started = performance.now();
        const read = () => withIsolatedNativeRuntimePreflight(() => readLocalRuntimeArtifacts(manifest, outDir), { heapMiB: 2048, timeoutMs: 30_000 });
        const selected = arm === 'batch' ? await withNativeRuntimePreflightBatchQualification(read) : await read();
        results.set(arm,selected); expect(selected).toHaveLength(receiverCount);
        const groups = owned.parsers.slice(firstParser).map(child => {
          if (!child.pid) throw Error('NEUTRAL_PARSER_PID_MISSING');
          return { pid:child.pid,rootAbsent:absent(child.pid),groupAbsent:absent(-child.pid) };
        });
        expect(groups).toHaveLength(arm === 'batch' ? 1 : receiverCount);
        for (const group of groups) { expect(group.rootAbsent).toBe(true); expect(group.groupAbsent).toBe(true); }
        console.info(JSON.stringify({ gate:'neutral-query-preflight-inventory-pair',mode,arm,receiverCount,
          artifacts:selected.length,entryBytes,smallestEntryBytes:Math.min(...entrySizes),largestEntryBytes:Math.max(...entrySizes),elapsedMs:Math.round(performance.now() - started),groups,qualifiedOriginalSpeedup:false }));
      }
      expect(results.get('batch')).toEqual(results.get('serial'));
      const selected = results.get('batch'); if (!selected) throw Error('NEUTRAL_BATCH_INVENTORY_MISSING');
      for (const artifact of selected) {
        const contract = artifact.container?.executionFiles; if (!contract) throw new Error('NEUTRAL_CONTRACT_MISSING');
        expect(contract.files.filter(file => file.kind === 'source-map').map(file => file.path))
          .toEqual([]);
        await expect(readFile(artifact.source + '.map')).rejects.toMatchObject({ code: 'ENOENT' });
      }
      if (mode === 'diagnostic-capsule') expect(capsule.members.filter(member => member.path.endsWith('.map'))).toHaveLength(receiverCount);
      console.info(JSON.stringify({ gate: 'neutral-query-file-inventory', mode, receiverCount, artifacts: selected.length, entryBytes, retainedLogicalBytes:storage.logicalBytes, elapsedMs: Math.round(performance.now() - began),
        reached: 'native-inventory-after-real-isolated-preflight', applicationStarted: false }));
    }
    joined = true;
  } finally {
    const groups = owned.parsers.flatMap(child => child.pid ? [{ pid: child.pid, rootAbsent: absent(child.pid), groupAbsent: absent(-child.pid) }] : []);
    console.info(JSON.stringify({ gate: 'neutral-query-parser-custody', groups }));
    for (const group of groups) { expect(group.rootAbsent).toBe(true); expect(group.groupAbsent).toBe(true); }
    // Even success retains this exact root until the outer claim owner joins
    // the Vitest/bundler group as well. It alone may remove a successful root
    // after neutral-prefix/euid/non-symlink checks. Uncertainty retains it.
    console.info(JSON.stringify({ gate:'neutral-query-fixture-retained',root,receiverCount,passed:joined,
      cleanup:'outer-owner-after-exact-join-only' }));
  }
}, 240_000);
