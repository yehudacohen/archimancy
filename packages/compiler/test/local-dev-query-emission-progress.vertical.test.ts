// Fixed DATA and awaited callback controls only. No SDK, child, application or provider.
import { expect, it } from 'vitest';
import { markLocalDevQueryEmission as mark, withLocalDevQueryEmissionProgress as during } from '../src/pipeline/local-dev-query-emission-progress.js';
import { localDevQueryRequestStep, readLocalDevQueryRequestStep } from '../src/pipeline/local-dev-query-request-step.js';
import { localDevQueryRequestSteps } from '../src/pipeline/local-dev-query-request-step-data.js';
import { localDevQueryRequestCause, localDevQueryRequestFailure } from '../src/pipeline/local-dev-query-protocol.js';
import { localRuntimeQueryCompilerRequestFailure as read, retainLocalRuntimeQueryCompilerRequestTimeout as retain } from '../src/pipeline/local-query-compiler-request-failure.js';
const expected = { nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64), revision: 1, sourceDigest: 'sha256:' + 'c'.repeat(64) };
const emission = ['emission-planning', 'emission-preparation', 'emission-preparation-identity', 'emission-preparation-callbacks', 'emission-preparation-queries', 'emission-preparation-entry', 'emission-preparation-resources', 'emission-bundling', 'emission-build-entered', 'emission-context-retiring', 'emission-context-creating', 'emission-context-recreated-rebuild', 'emission-context-retained-rebuild', 'emission-artifacts'] as const;

it('round-trips every fixed emission mark through the actual IPC codec and nominal timeout reader', () => {
  for (const step of [...emission, 'composition', 'source-before-publication', 'writer-quiescence', 'stage-preparation'] as const) {
    const packet = localDevQueryRequestStep(expected, step);
    expect(readLocalDevQueryRequestStep(packet, expected)).toBe(step);
    expect(readLocalDevQueryRequestStep({ ...packet, nonce: 'd'.repeat(64) }, expected)).toBeUndefined();
    expect(readLocalDevQueryRequestStep({ ...packet, step: '/private/source' }, expected)).toBeUndefined();
    const cause = retain(localDevQueryRequestFailure('timeout'), { frontier: 'reply', timeoutSite: 'wait', configuredRequestTimeoutMs: 60000,
      effectiveRequestTimeoutMs: 60000, elapsedMs: 60001, exchange: { childStep: step, staged: false, advanceJoined: false, terminal: false } });
    expect(read(localDevQueryRequestCause(cause))?.exchange?.childStep).toBe(step);
  }
  expect(new Set(localDevQueryRequestSteps).size).toBe(localDevQueryRequestSteps.length);
});

it('orders and joins the bounded writes across concurrent artifacts without claiming every artifact completed', async () => {
  const sent: string[] = []; let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }); let finished = false;
  const result = during(async step => { sent.push(step); if (step === 'emission-preparation') await held; }, async () => {
    await mark('emission-planning');
    await Promise.all([...emission.slice(1).map(step => mark(step)), mark('emission-preparation')]);
    return 7;
  }).then(value => { finished = true; return value; });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(sent).toEqual(['emission-planning', 'emission-preparation']); expect(finished).toBe(false);
  release(); await expect(result).resolves.toBe(7); expect(sent).toEqual(emission);
});

it('preserves the exact original thrown identity when the diagnostic writes succeed', async () => {
  const original = new Error('NEUTRAL_EMITTER_FAILURE');
  await expect(during(async () => {}, async () => { await mark('emission-planning'); throw original; })).rejects.toBe(original);
});

it('joins an accepted pending write and retains both original emission and transport errors', async () => {
  const original = new Error('NEUTRAL_EMITTER_FAILURE'), transport = new Error('NEUTRAL_TRANSPORT_FAILURE');
  let fail: (cause: Error) => void = () => {};
  const held = new Promise<void>((_, reject) => { fail = reject; }); let settled = false;
  const result = during(async () => held, async () => { void mark('emission-planning').catch(() => {}); throw original; })
    .then(() => undefined, cause => { settled = true; return cause; });
  await new Promise(resolve => setTimeout(resolve, 0)); expect(settled).toBe(false);
  fail(transport); const cause = await result;
  expect(cause).toBeInstanceOf(AggregateError); expect(cause.errors).toEqual([original, transport]); expect(cause.cause).toBe(original);
});

it('denies a saved callback after scope completion and leaves baseline emission unselected', async () => {
  const sent: string[] = []; let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }); let later: Promise<void> | undefined;
  await during(async step => { sent.push(step); }, async () => { later = held.then(() => mark('emission-bundling')); });
  release(); await expect(later).rejects.toThrow('PROGRESS_CLOSED');
  await mark('emission-artifacts'); expect(sent).toEqual([]);
});
