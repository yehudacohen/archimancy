import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createCompilationObservation } from '@archimancy/compiler';
import { expect, test } from 'vitest';
import { withLocalCompiledGenerationCacheDirectory } from '../../compiler/src/pipeline/local-compiled-generation-cache.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

const entrypoint = resolve('packages/server/test/fixtures/local-native-api-nested-identity-query-app.ts');
const configurationEnvironment = {
  NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
  NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public',
  NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
  NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid',
};

async function fileDigests(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else {
        expect(entry.isFile()).toBe(true);
        files.set(relative(root, path), createHash('sha256').update(await readFile(path)).digest('hex'));
      }
    }
  }
  await visit(root);
  return files;
}

async function compile(root: string, excludedPorts: readonly number[], options: {
  readonly independentCompiler?: boolean;
  readonly cacheEnabled?: boolean;
  readonly source?: string;
  readonly unusedConfiguration?: string;
  readonly warmRetention?: boolean;
} = {}) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const input = {
    operationId: 'development',
    application: 'nested-identity-query-native-api',
    entrypoint: options.source ?? entrypoint,
    compositionName: 'composition',
    profile: 'local',
    privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released-v071-snapshot'),
    configurationEnvironment: { ...configurationEnvironment, NEUTRAL_UNUSED_COMPILE_CONFIG: options.unusedConfiguration },
    environment: 'retained',
    genericSupervisorRecordPaths: [join(root, 'generic-supervisor-state.json')],
    localRuntimeListenerHostPolicy: { excludedPorts },
    ...(options.warmRetention ? {
      localRuntimeOutputReuse: 'eligible-http-and-query' as const,
      localRuntimeGenerationRetentionHostPolicy: {
        maximumGenerations: 8,
        maximumStoredBytes: 1024 * 1024 * 1024,
        maximumPins: 16,
        inventory: { maximumEntries: 10000, maximumBytes: 256 * 1024 * 1024, maximumDepth: 16 },
      },
    } : {}),
    ...(!options.cacheEnabled ? { localRuntimeCompileCache: false as const } : {}),
  } satisfies Parameters<typeof createApiLocalNativeCompilerIssuer>[0];
  if (options.independentCompiler) {
    const directory = await compileInWorker(input);
    return { directory, files: await fileDigests(directory) };
  }
  const issuer = createApiLocalNativeCompilerIssuer(input);
  try {
    const observation = createCompilationObservation();
    const issued = await observation.run(() => issuer.issue('development'));
    const gateway = issued?.compilerExecution?.workloads?.processes
      .find(process => process.configuration?.some(value => value.delivery === 'privateFile'));
    if (!gateway) throw new Error('Missing genuine private-file workload');
    return { directory: gateway.props.cwd, files: await fileDigests(gateway.props.cwd), observation: observation.snapshot() };
  } finally {
    await issuer.close();
  }
}

/** Each worker has its own compiler owner and child slot. Two requests to
 * issuers in this test process would serialize at the compiler's global slot. */
function compileInWorker(input: Parameters<typeof createApiLocalNativeCompilerIssuer>[0]): Promise<string> {
  const worker = new Worker(new URL('./fixtures/local-generation-compiler-worker.mjs', import.meta.url), { workerData: input });
  let directory: string | undefined;
  let failure: Error | undefined;
  return new Promise((resolve, reject) => {
    worker.once('message', (value: unknown) => { if (typeof value === 'string') directory = value; });
    worker.once('error', cause => { failure = cause; });
    worker.once('exit', code => {
      if (code === 0 && directory) resolve(directory);
      else reject(failure ?? new Error('Independent Local compiler did not finish'));
    });
  });
}

test.each([false, true])('two fresh roots emit the same Local generation (concurrent: %s)', async (concurrent) => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-root-independence-')));
  try {
    const compileFirst = () => compile(join(parent, 'a'), [], { independentCompiler: concurrent });
    const compileSecond = () => compile(join(parent, 'different', 'state-root'), [24374], { independentCompiler: concurrent });
    let pair: ReadonlyArray<Awaited<ReturnType<typeof compile>>>;
    if (concurrent) {
      const joined = await Promise.allSettled([compileFirst(), compileSecond()]);
      pair = joined.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
    } else {
      pair = [await compileFirst(), await compileSecond()];
    }
    const [first, second] = pair;
    if (!first || !second) throw new Error('Missing compiled generation');
    expect(first.directory).not.toBe(second.directory);
    expect(basename(first.directory).slice(0, 64)).toBe(basename(second.directory).slice(0, 64));
    expect([...first.files.keys()].some(path => path.startsWith('private-configuration/'))).toBe(true);
    expect([...second.files.keys()].sort()).toEqual([...first.files.keys()].sort());
    // Report divergent filenames without printing the private configuration.
    expect([...first.files].filter(([path, digest]) => second.files.get(path) !== digest).map(([path]) => path)).toEqual([]);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 240_000);

test('restores verified compile output across two issuers and fresh roots', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-generation-reuse-')));
  const source = join(dirname(entrypoint), `.local-generation-reuse-${randomUUID()}.ts`);
  let copied = false;
  try {
    await writeFile(source, await readFile(entrypoint), { mode: 0o600, flag: 'wx' });
    copied = true;
    await withLocalCompiledGenerationCacheDirectory(join(parent, 'cache'), async () => {
      const options = { cacheEnabled: true, source };
      const decisions = (compiled: Awaited<ReturnType<typeof compile>>) => compiled.observation?.phases
        .map(phase => phase.phase)
        .filter(phase => phase.startsWith('compile-cache-') || phase.startsWith('LOCAL_COMPILE_CACHE_'));
      const first = await compile(join(parent, 'cold'), [], options);
      const second = await compile(join(parent, 'fresh'), [24374], { ...options, unusedConfiguration: 'unused' });
      expect([decisions(first), decisions(second)]).toEqual([['compile-cache-miss'], ['compile-cache-hit']]);
      expect(first.directory).not.toBe(second.directory);
      expect(second.files).toEqual(first.files);
      await appendFile(source, ' ');
      const third = await compile(join(parent, 'changed'), [], options);
      expect(decisions(third)).toEqual(['compile-cache-miss']);
    });
  } finally {
    await rm(parent, { recursive: true, force: true });
    if (copied) await rm(source, { force: true });
  }
}, 240_000);

test('restores verified compile output across two issuers and fresh roots with generation retention enabled', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-warm-generation-reuse-')));
  const source = join(dirname(entrypoint), `.local-warm-generation-reuse-${randomUUID()}.ts`);
  let copied = false;
  try {
    await writeFile(source, await readFile(entrypoint), { mode: 0o600, flag: 'wx' });
    copied = true;
    await withLocalCompiledGenerationCacheDirectory(join(parent, 'cache'), async () => {
      const options = { cacheEnabled: true, source, warmRetention: true };
      const decisions = (compiled: Awaited<ReturnType<typeof compile>>) => compiled.observation?.phases
        .map(phase => phase.phase)
        .filter(phase => phase.startsWith('compile-cache-') || phase.startsWith('LOCAL_COMPILE_CACHE_'));
      const first = await compile(join(parent, 'cold'), [], options);
      const second = await compile(join(parent, 'fresh'), [24374], { ...options, unusedConfiguration: 'unused' });
      expect([decisions(first), decisions(second)]).toEqual([['compile-cache-miss'], ['compile-cache-hit']]);
      expect(first.directory).not.toBe(second.directory);
      expect(second.files).toEqual(first.files);
      await appendFile(source, ' ');
      const third = await compile(join(parent, 'changed'), [], options);
      expect(decisions(third)).toEqual(['compile-cache-miss']);
    });
  } finally {
    await rm(parent, { recursive: true, force: true });
    if (copied) await rm(source, { force: true });
  }
}, 240_000);
