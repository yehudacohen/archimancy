// typecast-file-boundary: test fixtures build provider doubles and decoded records that the assertions then check.
import {
  ApplicationMLPredictionError, assertDecisionInvocationRecord, createDecisionJournal, createMemoryDecisionInvocationStore,
  DecisionInvocationConflictError, DecisionInvocationPendingError, type DecisionInvocationRecord, type DecisionInvocationStore,
  type DecisionWireInput, type DecisionWireOutput, ML, type ApplicationMLProvider, sameDecisionInvocationRecord,
} from '@archimancy/ml';
import { installApplicationMLRuntimeResolver } from '@archimancy/ml/runtime';
import { type } from 'arktype';
import { afterEach, describe, expect, it } from 'vitest';

const artifact = ML.artifact({ digest: `sha256:${'e'.repeat(64)}`, format: 'fixture', mediaType: 'application/octet-stream', sizeBytes: 1, modelVersion: 'journal-model-1' });

const Pick = ML.decision('neutral-pick.v1', {
  state: type({ text: 'string' }),
  questions: { pick: ML.question.choice({ instructions: 'Select the entry the text describes.', none: 'No entry matches.' }) },
});
const one = { id: 'entry-1', description: 'First.' }, two = { id: 'entry-2', description: 'Second.' };

type Behavior = (input: DecisionWireInput, signal: AbortSignal) => Promise<DecisionWireOutput>;
const answering: Behavior = async () => ({ model: 'neutral', answers: { pick: { 'entry-1': 0.7, 'entry-2': 0.2, none: 0.1 } } });

const disposers: (() => void)[] = [];
afterEach(() => { for (const dispose of disposers.splice(0).reverse()) dispose(); });

function bind(behavior: Behavior): { calls: number } {
  const counter = { calls: 0 };
  const provider: ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> = {
    kind: 'ml-test', provider: 'journal-test', providerVersion: 'v1', servingIdentity: 'journal-test@1', artifact,
    capabilities: [ML.predict], deterministic: false, locality: 'local', maximumBatchSize: 1,
    async predict(input, context) { counter.calls += 1; return behavior(input, context.signal); },
  };
  disposers.push(installApplicationMLRuntimeResolver(() => provider));
  return counter;
}

describe('decision journal', () => {
  it('retains a result and replays it for a retry, even with candidates reordered, without calling the model again', async () => {
    const counter = bind(answering);
    const journal = createDecisionJournal(createMemoryDecisionInvocationStore());
    const first = await Pick.decide({ state: { text: 'x' }, candidates: { pick: [one, two] }, invocation: { id: 'call-1', journal } });
    const retry = await Pick.decide({ state: { text: 'x' }, candidates: { pick: [two, one] }, invocation: { id: 'call-1', journal } });
    expect(counter.calls).toBe(1);
    expect(retry).toEqual(first);
    expect(first.invocation).toMatchObject({ logicalInvocationId: 'call-1', attemptId: expect.stringMatching(/^decision_/u) });
    expect(first.answers.pick.selected).toBe('entry-1');
  });

  it('refuses the same logical id with a changed state, candidate set or examples', async () => {
    const counter = bind(answering);
    const journal = createDecisionJournal(createMemoryDecisionInvocationStore());
    await Pick.decide({ state: { text: 'x' }, candidates: { pick: [one, two] }, invocation: { id: 'call-1', journal } });
    const examples = Pick.examples('ex.v1', [{ state: { text: 'y' }, candidates: { pick: [one] }, labels: { pick: 'entry-1' } }]);
    for (const request of [{ state: { text: 'changed' }, candidates: { pick: [one, two] } }, { state: { text: 'x' }, candidates: { pick: [one] } },
      { state: { text: 'x' }, candidates: { pick: [one, two] }, examples }]) {
      await expect(Pick.decide({ ...request, invocation: { id: 'call-1', journal } })).rejects.toThrow(DecisionInvocationConflictError);
    }
    expect(counter.calls).toBe(1);
  });

  it('retains provider failures, invalid output and timeouts with the attempt receipt, and rethrows them on retry', async () => {
    const cases: readonly [Behavior, string, number | undefined][] = [
      [async () => { throw new Error('server down'); }, 'ML_PROVIDER_FAILED', undefined],
      [async () => ({ model: 'neutral', answers: { pick: { 'entry-1': 0.9 } } }), 'ML_OUTPUT_INVALID', undefined],
      [(_input, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })), 'ML_TIMEOUT', 20],
    ];
    for (const [behavior, code, timeoutMs] of cases) {
      const counter = bind(behavior);
      const store = createMemoryDecisionInvocationStore();
      const journal = createDecisionJournal(store);
      const request = { state: { text: 'x' }, candidates: { pick: [one] }, invocation: { id: `call-${code}`, journal }, ...(timeoutMs ? { timeoutMs } : {}) };
      const first = await Pick.decide(request).catch((error: unknown) => error);
      expect(first).toBeInstanceOf(ApplicationMLPredictionError);
      expect(first).toMatchObject({ failure: { code }, receipt: { provider: 'journal-test', artifactDigest: artifact.digest } });
      const retry = await Pick.decide(request).catch((error: unknown) => error);
      expect(retry).toMatchObject({ failure: { code }, receipt: { invocationId: (first as ApplicationMLPredictionError).receipt?.invocationId } });
      expect(counter.calls).toBe(1);
      const record = await store.read(`call-${code}`);
      expect(record).toMatchObject({ status: 'failed', failure: { code }, receipt: { servingIdentity: 'journal-test@1' } });
      for (const dispose of disposers.splice(0)) dispose();
    }
  });

  it('does not re-run a reservation without an outcome, and does not record a lost acknowledgement as a model failure', async () => {
    const counter = bind(answering);
    const memory = createMemoryDecisionInvocationStore();
    let failTerminalWrite = true;
    const store: DecisionInvocationStore = {
      read: id => memory.read(id),
      async compareAndSet(id, expected, next) {
        if (next.status !== 'reserved' && failTerminalWrite) { failTerminalWrite = false; throw new Error('connection lost'); }
        return memory.compareAndSet(id, expected, next);
      },
    };
    const journal = createDecisionJournal(store);
    const request = { state: { text: 'x' }, candidates: { pick: [one] }, invocation: { id: 'call-1', journal } };
    await expect(Pick.decide(request)).rejects.toThrow(/connection lost/u);
    const pending = await Pick.decide(request).catch((error: unknown) => error);
    expect(pending).toBeInstanceOf(DecisionInvocationPendingError);
    expect((pending as DecisionInvocationPendingError).record.status).toBe('reserved');
    expect(counter.calls).toBe(1);
  });

  it('validates decoded records, binds them to their key and compares them independent of key order', async () => {
    bind(answering);
    const store = createMemoryDecisionInvocationStore();
    await Pick.decide({ state: { text: 'x' }, candidates: { pick: [one, two] }, invocation: { id: 'call-1', journal: createDecisionJournal(store) } });
    const record = await store.read('call-1') as DecisionInvocationRecord;
    const decoded = reversedKeys(JSON.parse(JSON.stringify(record)));
    assertDecisionInvocationRecord('call-1', decoded);
    expect(sameDecisionInvocationRecord(record, decoded)).toBe(true);
    expect(() => assertDecisionInvocationRecord('another', decoded)).toThrow(/custody key/u);
    expect(() => assertDecisionInvocationRecord('call-1', { ...decoded, apiVersion: undefined })).toThrow(/apiVersion/u);
    // Only failure codes a provider or the runtime raises are retained evidence.
    const failed = { ...decoded, status: 'failed', failure: { code: 'ML_ARTIFACT_INTEGRITY_FAILED', message: 'x', retryable: false } };
    delete (failed as { result?: unknown }).result;
    expect(() => assertDecisionInvocationRecord('call-1', failed)).toThrow(/typed failure evidence/u);
    const tampered = structuredClone(decoded) as unknown as { result: { answers: { pick: { distribution: Record<string, number> } } } };
    tampered.result.answers.pick.distribution.none = 0.5;
    expect(() => assertDecisionInvocationRecord('call-1', tampered)).toThrow(/sum to one/u);
    const replay = createDecisionJournal({ async read() { return decoded; }, async compareAndSet() { throw new Error('a replay must not write'); } });
    await expect(Pick.decide({ state: { text: 'x' }, candidates: { pick: [one, two] }, invocation: { id: 'call-1', journal: replay } })).resolves.toMatchObject({ answers: { pick: { selected: 'entry-1' } } });
  });
});

function reversedKeys(value: unknown): DecisionInvocationRecord {
  const reverse = (item: unknown): unknown => Array.isArray(item) ? item.map(reverse)
    : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).reverse().map(key => [key, reverse(Reflect.get(item, key))])) : item;
  return reverse(value) as DecisionInvocationRecord;
}
