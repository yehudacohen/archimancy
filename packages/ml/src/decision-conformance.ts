// Conformance suite for decision providers. Any ML provider that serves a
// DecisionInference model (a local open model, a hosted service behind its
// own binding, a fixture) runs this against its own factory:
//
//   applicationDecisionProviderConformance({ describe, it }, async () => ({ provider, close }));
//
// It checks the decision contract, not semantic quality: complete
// distributions over exactly the offered options, the model identity, bounded
// option counts, and cancellation. Quality qualification is per role, on
// frozen labeled cases, with fitDecisionTemperature and evaluateDecisionAnswers.
import { type } from 'arktype';
import type { DecisionWireInput, DecisionWireOutput } from './decision-inference.js';
import { decisionNoneOption, decisionSumTolerance, decisionUnknownOption, defineDecision, question } from './decision-inference.js';
import { type ApplicationMLProvider, ML } from './index.js';

export interface DecisionConformanceSubject {
  readonly provider: ApplicationMLProvider<DecisionWireInput, DecisionWireOutput>;
  /** The most candidates one choice question may carry. */
  readonly maximumCandidates?: number;
  close?(): Promise<void>;
}

interface TestApi {
  describe(name: string, body: () => void): void;
  it(name: string, body: () => Promise<void>, timeout?: number): void;
}

const neutral = defineDecision('decision-conformance.v1', {
  state: type({ text: 'string' }),
  questions: {
    pick: question.choice({ instructions: 'Select the candidate the text describes.', none: 'No candidate matches the text.' }),
    holds: question.boolean({ proposition: 'The text describes a color.' }),
    grade: question.score({ instructions: 'Rate how specific the text is.', rubric: 'specificity.v1', bins: [
      { id: 'low', description: 'Vague.' }, { id: 'medium', description: 'Somewhat specific.' }, { id: 'high', description: 'Very specific.' }] }),
  },
});

function wire(candidates: number): DecisionWireInput {
  const options = Object.fromEntries([...Array.from({ length: candidates }, (_, index) => [`candidate-${index}`, `Neutral candidate number ${index}.`]),
    [decisionNoneOption, 'No candidate matches the text.']]);
  return {
    protocol: 'archimancy.decision/v1',
    state: { text: 'A deep blue color.' },
    questions: {
      pick: { type: 'choice', instructions: 'Select the candidate the text describes.', options },
      holds: { type: 'boolean', instructions: 'The text describes a color.', options: { true: 'The proposition holds.', false: 'The proposition does not hold.', [decisionUnknownOption]: 'Unknown.' } },
      grade: { type: 'score', instructions: 'Rate how specific the text is.', options: { low: 'Vague.', medium: 'Somewhat specific.', high: 'Very specific.', [decisionUnknownOption]: 'Unknown.' }, levels: ['low', 'medium', 'high'] },
    },
  };
}

function context(signal = new AbortController().signal) {
  return { modelId: neutral.id, invocationId: `conformance_${globalThis.crypto.randomUUID()}`, signal };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Decision provider conformance: ${message}`);
}

export function applicationDecisionProviderConformance(test: TestApi, factory: () => Promise<DecisionConformanceSubject>): void {
  const withSubject = async (use: (subject: DecisionConformanceSubject) => Promise<void>) => {
    const subject = await factory();
    try { await use(subject); } finally { await subject.close?.(); }
  };
  test.describe('decision provider conformance', () => {
    test.it('declares a local predict provider with a content-addressed artifact', async () => withSubject(async ({ provider }) => {
      assert(provider.capabilities.includes(ML.predict), 'providers serve predict.');
      assert(/^sha256:[a-f0-9]{64}$/u.test(provider.artifact.digest), 'the artifact is content addressed.');
      assert(provider.servingIdentity.trim().length > 0, 'the serving identity is named.');
    }));

    test.it('answers every asked question with a complete distribution over exactly the offered options', async () => withSubject(async ({ provider }) => {
      const input = wire(3);
      const output = await provider.predict(input, context());
      assert(typeof output.model === 'string' && output.model.trim(), 'the output names its model.');
      const answers = neutral.interpret(input, output);
      for (const [name, answer] of Object.entries(answers)) {
        const offered = Object.keys(input.questions[name]?.options ?? {}).sort();
        assert(JSON.stringify(Object.keys(answer.rawDistribution).sort()) === JSON.stringify(offered), `${name} covers exactly its options.`);
        const sum = Object.values(answer.rawDistribution).reduce((total, value) => total + value, 0);
        assert(Math.abs(sum - 1) <= decisionSumTolerance, `${name} sums to one.`);
      }
    }));

    test.it('serves its largest declared candidate set and the smallest', async () => withSubject(async ({ provider, maximumCandidates }) => {
      for (const count of [1, maximumCandidates ?? 8]) {
        const input = wire(count);
        neutral.interpret(input, await provider.predict(input, context()));
      }
    }));

    test.it('stops when its signal is aborted', async () => withSubject(async ({ provider }) => {
      const controller = new AbortController();
      controller.abort(new Error('conformance cancellation'));
      let settled: 'resolved' | 'rejected' | undefined;
      await provider.predict(wire(2), context(controller.signal)).then(() => { settled = 'resolved'; }, () => { settled = 'rejected'; });
      assert(settled === 'rejected', 'an aborted call rejects rather than answering.');
    }));
  });
}
