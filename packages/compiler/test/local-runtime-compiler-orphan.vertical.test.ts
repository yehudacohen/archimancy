import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { compilerDiscoveryBuildOptions } from '../src/pipeline/entrypoint-discovery-build.js';
const supported = process.release.name === 'node' && process.versions.bun === undefined && ['darwin', 'linux'].includes(process.platform);
function absentGroup(pid: number): boolean { try { process.kill(-pid, 0); return false; } catch (cause) { return !!cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH'; } }

it.runIf(supported)('real canonical compiler stops its blocked group under its independent Worker after the owning parent exits', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-orphan-'))), source = join(root, 'application.mjs'), parent = join(root, 'parent.mjs');
  const entered = join(root, 'entered'), receipt = join(root, 'child.json');
  const helper = new URL('./pipeline/local-runtime-compiler-process.js', import.meta.resolve('@archimancy/compiler')).href;
  await writeFile(source, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(entered)},'entered'); while(true){}`);
  const bundleFile = join(root, 'discovery-check.mjs');
  await build({ ...compilerDiscoveryBuildOptions(source, bundleFile), write: true });
  const sourceBundleDigest = `sha256:${createHash('sha256').update(await readFile(bundleFile)).digest('hex')}`;
  await rm(bundleFile, { force: true });
  const input = { entrypoint: source, compositionName: 'composition', profile: 'neutral', outDir: root,
    sourceBundleDigest, graphDigest: 'sha256:' + 'a'.repeat(64), sourcePlanDigest: 'sha256:' + 'a'.repeat(64),
    requirementsDigest: 'sha256:' + 'a'.repeat(64), expectedRuntimeSourceIdentity: 'sha256:' + 'a'.repeat(64), retainedOutputBudgetBytes: 1,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  await writeFile(parent, `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import {writeFileSync,existsSync} from 'node:fs';
const original=cp.spawn;cp.spawn=(...args)=>{const child=original(...args);writeFileSync(${JSON.stringify(receipt)},JSON.stringify({pid:child.pid}));return child;};syncBuiltinESMExports();
const {runIsolatedLocalRuntimeCompiler}=await import(${JSON.stringify(helper)});
const poll=setInterval(()=>{if(existsSync(${JSON.stringify(entered)}))process.exit(0);},5);
void runIsolatedLocalRuntimeCompiler(${JSON.stringify(input)},{heapMiB:1024,timeoutMs:8000}).catch((cause)=>{console.error(cause);process.exit(2);});`);
  const running = spawn(process.execPath, [parent], { detached: true, stdio: 'ignore' });
  const closed = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => { running.once('close', (code, signal) => resolve({ code, signal })); running.once('error', reject); });
  let childPid: number | undefined;
  try {
    expect(await closed).toEqual({ code: 0, signal: null });
    const record: unknown = JSON.parse(await readFile(receipt, 'utf8'));
    childPid = record && typeof record === 'object' && typeof Reflect.get(record, 'pid') === 'number' ? Reflect.get(record, 'pid') : undefined;
    if (!childPid || childPid <= 1 || childPid === process.pid) throw new Error('MISSING_OWN_NEUTRAL_CHILD');
    expect(await readFile(entered, 'utf8')).toBe('entered');
    const deadline = performance.now() + 15000;
    while (!absentGroup(childPid) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    expect(absentGroup(childPid)).toBe(true);
  } finally {
    if (childPid && childPid > 1 && childPid !== process.pid && !absentGroup(childPid)) try { process.kill(-childPid, 'SIGKILL'); } catch {}
    if (running.pid && running.pid > 1 && running.pid !== process.pid && !absentGroup(running.pid)) try { process.kill(-running.pid, 'SIGKILL'); } catch {}
    await closed.catch(() => {}); await rm(root, { recursive: true, force: true });
  }
}, 60000);
