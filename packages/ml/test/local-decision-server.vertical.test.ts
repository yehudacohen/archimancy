// Real-model run: starts the bundled decision server on a pinned local model
// root, runs the provider conformance suite against it, and evaluates a
// neutral held-out record-matching set zero-shot and few-shot. Opt in with
// ARCHIMANCY_DECISION_PYTHON and ARCHIMANCY_DECISION_MODEL_ROOT (and optionally
// ARCHIMANCY_DECISION_STATE_DIR, ARCHIMANCY_DECISION_EVALUATION_OUT, and
// ARCHIMANCY_DECISION_ADAPTER_DIR to also train and evaluate an adapter). Loading the
// model is a heavy run: take the heavy-window claim first.
import { writeFile } from 'node:fs/promises';
import { type DecisionAnswer, decisionCalibrationMetrics, evaluateDecisionAnswers, fitDecisionTemperature, ML } from '@archimancy/ml';
import { applicationDecisionProviderConformance } from '@archimancy/ml/decision-conformance';
import { localDecisionModelArtifact, type LocalDecisionServer, startLocalDecisionServer, trainDecisionAdapter } from '@archimancy/ml/local-decision-server';
import { installApplicationMLRuntimeResolver } from '@archimancy/ml/runtime';
import { type } from 'arktype';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordMatchExamples, recordMatchGroups, recordMatchTrainingGroups } from './fixtures/record-match-cases.js';

const python = process.env.ARCHIMANCY_DECISION_PYTHON;
const modelRoot = process.env.ARCHIMANCY_DECISION_MODEL_ROOT;
const live = python && modelRoot ? describe : describe.skip;

const Match = ML.decision('record-match.v1', {
  state: type({ mention: 'string' }),
  questions: { entry: ML.question.choice({ instructions: 'Select the catalog entry that the mention describes exactly, including edition, version, format and location. If the mention describes something not listed, choose none.', none: 'None of the listed entries is the item the mention describes.' }) },
  calibration: { version: 'record-match-bar.v1', questions: { entry: { minimumProbability: 0.9 } } },
});

live('local decision server on a real model', () => {
  let server: LocalDecisionServer | undefined;
  const started = () => { if (!server) throw new Error('server not started'); return server; };
  beforeAll(async () => {
    const artifact = await localDecisionModelArtifact(modelRoot ?? '');
    const startedAt = performance.now();
    server = await startLocalDecisionServer({ python: python ?? '', modelRoot: modelRoot ?? '', artifactDigest: artifact.digest,
      ...(process.env.ARCHIMANCY_DECISION_STATE_DIR ? { stateDirectory: process.env.ARCHIMANCY_DECISION_STATE_DIR } : {}) });
    console.log(JSON.stringify({ ready: { model: server.model, artifact: artifact.digest, seconds: Math.round(performance.now() - startedAt) / 1000 } }));
  }, 900_000);
  afterAll(async () => { await server?.close(); });

  applicationDecisionProviderConformance({ describe, it: (name, body) => it(name, body, 120_000) }, async () => ({ provider: started().provider(), maximumCandidates: 8 }));

  it('evaluates the held-out record-matching set zero-shot and few-shot', async () => {
    const report = await evaluate(started(), ['zero-shot', 'few-shot']);
    console.log(JSON.stringify(report, null, 2));
    if (process.env.ARCHIMANCY_DECISION_EVALUATION_OUT) await writeFile(process.env.ARCHIMANCY_DECISION_EVALUATION_OUT, `${JSON.stringify(report, null, 2)}\n`);
    expect(report.cases).toBe(recordMatchGroups.reduce((total, group) => total + group.mentions.length, 0));
  }, 1_800_000);

  const adapterDirectory = process.env.ARCHIMANCY_DECISION_ADAPTER_DIR;
  (adapterDirectory ? it : it.skip)('trains an adapter, records its calibration identity and evaluates it on the held-out set', async () => {
    await started().close();
    const artifact = await localDecisionModelArtifact(modelRoot ?? '');
    const asExamples = (version: string, groups: typeof recordMatchTrainingGroups) => Match.examples(version, groups.flatMap(group => group.mentions.map(mention => ({
      state: { mention: mention.text }, candidates: { entry: group.entries }, labels: { entry: mention.label } }))));
    const manifest = await trainDecisionAdapter({ python: python ?? '', modelRoot: modelRoot ?? '', artifactDigest: artifact.digest, decision: Match,
      training: asExamples('record-match-training.v1', recordMatchTrainingGroups),
      calibration: Match.examples('record-match-calibration.v1', recordMatchExamples.map(example => ({ state: { mention: example.text }, candidates: { entry: example.entries }, labels: { entry: example.label } }))),
      version: 'record-match-adapter.v1', directory: adapterDirectory ?? '', settings: { steps: 96 },
      ...(process.env.ARCHIMANCY_DECISION_STATE_DIR ? { stateDirectory: process.env.ARCHIMANCY_DECISION_STATE_DIR } : {}) });
    expect(manifest.artifact.source).toBe(artifact.digest);
    expect(manifest.calibration.questions.entry?.temperature).toBeGreaterThan(0);
    const adapted = await startLocalDecisionServer({ python: python ?? '', modelRoot: modelRoot ?? '', artifactDigest: artifact.digest,
      adapter: { directory: manifest.adapter.directory, digest: manifest.adapter.digest } });
    try {
      const report = { manifest: { artifact: manifest.artifact.digest, training: manifest.training, calibration: manifest.calibration }, ...await evaluate(adapted, ['zero-shot']) };
      console.log(JSON.stringify(report, null, 2));
      if (process.env.ARCHIMANCY_DECISION_EVALUATION_OUT) await writeFile(`${process.env.ARCHIMANCY_DECISION_EVALUATION_OUT}.adapter.json`, `${JSON.stringify(report, null, 2)}\n`);
    } finally { await adapted.close(); }
  }, 3_600_000);
});

async function evaluate(server: LocalDecisionServer, modes: readonly ('zero-shot' | 'few-shot')[]): Promise<Record<string, unknown> & { cases: number }> {
  const dispose = installApplicationMLRuntimeResolver(() => server.provider());
  try {
    const examples = Match.examples('record-match-examples.v1', recordMatchExamples.map(example => ({ state: { mention: example.text },
      candidates: { entry: example.entries }, labels: { entry: example.label } })));
    const report: Record<string, unknown> & { cases: number } = { model: server.model, artifact: server.artifact.digest, cases: 0 };
    for (const mode of modes) {
      const samples: { answer: DecisionAnswer; label: string; latencyMs: number }[] = [];
      for (const group of recordMatchGroups) {
        for (const mention of group.mentions) {
          const result = await Match.decide({ state: { mention: mention.text }, candidates: { entry: group.entries }, ...(mode === 'few-shot' ? { examples } : {}), timeoutMs: 120_000 });
          samples.push({ answer: result.answers.entry, label: mention.label, latencyMs: result.usage?.latencyMs ?? 0 });
        }
      }
      const top = (answer: DecisionAnswer) => Object.entries(answer.distribution).sort(([, a], [, b]) => b - a)[0]?.[0];
      const latencies = samples.map(sample => sample.latencyMs).sort((a, b) => a - b);
      report.cases = samples.length;
      report[mode] = {
        topAccuracy: samples.filter(sample => top(sample.answer) === sample.label).length / samples.length,
        atBar: evaluateDecisionAnswers(samples, 'none'),
        ...decisionCalibrationMetrics(samples.map(sample => ({ distribution: sample.answer.distribution, label: sample.label }))),
        fittedTemperature: fitDecisionTemperature(samples.map(sample => ({ rawDistribution: sample.answer.rawDistribution, label: sample.label }))),
        latencyMs: { median: latencies[Math.floor(latencies.length / 2)], max: latencies.at(-1) },
        misses: samples.filter(sample => top(sample.answer) !== sample.label).map(sample => ({ label: sample.label, top: top(sample.answer), p: Math.max(...Object.values(sample.answer.distribution)) })),
      };
    }
    return report;
  } finally { dispose(); }
}
