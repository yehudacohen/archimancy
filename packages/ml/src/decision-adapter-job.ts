// typecast-file-boundary: examples are typed per decision; the job reads their labels and candidates as the generic records the wire uses.
// The adapter fine-tune job: trains a low-rank adapter for a decision on its
// labeled examples (python/decision_adapter.py), serves the result on the
// base, fits per-question temperatures on held-out calibration examples, and
// writes a versioned model-artifact manifest that names the base, the adapter
// and the calibration. Training loads the model: run it as a heavy run.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DecisionCalibration, type DecisionExamples, type DecisionModel, type DecisionQuestion, fitDecisionTemperature, systemOneRequests } from './decision-inference.js';
import type { ApplicationMLArtifact } from './index.js';
import { decisionAdapterDigest, localDecisionModelArtifact, startLocalDecisionServer } from './local-decision-server.js';

const adapterScript = fileURLToPath(new URL('../python/decision_adapter.py', import.meta.url));

export interface DecisionAdapterSettings {
  readonly rank?: number;
  readonly alpha?: number;
  /** Decoder blocks, counted from the last, whose MLP down projections get an adapter. */
  readonly layers?: number;
  readonly steps?: number;
  readonly learningRate?: number;
  readonly seed?: number;
}

export interface DecisionModelArtifactManifest {
  readonly apiVersion: 'archimancy.decisionModelArtifact/v1alpha1';
  readonly version: string;
  readonly decision: string;
  readonly questionVersion: string;
  readonly base: ApplicationMLArtifact;
  readonly adapter: { readonly directory: string; readonly digest: `sha256:${string}` } & Required<DecisionAdapterSettings>;
  /** The served identity: the base with this adapter. */
  readonly artifact: ApplicationMLArtifact;
  readonly training: { readonly examplesVersion: string; readonly rows: number; readonly seconds: number; readonly firstLoss: number; readonly lastLoss: number };
  /** Fitted on the calibration examples; pass it to ML.decision as its calibration. */
  readonly calibration: DecisionCalibration & { readonly examplesVersion: string;
    readonly metrics: Readonly<Record<string, { readonly negativeLogLikelihood: number; readonly brier: number; readonly expectedCalibrationError: number; readonly samples: number }>> };
}

export async function trainDecisionAdapter<TState extends object, Q extends Readonly<Record<string, DecisionQuestion>>>(options: {
  readonly python: string;
  readonly modelRoot: string;
  readonly artifactDigest: `sha256:${string}`;
  readonly decision: DecisionModel<TState, Q>;
  readonly training: DecisionExamples<TState, Q>;
  readonly calibration: DecisionExamples<TState, Q>;
  /** The artifact version, for example `record-match-adapter.v1`. */
  readonly version: string;
  /** An absolute, empty or new directory for the adapter and its manifest. */
  readonly directory: string;
  readonly settings?: DecisionAdapterSettings;
  readonly stateDirectory?: string;
}): Promise<DecisionModelArtifactManifest> {
  if (!isAbsolute(options.directory)) throw new Error('The adapter directory must be an absolute path.');
  if (options.training.decision !== options.decision.id || options.calibration.decision !== options.decision.id) throw new Error('Training and calibration examples must belong to the decision.');
  const settings = { rank: 8, alpha: 16, layers: 4, steps: 128, learningRate: 1e-4, seed: 0, ...options.settings };
  await mkdir(options.directory, { recursive: true });
  const rowsPath = join(options.directory, 'training-rows.jsonl');
  const rows = options.training.items.flatMap(item => systemOneRequests(options.decision.wire({ state: item.state, candidates: (item.candidates ?? {}) as never }))
    .flatMap(({ name, request }) => {
      const label = (item.labels as Record<string, string | undefined>)[name];
      const question = request.questions[name];
      return label === undefined || !question ? [] : [{ state: request.state, question, label }];
    }));
  if (rows.length === 0) throw new Error('The training examples label no question.');
  await writeFile(rowsPath, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`);
  const trained = await runPython(options.python, [adapterScript, '--model-root', options.modelRoot, '--artifact-digest', options.artifactDigest,
    '--rows', rowsPath, '--out', options.directory, '--rank', String(settings.rank), '--alpha', String(settings.alpha), '--layers', String(settings.layers),
    '--steps', String(settings.steps), '--learning-rate', String(settings.learningRate), '--seed', String(settings.seed),
    ...(options.stateDirectory ? ['--state-dir', options.stateDirectory] : [])]);
  const digest = await decisionAdapterDigest(options.directory);
  if (trained.adapterDigest !== digest) throw new Error('The trained adapter digest does not match its files.');
  const server = await startLocalDecisionServer({ python: options.python, modelRoot: options.modelRoot, artifactDigest: options.artifactDigest,
    adapter: { directory: options.directory, digest }, ...(options.stateDirectory ? { stateDirectory: options.stateDirectory } : {}) });
  try {
    const provider = server.provider();
    const samples: Record<string, { rawDistribution: Readonly<Record<string, number>>; label: string }[]> = {};
    for (const item of options.calibration.items) {
      const input = options.decision.wire({ state: item.state, candidates: (item.candidates ?? {}) as never });
      const answers = options.decision.interpret(input, await provider.predict(input, { modelId: options.decision.id, invocationId: `calibration_${globalThis.crypto.randomUUID()}`, signal: new AbortController().signal }));
      for (const [name, label] of Object.entries(item.labels as Record<string, string | undefined>)) {
        const answer = (answers as Record<string, { rawDistribution: Readonly<Record<string, number>> } | undefined>)[name];
        if (label === undefined || !answer) continue;
        samples[name] = [...(samples[name] ?? []), { rawDistribution: answer.rawDistribution, label }];
      }
    }
    const fitted = Object.fromEntries(Object.entries(samples).map(([name, list]) => [name, { ...fitDecisionTemperature(list), samples: list.length }]));
    const manifest: DecisionModelArtifactManifest = {
      apiVersion: 'archimancy.decisionModelArtifact/v1alpha1', version: options.version, decision: options.decision.id, questionVersion: options.decision.questionVersion,
      base: await localDecisionModelArtifact(options.modelRoot), adapter: { directory: options.directory, digest, ...settings }, artifact: server.artifact,
      training: { examplesVersion: `${options.training.version}@${options.training.digest}`, rows: rows.length, seconds: trained.seconds, firstLoss: trained.firstLoss, lastLoss: trained.lastLoss },
      calibration: { version: `${options.version}.calibration`, examplesVersion: `${options.calibration.version}@${options.calibration.digest}`,
        questions: Object.fromEntries(Object.entries(fitted).map(([name, value]) => [name, { temperature: value.temperature }])),
        metrics: Object.fromEntries(Object.entries(fitted).map(([name, { temperature: _temperature, ...metrics }]) => [name, metrics])) },
    };
    await writeFile(join(options.directory, 'model-artifact.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } finally { await server.close(); }
}

async function runPython(python: string, args: readonly string[]): Promise<{ adapterDigest: string; seconds: number; firstLoss: number; lastLoss: number }> {
  // @environment user PATH
  const environment: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
  // @environment user HOME: Passed on to the web build of `archimancy dev` and to the Python processes of
  //   `@archimancy/ml` decision models.
  if (process.env.HOME) environment.HOME = process.env.HOME;
  const child = spawn(python, ['-I', '-B', ...args], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
  const code = await new Promise<number | null>(resolve => child.once('exit', resolve));
  const line = stdout.trim().split('\n').at(-1) ?? '';
  if (code !== 0 || !line.startsWith('{"adapterDigest"')) throw new Error(`Adapter training exited with ${code}: ${(line || stderr.trim().split('\n').slice(-3).join(' | ')).slice(0, 2048)}`);
  const parsed: unknown = JSON.parse(line);
  // typecast: the training script prints these four fields on success, checked by the prefix above.
  return parsed as { adapterDigest: string; seconds: number; firstLoss: number; lastLoss: number };
}
