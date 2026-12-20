// typecast-file-boundary: test fixtures build a provider double and narrow observed results that the assertions then check.
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { type } from 'arktype';
import { createDecisionJournal, type ApplicationMLProvider, type DecisionWireInput, type DecisionWireOutput, ML } from '@archimancy/ml';
import { installApplicationMLRuntimeResolver } from '@archimancy/ml/runtime';
import { createPostgresDecisionInvocationStore } from '../src/decision-invocation-store.js';

const databaseUrl = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;
const artifact = ML.artifact({ digest: `sha256:${'b'.repeat(64)}`, format: 'fixture', mediaType: 'application/octet-stream', sizeBytes: 1, modelVersion: 'store-model-1' });
const Pick = ML.decision('store-pick.v1', {
  state: type({ text: 'string' }),
  questions: { pick: ML.question.choice({ instructions: 'Select the entry.', none: 'No entry matches.' }) },
});
const candidates = { pick: [{ id: 'entry-1', description: 'First.' }, { id: 'entry-2', description: 'Second.' }] };

live('PostgreSQL decision invocation store', () => {
  const applicationId = `decision-live-${crypto.randomUUID()}`;
  const deploymentId = 'retained-custody';
  const stores: Array<{ close(): Promise<void> }> = [];
  const disposers: (() => void)[] = [];
  let calls = 0;
  let behavior: () => Promise<DecisionWireOutput> = async () => ({ model: 'm', answers: { pick: { 'entry-1': 0.7, 'entry-2': 0.2, none: 0.1 } } });
  const provider: ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> = {
    kind: 'ml-test', provider: 'store-test', providerVersion: 'v1', servingIdentity: 'store-test@1', artifact, capabilities: [ML.predict],
    deterministic: false, locality: 'local', maximumBatchSize: 1, async predict() { calls += 1; return behavior(); },
  };
  const open = () => { const store = createPostgresDecisionInvocationStore({ databaseUrl: databaseUrl ?? '', applicationId, deploymentId }); stores.push(store); return store; };

  afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });
  afterAll(async () => { await Promise.all(stores.splice(0).map(store => store.close())); });

  test('replays a retained result through a replacement store without calling the model again', async () => {
    disposers.push(installApplicationMLRuntimeResolver(() => provider));
    calls = 0;
    const first = await Pick.decide({ state: { text: 'x' }, candidates, invocation: { id: 'decision-one', journal: createDecisionJournal(open()) } });
    const replayed = await Pick.decide({ state: { text: 'x' }, candidates: { pick: [...candidates.pick].reverse() }, invocation: { id: 'decision-one', journal: createDecisionJournal(open()) } });
    expect(replayed).toEqual(first);
    expect(calls).toBe(1);
  }, 20_000);

  test('retains a typed failure with its attempt receipt across stores', async () => {
    disposers.push(installApplicationMLRuntimeResolver(() => provider));
    calls = 0;
    behavior = async () => { throw new Error('model offline'); };
    const request = { state: { text: 'y' }, candidates, invocation: { id: 'decision-two', journal: createDecisionJournal(open()) } };
    await expect(Pick.decide(request)).rejects.toMatchObject({ failure: { code: 'ML_PROVIDER_FAILED' }, receipt: { provider: 'store-test' } });
    const replacement = open();
    await expect(Pick.decide({ ...request, invocation: { id: 'decision-two', journal: createDecisionJournal(replacement) } })).rejects.toMatchObject({ failure: { code: 'ML_PROVIDER_FAILED' } });
    await expect(replacement.read('decision-two')).resolves.toMatchObject({ status: 'failed', receipt: { servingIdentity: 'store-test@1' } });
    expect(calls).toBe(1);
  }, 20_000);
});
