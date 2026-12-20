// Starts the bundled local decision server (python/decision_server.py, the
// lifted Torchcast engine) over a pinned local model root and returns a
// loopback endpoint for ML.localDecision. The model root is complete and
// verified before load; nothing is downloaded. The server serves one request
// at a time and exits when its launcher goes away.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDecisionProvider, type DecisionWireInput, type DecisionWireOutput } from './decision-inference.js';
import { type ApplicationMLArtifact, type ApplicationMLProvider, ML } from './index.js';

/** The files whose bytes name a model root (kept in step with IDENTITY_FILES in decision_server.py). */
const identityFiles = ['SHA256SUMS', 'decision_config.json', 'config.json', 'tokenizer.json', 'tokenizer_config.json'] as const;
const serverScript = fileURLToPath(new URL('../python/decision_server.py', import.meta.url));

export interface LocalDecisionServerOptions {
  /** Absolute path of the pinned Python interpreter with the serving dependencies. */
  readonly python: string;
  /** Absolute path of the complete local model root (weights, SHA256SUMS, decision_config.json, tokenizer). */
  readonly modelRoot: string;
  /** The expected model-root identity, from localDecisionModelArtifact. */
  readonly artifactDigest: `sha256:${string}`;
  readonly device?: 'mps' | 'cuda' | 'cpu';
  /** Holds the weight-verification stamp and any framework cache; defaults to none (verify every start). */
  readonly stateDirectory?: string;
  readonly startupTimeoutMs?: number;
  /** A trained adapter to serve on the base, from trainDecisionAdapter. */
  readonly adapter?: { readonly directory: string; readonly digest: `sha256:${string}` };
}

export interface LocalDecisionServer {
  readonly endpoint: string;
  readonly model: string;
  readonly artifact: ApplicationMLArtifact;
  readonly pid: number;
  /** An ML.localDecision provider bound to this server. */
  provider(options?: { readonly maximumOptions?: number }): ApplicationMLProvider<DecisionWireInput, DecisionWireOutput>;
  close(): Promise<void>;
}

/** The content identity of a local model root: its weight checksums, serving settings and tokenizer. */
export async function localDecisionModelArtifact(modelRoot: string): Promise<ApplicationMLArtifact> {
  if (!isAbsolute(modelRoot)) throw new Error('A local decision model root must be an absolute path.');
  const hash = createHash('sha256');
  for (const name of identityFiles) {
    const data = await readFile(join(modelRoot, name));
    hash.update(Buffer.concat([Buffer.from(`${name}\0${data.length}\0`), data]));
  }
  const sums = (await readFile(join(modelRoot, 'SHA256SUMS'), 'utf8')).split('\n').map(line => line.trim().split(/\s+/u)).filter(entry => entry.length === 2);
  let sizeBytes = 0;
  for (const [, name] of sums) sizeBytes += (await stat(join(modelRoot, name ?? ''))).size;
  const config: unknown = JSON.parse(await readFile(join(modelRoot, 'decision_config.json'), 'utf8'));
  const modelVersion = config && typeof config === 'object' && typeof Reflect.get(config, 'model_name') === 'string' ? String(Reflect.get(config, 'model_name')) : 'unnamed';
  return ML.artifact({ digest: `sha256:${hash.digest('hex')}`, format: 'torchcast-decision', mediaType: 'application/vnd.archimancy.decision-model-root', sizeBytes, modelVersion });
}

/** The identity of a trained adapter: its settings and weights (kept in step with adapter_digest in decision_adapter.py). */
export async function decisionAdapterDigest(directory: string): Promise<`sha256:${string}`> {
  const hash = createHash('sha256');
  for (const name of ['adapter.json', 'adapter.safetensors']) {
    const data = await readFile(join(directory, name));
    hash.update(Buffer.concat([Buffer.from(`${name}\0${data.length}\0`), data]));
  }
  return `sha256:${hash.digest('hex')}`;
}

/** A base model root served with one adapter (kept in step with served_digest in decision_server.py). */
export async function adaptedDecisionModelArtifact(base: ApplicationMLArtifact, adapterDirectory: string): Promise<ApplicationMLArtifact> {
  const adapter = await decisionAdapterDigest(adapterDirectory);
  const sizeBytes = base.sizeBytes + (await stat(join(adapterDirectory, 'adapter.safetensors'))).size;
  return ML.artifact({ digest: `sha256:${createHash('sha256').update(`${base.digest}+${adapter}`).digest('hex')}`, format: 'torchcast-decision+adapter',
    mediaType: base.mediaType, sizeBytes, modelVersion: `${base.modelVersion}+${adapter.slice('sha256:'.length, 'sha256:'.length + 12)}`, source: base.digest });
}

export async function startLocalDecisionServer(options: LocalDecisionServerOptions): Promise<LocalDecisionServer> {
  for (const [label, path] of [['python', options.python], ['modelRoot', options.modelRoot]] as const) {
    if (!isAbsolute(path)) throw new Error(`Local decision server ${label} must be an absolute path.`);
  }
  const base = await localDecisionModelArtifact(options.modelRoot);
  if (base.digest !== options.artifactDigest) throw new Error(`Local decision model root ${options.modelRoot} is ${base.digest}, not the pinned ${options.artifactDigest}.`);
  const artifact = options.adapter ? await adaptedDecisionModelArtifact(base, options.adapter.directory) : base;
  // @environment user PATH
  const environment: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1' };
  // @environment user HOME
  if (process.env.HOME) environment.HOME = process.env.HOME;
  if (options.stateDirectory) environment.HF_HOME = join(options.stateDirectory, 'hf');
  const child = spawn(options.python, ['-I', '-B', serverScript, '--model-root', options.modelRoot, '--artifact-digest', options.artifactDigest,
    '--port', '0', '--device', options.device ?? 'mps', '--parent-pid', String(process.pid), ...(options.stateDirectory ? ['--state-dir', options.stateDirectory] : []),
    ...(options.adapter ? ['--adapter', options.adapter.directory, '--adapter-digest', options.adapter.digest] : [])],
  { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await exited; clearTimeout(timer);
  };
  try {
    const ready = await new Promise<{ readonly port: number; readonly model: string; readonly artifactDigest: unknown }>((resolve, reject) => {
      let stdout = '';
      const timer = setTimeout(() => reject(new Error('Local decision server did not become ready in time.')), options.startupTimeoutMs ?? 600_000);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
        const line = stdout.split('\n').find(candidate => candidate.startsWith('{"ready"'));
        if (!line) return;
        clearTimeout(timer);
        const parsed: unknown = JSON.parse(line);
        const port = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'port') : undefined;
        const model = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'model') : undefined;
        if (typeof port !== 'number' || typeof model !== 'string') reject(new Error('Local decision server sent an invalid ready line.'));
        else resolve({ port, model, artifactDigest: parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'artifactDigest') : undefined });
      });
      void exited.then(code => { clearTimeout(timer); reject(new Error(`Local decision server exited with ${code} before it was ready: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)); });
    });
    if (ready.artifactDigest !== artifact.digest) throw new Error(`Local decision server serves ${String(ready.artifactDigest)}, not ${artifact.digest}.`);
    const endpoint = `http://127.0.0.1:${ready.port}`;
    return Object.freeze({
      endpoint, model: ready.model, artifact, pid: child.pid ?? 0, close,
      provider: (providerOptions: { readonly maximumOptions?: number } = {}) => localDecisionProvider({ endpoint, model: ready.model, artifact,
        provider: 'local-torchcast', providerVersion: 'v1', ...(providerOptions.maximumOptions ? { maximumOptions: providerOptions.maximumOptions } : {}) }),
    });
  } catch (error) {
    await close();
    throw error;
  }
}

export { type DecisionAdapterSettings, type DecisionModelArtifactManifest, trainDecisionAdapter } from './decision-adapter-job.js';
