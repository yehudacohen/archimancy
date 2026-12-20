// REAL fixed-entry/Worker/discovery/esbuild lifecycle gate. No mocks, provider
// effects, application HTTP requests or serving-sibling PID qualification.
// Require prompt process-safety coverage + canonical heavy claim/build first.
// Default collection performs no fixture I/O, discovery, spawn, probe or signal.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, lstat, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { localApplicationRuntimeSourceSnapshot } from '../src/pipeline/local-application-runtime.js';
import { createIsolatedLocalDevQueryOwner } from '../src/pipeline/local-dev-query-process-owner.js';
import { localDevQueryBodyRequest } from '../src/pipeline/local-dev-query-protocol.js';
import { createLocalDevQueryStagePlan, inspectLocalDevQueryStagePlan } from '../src/pipeline/local-dev-query-stage.js';
import { observeLocalRuntimeStagedArtifactFiles } from '../src/pipeline/local-runtime-generation-inventory.js';
import { localRuntimeGraphFingerprint } from '../src/pipeline/local-runtime-graph-reproof.js';
import { neutralQueryProducerRequirements } from './fixtures/m2-query-producer-lowering.js';
import { localDevQueryParentDriverSource } from './fixtures/local-dev-query-parent-driver.js';

const enabled = process.env.ARCHIMANCY_LOCAL_DEV_QUERY_PROCESS_GATE === '1' && process.release.name === 'node'
  && process.versions.bun === undefined && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);
const gate = it.runIf(enabled), budget = 180_000;
const publicationPolicy = { maximumPlacements: 8, maximumStoredBytes: 128 * 1024 * 1024, maximumOutputBytes: 64 * 1024 * 1024, maximumOutputs: 32 };
// Negative/zero/denied/unknown probes never mean absence. Only already retained
// own fixture identities are passed here; no machine-wide process scan.
function absent(id: number): boolean {
  if (!Number.isSafeInteger(id) || Math.abs(id) <= 1 || Math.abs(id) === process.pid) throw Error('NEUTRAL_OWN_IDENTITY_INVALID');
  try { process.kill(id, 0); return false; }
  catch (cause) { return !!cause && typeof cause === 'object' && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ESRCH'; }
}
async function fixture(requestTimeoutMs = 30_000, refusePlan = false) {
  const suppliedReceipts = process.env.ARCHIMANCY_LOCAL_DEV_QUERY_PROCESS_RECEIPTS;
  if (!suppliedReceipts || !isAbsolute(suppliedReceipts) || resolve(suppliedReceipts) !== suppliedReceipts) throw Error('NEUTRAL_LIFECYCLE_RECEIPT_ROOT_REQUIRED');
  const receiptInfo = await lstat(suppliedReceipts);
  if (!receiptInfo.isDirectory() || receiptInfo.isSymbolicLink() || receiptInfo.uid !== process.geteuid?.()
    || (receiptInfo.mode & 0o777) !== 0o700 || await realpath(suppliedReceipts) !== suppliedReceipts) throw Error('NEUTRAL_LIFECYCLE_RECEIPT_ROOT_INVALID');
  const parent = resolve('.archimancy-tmp'); await mkdir(parent, { recursive: true });
  const sourceRoot = await realpath(await mkdtemp(join(parent, 'warm-query-source-')));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-warm-query-entry-')));
  const record = async (value: object) => {
    const bytes = JSON.stringify({ sourceRoot, fixtureRoot: root, ...value }, null, 2) + '\n';
    await writeFile(join(root, 'lifecycle-receipt.json'), bytes, { mode: 0o600 });
    // Retained outside the disposable fixture. Exact identities survive a clean
    // join; a passing assertion without a receipt does not qualify the campaign.
    await writeFile(join(suppliedReceipts, `${basename(root)}-${randomBytes(8).toString('hex')}.json`), bytes, { mode: 0o600, flag: 'wx' });
  };
  try {
  const entrypoint = join(sourceRoot, 'application.ts'), authored = await readFile(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), 'utf8');
  await writeFile(entrypoint, authored, { mode: 0o600 });
  await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(sourceRoot, 'query-reader-migrations'), { recursive: true });
  // Actual maintained discovery and snapshot, not synthetic callback locations
  // or an injected graph. No native contributor/provider execution occurs.
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
  if (!discovered.ok || !discovered.value.selectedImplementationPlan) throw Error('NEUTRAL_WARM_DISCOVERY_REFUSED');
  const { graph, selectedImplementationPlan: plan, sourceBundleDigest } = discovered.value;
  if (!plan) throw Error('NEUTRAL_WARM_PLAN_MISSING');
  if (typeof sourceBundleDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(sourceBundleDigest)) throw Error('NEUTRAL_WARM_SOURCE_BUNDLE_MISSING');
  const queries = graph.nodes.filter(node => node.kind === 'query');
  const alpha = queries.find(node => node.name === 'records.alpha' && node.version === 'v1'), beta = queries.find(node => node.name === 'records.beta' && node.version === 'v1');
  if (alpha?.kind !== 'query' || beta?.kind !== 'query' || alpha.handlerLocation?.file !== entrypoint) throw Error('NEUTRAL_WARM_CAPTURE_MISSING');
  const snapshot = await localApplicationRuntimeSourceSnapshot(graph, entrypoint), requirements = neutralQueryProducerRequirements(plan, root);
  const fingerprint = localRuntimeGraphFingerprint(graph);
  const descriptor = { entrypoint, compositionName: 'composition', profile: 'local', outDir: root, sourceBundleDigest,
    graphDigest: digestApplicationDeploymentValue(graph), sourcePlanDigest: refusePlan ? `sha256:${'f'.repeat(64)}` : digestApplicationDeploymentValue(plan), ...(fingerprint ? { graphFingerprint: fingerprint } : {}),
    requirementsDigest: requirements.digest, expectedRuntimeSourceIdentity: snapshot.identity, retainedOutputBudgetBytes: 128 * 1024 * 1024,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const input = { graph, input: descriptor, selection: { modulePath: entrypoint, baselineSource: authored, queryNodeId: alpha.id }, publicationPolicy,
    compilerPolicy: { heapMiB: 4096, maximumGroupRssMiB: 8192, timeoutMs: budget }, requestTimeoutMs };
  const owner = createIsolatedLocalDevQueryOwner(input);
  const member = (id: string) => {
    const rows = inspectLocalDevQueryStagePlan(createLocalDevQueryStagePlan(graph, id, root)).members;
    if (rows.length !== 1 || !rows[0]) throw Error('NEUTRAL_WARM_MEMBER_MISSING'); return rows[0];
  };
  const cleanup = async () => {
    try {
      await owner.close(); const state = owner.observation(), pid = state.processId;
      const confirmed = state.state === 'closed' && ['confirmed', 'not-started'].includes(state.retirement)
        && (pid === undefined || absent(pid) && absent(-pid));
      await record({ status: confirmed ? 'joined' : 'custody-retained', compilerPid: pid, terminal: confirmed, pidAndGroupAbsent: confirmed, observation: state });
      if (!confirmed) throw Error('NEUTRAL_WARM_RETIREMENT_UNCONFIRMED');
      // Only this fresh neutral fixture, only after owning close + exact absence.
      await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true });
    } catch (cause) { await record({ status: 'custody-retained', observation: owner.observation() }); throw cause; }
  };
  return { sourceRoot, root, entrypoint, authored, alpha: member(alpha.id), beta: member(beta.id), input, owner, record, cleanup };
  } catch (cause) { await record({ status: 'preparation-failed-custody-retained', terminal: false }); throw cause; }
}

gate('runs genuine fixed discovery, two warm body revisions and parent byte publication before exact owned-group retirement', async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); const pid = f.owner.observation().processId;
    if (!pid) throw Error('NEUTRAL_WARM_PID_MISSING');
    expect(absent(pid)).toBe(false); expect(absent(-pid)).toBe(false);
    const beforeAlpha = await readFile(f.alpha.sourcePath), beforeBeta = await readFile(f.beta.sourcePath);
    const bounds = { maximumEntries: 1024, maximumBytes: 64 * 1024 * 1024, maximumDepth: 32 };
    const sibling = await observeLocalRuntimeStagedArtifactFiles(f.root, f.beta.contextPath, bounds);
    for (const [index, label] of ['alpha-updated', 'alpha-second'].entries()) {
      const source = f.authored.replace('alpha-initial', label); await writeFile(f.entrypoint, source, { mode: 0o600 });
      const result = await f.owner.request(localDevQueryBodyRequest(f.owner.session, index + 1, source));
      await result.publication.assertCurrent(); expect(result.publication.placements).toHaveLength(1);
      expect(await readFile(f.alpha.sourcePath)).not.toEqual(beforeAlpha);
      expect(await readFile(f.alpha.sourcePath, 'utf8')).toContain(label);
      expect(await readFile(f.beta.sourcePath)).toEqual(beforeBeta);
      expect((await observeLocalRuntimeStagedArtifactFiles(f.root, f.beta.contextPath, bounds)).digest).toBe(sibling.digest);
      expect(f.owner.observation()).toMatchObject({ processId: pid, state: 'open', revision: index + 1, completed: index + 1 });
    }
    await f.record({ status: 'two-byte-publications', compilerPid: pid, servingPidProof: false, executionAuthority: false });
  } finally { await f.cleanup(); }
}, 240_000);

gate('retires a real initialized compiler on a short request deadline without releasing storage on IPC alone', async () => {
  const f = await fixture(1);
  try {
    await f.owner.initialize(); const source = f.authored.replace('alpha-initial', 'alpha-deadline');
    await writeFile(f.entrypoint, source, { mode: 0o600 });
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source))).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.cleanup(); }
}, 240_000);

gate('the fixed parent-EOF Worker retires its compiler group after the owning neutral parent is killed', async () => {
  const f = await fixture(), token = randomBytes(32).toString('hex'), driverPath = join(f.root, 'parent.mjs'), inputPath = join(f.root, 'parent-input.json'), readyPath = join(f.root, 'parent-ready.json');
  await writeFile(driverPath, localDevQueryParentDriverSource(import.meta.resolve('@archimancy/compiler')), { mode: 0o600 });
  await writeFile(inputPath, JSON.stringify({ token, owner: f.input }), { mode: 0o600 });
  const driver = spawn(process.execPath, ['--max-old-space-size=1024', driverPath, inputPath, readyPath], {
    detached: true, env: Object.fromEntries(['PATH', 'TMPDIR', 'TEMP', 'TMP'].flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]])), stdio: 'ignore' });
  let joined = false, compilerPid: number | undefined;
  const closed = new Promise<void>((resolve, reject) => { driver.once('close', () => { joined = true; resolve(); }); driver.once('error', reject); }); void closed.catch(() => {});
  try {
    await expect.poll(async () => {
      const decode = (text: string, kind: 'started' | 'ready') => {
        const row: unknown = JSON.parse(text);
        if (!row || typeof row !== 'object' || Reflect.get(row, 'kind') !== kind || Reflect.get(row, 'token') !== token || Reflect.get(row, 'driverPid') !== driver.pid) throw Error('NEUTRAL_DRIVER_IDENTITY_MISMATCH');
        const pid: unknown = Reflect.get(row, 'compilerPid');
        if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === driver.pid || compilerPid !== undefined && compilerPid !== pid) throw Error('NEUTRAL_DRIVER_COMPILER_IDENTITY_INVALID');
        compilerPid = pid;
      };
      try { decode(await readFile(readyPath + '.started', 'utf8'), 'started'); }
      catch (cause) { if (!cause || typeof cause !== 'object' || Object.getOwnPropertyDescriptor(cause, 'code')?.value !== 'ENOENT') throw cause; }
      let text: string;
      try { text = await readFile(readyPath, 'utf8'); }
      catch (cause) { if (cause && typeof cause === 'object' && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT' && !joined) return false; throw Error('NEUTRAL_DRIVER_READY_UNAVAILABLE'); }
      decode(text, 'ready'); return true;
    }, { timeout: budget, interval: 100 }).toBe(true);
    // This is exactly the ChildProcess spawned above, not a decoded child PID.
    expect(driver.kill('SIGKILL')).toBe(true); await closed;
    const pid = compilerPid; if (pid === undefined) throw Error('NEUTRAL_DRIVER_COMPILER_IDENTITY_MISSING');
    await expect.poll(() => absent(pid) && absent(-pid), { timeout: 10_000, interval: 50 }).toBe(true);
    if (!driver.pid || !absent(driver.pid) || !absent(-driver.pid)) throw Error('NEUTRAL_DRIVER_GROUP_UNCONFIRMED');
    // The test-side owner was never initialized; it issues no retirement proof
    // for the driver's child. Actual exact-group probes above are independent.
    await f.owner.close();
    await f.record({ status: 'parent-killed-groups-absent', driverPid: driver.pid, compilerPid: pid, joined, terminal: true, pidAndGroupAbsent: true, servingPidProof: false });
    await rm(f.sourceRoot, { recursive: true, force: true }); await rm(f.root, { recursive: true, force: true });
  } catch (cause) {
    // Preserve all fixture evidence on uncertain orphan/driver retirement. The
    // bounded child's own watchdog remains armed. No foreign/group force kill.
    if (!joined) driver.kill('SIGTERM');
    await f.record({ status: 'custody-retained', driverPid: driver.pid, compilerPid, joined }); throw cause;
  }
}, 240_000);


gate('names source boot when the real child refuses the selected-plan reproof before baseline emission', async () => {
  const f = await fixture(30_000, true);
  try {
    await expect(f.owner.initialize()).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', compilerFailurePhase: 'source-boot', retirement: 'unconfirmed' });
    await expect(lstat(f.alpha.contextPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await f.cleanup(); }
}, 240_000);
