/** @internal One owned resolver replay, never a raw
 * PluginBuild.resolve callback returned to a caller or used after rebuild. */
import { isAbsolute, resolve } from 'node:path';
import { isProxy } from 'node:util/types';
import type { BuildOptions, BuildContext, Plugin, ResolveOptions } from 'esbuild';
import { ArtifactWitnessSession } from './artifact-build-witnesses.js';
import { context } from './compiler-esbuild-api.js';
import { currentCompilerOwnedApiPort } from './compiler-owned-api-port.js';
import { observeApplicationBuildResolutionCoverage, sameApplicationBuildMetafilePaths, sameApplicationBuildResolutionReplay, type ApplicationBuildMetafileResolutionObservation, type ApplicationBuildResolutionCoverageInput } from './application-build-resolution-coverage.js';
import { applicationBuildResolutionWire } from './application-build-resolution-wire.js';

interface Query { readonly specifier: string; readonly importer: string; readonly resolveDir: string; readonly kind: 'entry-point' | 'import-statement' | 'require-call' | 'dynamic-import' | 'require-resolve'; }
interface Row { readonly query: string; readonly outcome: string; }
const unjoinedReplays = new WeakSet<object>();
function invalid(check: 'input' | 'owner' | 'create' | 'operation' | 'resolution' | 'protocol' | 'close-incomplete') {
  const error = new Error(`APPLICATION_BUILD_RESOLUTION_REPLAY_UNAVAILABLE check=${check}`);
  if (check === 'close-incomplete') unjoinedReplays.add(error);
  return error;
}
/** The original replay could not verify SDK context retirement. Cold fallback
 * may proceed only after a joined replay, even when there is a valid bundle. */
export function isUnjoinedApplicationBuildReplay(cause: unknown): cause is Error {
  return cause !== null && typeof cause === 'object' && unjoinedReplays.has(cause);
}
function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || isProxy(value)) throw invalid('input');
  const row = Object.getOwnPropertyDescriptor(value, key);
  if (!row || !Object.hasOwn(row, 'value')) throw invalid('input');
  return row.value;
}
function queries(value: readonly Query[]): readonly Query[] {
  if (isProxy(value) || !Array.isArray(value) || value.length > 16384 || Reflect.ownKeys(value).length !== value.length + 1) throw invalid('input');
  const result: Query[] = []; let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const row = own(value, String(i));
    if (!row || typeof row !== 'object' || isProxy(row) || ![Object.prototype, null].includes(Object.getPrototypeOf(row))
      || Reflect.ownKeys(row).length !== 4) throw invalid('input');
    const specifier = own(row, 'specifier'), importer = own(row, 'importer'), resolveDir = own(row, 'resolveDir'), kind = own(row, 'kind');
    const text = (v: unknown): v is string => typeof v === 'string' && v.length <= 32768 && !/[\0\r\n]/u.test(v);
    if (!text(specifier) || !specifier || !text(importer) || !text(resolveDir) || !isAbsolute(resolveDir) || resolve(resolveDir) !== resolveDir
      || (importer !== '' && (!isAbsolute(importer) || resolve(importer) !== importer))
      || (kind !== 'entry-point' && kind !== 'import-statement' && kind !== 'require-call' && kind !== 'dynamic-import' && kind !== 'require-resolve')
      || (/^[a-z][a-z0-9+.-]*:/iu.test(specifier) && !specifier.startsWith('node:'))) throw invalid('input');
    const captured = Object.freeze({ specifier, importer, resolveDir, kind });
    bytes += Buffer.byteLength(JSON.stringify(captured)); if (bytes > 16 * 1024 * 1024) throw invalid('input'); result.push(captured);
  }
  return Object.freeze(result);
}
/** Fresh options/plugins must come from the owning current emitter. Queries
 * are private DATA, not permission to probe a path. The enclosing compiler
 * owns its original deadline/watchdog and Source/privacy/read policy.
 *
 * This whole operation creates ONE context through the existing nominal port,
 * runs resolve ONLY inside onStart of its tracked rebuild, and awaits disposal
 * before returning DATA. It never evaluates app/output code or issues closure,
 * cache, output, runtime or authority proof. Actual resolver equivalence and
 * comparison against BUILD-CONSUMED outcomes remain mandatory integration work. */
export async function replayApplicationBuildResolutions(options: BuildOptions, input: readonly Query[], session: ArtifactWitnessSession): Promise<readonly Row[]> {
  const selected = queries(input), port = currentCompilerOwnedApiPort();
  if (!port) throw invalid('owner');
  const workingDirectory = options.absWorkingDir;
  if (options.inject?.length || !workingDirectory || !isAbsolute(workingDirectory) || resolve(workingDirectory) !== workingDirectory) throw invalid('input');
  let phase: 'creating' | 'running' | 'joining' = 'creating', entered = false, completed = false;
  let work: BuildContext | undefined, failure: Error | undefined, refusal: 'protocol' | 'resolution' | undefined; const rows: Row[] = []; let outcomeBytes = 0;
  const refuse = (check: 'protocol' | 'resolution'): never => { refusal ??= check; throw invalid(check); };
  const plugin: Plugin = { name: 'archimancy-outer-owned-resolution-replay', setup(owner) {
    owner.onStart(async () => {
      if (phase !== 'running' || entered || currentCompilerOwnedApiPort() !== port) refuse('protocol'); entered = true;
      for (const query of selected) {
        const resolveOptions: ResolveOptions = { importer: query.importer, namespace: 'file', resolveDir: query.resolveDir, kind: query.kind, with: {} };
        const result = await owner.resolve(query.specifier, resolveOptions);
        if (phase !== 'running' || currentCompilerOwnedApiPort() !== port || result.errors.length || result.warnings.length
          || result.pluginData !== undefined || typeof result.path !== 'string' || result.path.length > 32768
          || typeof result.namespace !== 'string' || result.namespace.length > 256 || typeof result.suffix !== 'string' || result.suffix.length > 4096
          || typeof result.external !== 'boolean' || typeof result.sideEffects !== 'boolean') refuse('resolution');
        const { query: key, outcome } = applicationBuildResolutionWire(query, result);
        outcomeBytes += Buffer.byteLength(key) + Buffer.byteLength(outcome); if (outcomeBytes > 16 * 1024 * 1024) refuse('resolution');
        rows.push(Object.freeze({ query: key, outcome }));
      }
      completed = true;
    });
  } };
  try {
    // Use the same resolution policy. No authored target is an entrypoint here;
    // empty, fixed internal input triggers only the owned operation callbacks.
    // write:false withholds output publication. Log text stays suppressed.
    const { entryPoints: _entries, stdin: _stdin, ...selectedOptions } = options;
    work = await context({ ...selectedOptions, plugins: [...(options.plugins ?? []), plugin], write: false, metafile: true, logLevel: 'silent',
      stdin: { contents: '', sourcefile: 'archimancy-internal-resolution-replay.js', resolveDir: workingDirectory, loader: 'js' } });
    if (currentCompilerOwnedApiPort() !== port) throw invalid('owner');
    phase = 'running'; const result = await work.rebuild();
    if (!entered || !completed || rows.length !== selected.length || result.errors.length) throw invalid('protocol');
  } catch { failure = invalid(refusal ?? (work ? 'operation' : 'create')); session.ineligible('resolution-unclosed'); }
  phase = 'joining';
  if (work) { try { await work.dispose(); } catch { failure = invalid('close-incomplete'); session.ineligible('resolution-unclosed'); } }
  if (failure) throw failure;
  if (currentCompilerOwnedApiPort() !== port) { session.ineligible('resolution-unclosed'); throw invalid('owner'); }
  // No successful witness registration can precede actual tracked rebuild AND
  // context disposal. Failure DATA never masquerades as a successful replay.
  for (const row of rows) session.resolution(row.query, row.outcome);
  return Object.freeze(rows);
}


/** @internal Unselected matched resolver replay. The current source driver
 * must supply genuine build-consumed metadata and separately prove inputs,
 * configuration, plugin loads and the unit. This opens no cache or runtime. */
export async function reproveApplicationBuildResolutions(options: BuildOptions, input: ApplicationBuildResolutionCoverageInput,
  session: ArtifactWitnessSession): Promise<boolean> {
  const coverage = observeApplicationBuildResolutionCoverage(input), before = session.observation();
  if (!coverage || options.absWorkingDir !== coverage.workingDirectory || before.incomplete || before.resolutions) {
    session.ineligible('resolution-unclosed'); return false;
  }
  const fresh = await replayApplicationBuildResolutions(options, coverage.queries, session);
  const after = session.observation();
  if (after.incomplete || after.resolutions !== fresh.length) { session.ineligible('resolution-unclosed'); return false; }
  if (!sameApplicationBuildResolutionReplay(coverage, fresh)) { session.ineligible('resolution-changed'); return false; }
  return true;
}

/** Fresh path replay for a joined, matched normal build. This uses the owning
 * compiler context with an empty input and compares only concrete paths.
 * Callers still owe the remaining currentness proofs, including every
 * unresolved runtime marker and the original side-effect/configuration data. */
export async function reproveApplicationBuildMetafilePaths(options: BuildOptions,
  observed: ApplicationBuildMetafileResolutionObservation): Promise<boolean> {
  const entry = observed.paths[0]?.query;
  if (entry?.kind !== 'entry-point' || options.absWorkingDir !== entry.resolveDir || options.stdin !== undefined
    || !Array.isArray(options.entryPoints) || options.entryPoints.length !== 1 || options.entryPoints[0] !== entry.specifier) return false;
  const witness = new ArtifactWitnessSession();
  const fresh = await replayApplicationBuildResolutions(options, observed.paths.map(row => row.query), witness);
  return !witness.observation().incomplete && sameApplicationBuildMetafilePaths(observed, fresh);
}
