// Explicit real workspace-SDK component, UNRUN until selected under a current
// host claim and the operator's power/disk/watchdog/custody guards. No mocks,
// service output evaluation, provider/app/native/full-unit or performance grant.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { isNativeError, isProxy } from 'node:util/types';
import { stop, version } from 'esbuild';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { assertGeneratedRuntimeExecutionFilesCurrent } from '../src/application-containers/execution-files.js';
import { currentCompilerOwnedApiPort } from '../src/bundling/compiler-owned-api-port.js';
import { type BundlingObservation, withBundlingObservation } from '../src/bundling/observed-esbuild.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';

const closedChecks = new Set(['REACTIVE_OUTPUT_CLOSURE_CAPACITY', 'REACTIVE_OUTPUT_CLOSURE_INVALID',
  'REACTIVE_RUNTIME_BATCH_OUTPUT_UNEXPECTED', 'GENERATED_RUNTIME_MODULE_CLOSURE_INVALID',
  'SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED', 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID']);
function closedCheck(cause: unknown): string {
  if (!isNativeError(cause) || isProxy(cause)) return 'unclassified';
  const field = Object.getOwnPropertyDescriptor(cause, 'message');
  const message: unknown = field && Object.hasOwn(field, 'value') ? field.value : undefined;
  const code = typeof message === 'string' ? /^([A-Z][A-Z0-9_]{0,95})(?::|$)/u.exec(message)?.[1] : undefined;
  return code && closedChecks.has(code) ? code : 'unclassified';
}
async function boundedFile(path: string, maximumBytes: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.geteuid?.()
    || (before.mode & 0o022) !== 0 || before.size < 0 || before.size > maximumBytes) throw new Error('NEUTRAL_SHARED_OCI_FILE_INVALID');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const same = (info: typeof before) => info.dev === before.dev && info.ino === before.ino && info.size === before.size
    && info.uid === before.uid && info.mode === before.mode && info.nlink === before.nlink
    && info.mtimeMs === before.mtimeMs && info.ctimeMs === before.ctimeMs;
  try {
    if (!same(await handle.stat())) throw new Error('NEUTRAL_SHARED_OCI_FILE_CHANGED');
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) { const next = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!next.bytesRead) throw new Error('NEUTRAL_SHARED_OCI_FILE_CHANGED'); offset += next.bytesRead; }
    const extra = Buffer.alloc(1);
    if ((await handle.read(extra, 0, 1, offset)).bytesRead || !same(await handle.stat()) || !same(await lstat(path))) {
      throw new Error('NEUTRAL_SHARED_OCI_FILE_CHANGED');
    }
    return bytes;
  } finally { await handle.close(); }
}
async function currentClaim(expected?: { readonly claimId: string; readonly owner: string; readonly claimFile: string }) {
  const file = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_FILE;
  const claimId = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_ID, owner = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_OWNER;
  if (!file || resolve(file) !== file || !claimId || !owner) throw new Error('NEUTRAL_SHARED_OCI_CLAIM_REQUIRED');
  if (expected && (claimId !== expected.claimId || owner !== expected.owner || file !== expected.claimFile)) {
    throw new Error('NEUTRAL_SHARED_OCI_CLAIM_CHANGED');
  }
  const value: unknown = JSON.parse((await boundedFile(file, 65536)).toString('utf8'));
  const active: unknown = value && typeof value === 'object' ? Reflect.get(value, 'active') : undefined;
  if (!active || typeof active !== 'object' || Reflect.get(active, 'claimId') !== claimId || Reflect.get(active, 'owner') !== owner) {
    throw new Error('NEUTRAL_SHARED_OCI_CLAIM_NOT_CURRENT');
  }
  return { claimId, owner, claimFile: file };
}
async function persist(root: string, value: Readonly<Record<string, unknown>>) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  if (bytes.length > 65536) throw new Error('NEUTRAL_SHARED_OCI_RECEIPT_CAPACITY');
  const file = await open(join(root, 'actual-sdk-pair-result.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}

it.runIf(process.env.ARCHIMANCY_SHARED_OCI_SDK_CHARACTER === '1')('records a genuine bounded SDK query pair without evaluating generated services', async () => {
  const claim = await currentClaim();
  const selected = process.env.ARCHIMANCY_SHARED_OCI_SDK_RESULT_ROOT;
  if (!selected || resolve(selected) !== selected || !basename(selected).startsWith('neutral-shared-oci-sdk-')) {
    throw new Error('NEUTRAL_SHARED_OCI_RESULT_ROOT_REQUIRED');
  }
  const root = await realpath(selected), info = await lstat(selected);
  if (root !== selected || !info.isDirectory() || info.isSymbolicLink() || info.uid !== process.geteuid?.()
    || (info.mode & 0o777) !== 0o700 || (await readdir(root)).length !== 0) throw new Error('NEUTRAL_SHARED_OCI_RESULT_ROOT_INVALID');
  // This component exercises the maintained original workspace/cold facade,
  // not an installed owned-port or a borrowed historical API/unit identity.
  if (currentCompilerOwnedApiPort()) throw new Error('NEUTRAL_SHARED_OCI_SDK_MODE_INVALID');
  const here = createRequire(import.meta.url), facade = createRequire(new URL('../src/bundling/compiler-esbuild-api.ts', import.meta.url));
  const sdkPath = await realpath(here.resolve('esbuild'));
  if (sdkPath !== await realpath(facade.resolve('esbuild'))) throw new Error('NEUTRAL_SHARED_OCI_SDK_RESOLUTION_MISMATCH');
  const report: Record<string, unknown> = { schema: 'archimancy.neutralSharedOciSdkPair/v1', ...claim,
    scope: 'Workspace SDK output/file component only; no generated module evaluation, Docker, provider/app/native/full-unit/current authority or serving qualification.',
    outcome: 'not-started', phase: 'prepare', sdkVersion: version, sdkPath, sdkStopRequested: false,
    knownAbsent: false, executionClosureQualified: false };
  const started = performance.now(); let selectedSdk = false, passed = false;
  let primaryFailure: { readonly phase: 'prepare' | 'emit' | 'inspect'; readonly check: string } | undefined;
  const observations: BundlingObservation[] = [];
  try {
    const f = await localDevQueryBodyFixture({ splitSiblings: true });
    report.retainedNeutralInputRoot = f.root; // Retain source and failed/pass output DATA, never delete automatically.
    const outDir = join(root, 'emitted'); await mkdir(outDir, { mode: 0o700 });
    await currentClaim(claim); report.phase = 'emit'; selectedSdk = true;
    const artifacts = await withBundlingObservation(row => { observations.push(row); }, () => emitGeneratedApplicationReactive({
      graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'kubernetes' }));
    await currentClaim(claim); report.phase = 'inspect';
    const rows = [], memberships: Set<string>[] = [];
    for (const artifact of artifacts) {
      const files = artifact.container.executionFiles;
      if (!files) throw new Error('NEUTRAL_SHARED_OCI_FILE_CONTRACT_REQUIRED');
      await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, outDir, files);
      const source = await readFile(artifact.sourcePath), entryDigest = 'sha256:' + createHash('sha256').update(source).digest('hex');
      expect(entryDigest).toBe(artifact.digest);
      const modules = files.files.filter(row => row.kind === 'module').map(row => join(artifact.container.contextPath, row.path));
      memberships.push(new Set(modules));
      const metadata = await boundedFile(artifact.metafilePath, 16 * 1024 * 1024);
      rows.push({ nodeId: artifact.nodeId, source: artifact.sourcePath, entryDigest, image: artifact.container.image,
        imageDigest: artifact.container.sourceDigest, executionFiles: files, metafile: { path: artifact.metafilePath,
          bytes: metadata.length, sha256: createHash('sha256').update(metadata).digest('hex') } });
    }
    const first = memberships[0], shared = first ? [...first].filter(path => memberships.every(set => set.has(path))) : [];
    const physical = [];
    for (const path of shared) { const info = await lstat(path); expect(info.isFile() && !info.isSymbolicLink() && info.nlink === 1).toBe(true);
      physical.push({ path, device: info.dev, inode: info.ino, links: info.nlink, bytes: info.size }); }
    report.artifacts = rows; report.sharedFiles = physical; report.bundling = observations;
    expect(artifacts).toHaveLength(2); expect(observations).toHaveLength(1); expect(observations[0]?.entryCount).toBe(2);
    expect(shared.length).toBeGreaterThan(0);
    for (const artifact of artifacts) expect(artifact.container.executionFiles?.apiVersion).toBe('archimancy.runtimeExecutionFiles/v2alpha1');
    await currentClaim(claim); passed = true; report.outcome = 'assertions-passed';
  } catch (cause) {
    const phase = report.phase === 'emit' || report.phase === 'inspect' ? report.phase : 'prepare';
    primaryFailure = { phase, check: closedCheck(cause) };
    report.outcome = 'refused-or-failed'; report.closedCheck = primaryFailure.check; report.primaryFailure = primaryFailure;
  }
  finally {
    // stop() requests normal closure of this same original SDK. It is not a
    // joined PID/group proof; the operator must retain the actual whole return
    // and independently prove identified custody before canonical release.
    if (selectedSdk) {
      try { stop(); report.sdkStopRequested = true; }
      catch {
        passed = false; report.outcome = 'refused-or-failed';
        report.cleanupFailure = { phase: 'sdk-stop', check: 'unclassified' };
      }
    }
    report.elapsedMs = performance.now() - started; report.bundling = observations;
  }
  // Awaited exclusive write/sync/close errors propagate: a complete JSON body
  // alone is never a successful test, whole terminal or custody receipt.
  let persistencePhase: 'result-root-check' | 'result-persistence' = 'result-root-check';
  try {
    const finalRoot = await lstat(root);
    if (await realpath(selected) !== root || finalRoot.dev !== info.dev || finalRoot.ino !== info.ino
      || finalRoot.uid !== info.uid || finalRoot.mode !== info.mode) throw new Error('NEUTRAL_SHARED_OCI_RESULT_ROOT_CHANGED');
    persistencePhase = 'result-persistence';
    await persist(root, report);
  } catch {
    // Preserve a finite primary phase/check even when no reliable result file
    // could be committed. Never overwrite a partial/existing receipt or forward
    // an SDK/IO Error, cause, stack or path as a diagnostic substitute.
    throw new Error(`NEUTRAL_SHARED_OCI_RESULT_FAILED:${persistencePhase}:${primaryFailure?.phase ?? 'none'}:${primaryFailure?.check ?? 'none'}`);
  }
  if (!passed) throw new Error('NEUTRAL_SHARED_OCI_SDK_PAIR_NOT_PROVED');
}, 180000);
