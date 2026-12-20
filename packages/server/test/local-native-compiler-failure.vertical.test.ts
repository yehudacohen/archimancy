import { expect, it } from 'vitest';
import type { Result } from '@archimancy/core';
import { inheritLocalRuntimeCompilerDiscoveryFailure, localRuntimeCompilerDiscoveryFailure } from '@archimancy/compiler';
import { applicationFailureObservation } from '@archimancy/deployment-alchemy';
import { applicationReaggregateFailure } from '@archimancy/deployment-alchemy/operation-failure';
import { recordCompilerDiscoveryResultFailure } from '../../compiler/src/pipeline/compiler-discovery-failure.js';
import { applicationDiscoveryWorkerReply, readApplicationDiscoveryWorkerReply } from '../../compiler/src/pipeline/application-discovery-reply.js';
import { localNativeCompilerDiscoveryRefusal } from '../src/local-native-compiler-issuer.js';

function result(): Extract<Result<never>, { ok: false }> {
  return { ok: false, error: { code: 'BUNDLE_INVALID', message: 'NEUTRAL_PRIVATE_DIAGNOSTIC', severity: 'error', context: {} } };
}

it('uses the actual paired Worker codec and owning server refusal with the unchanged message', () => {
  const cause = new SyntaxError('NEUTRAL_PRIVATE_PARSE');
  Object.defineProperties(cause, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { value: 'ts:node-typescript:complete' },
  });
  const issued = recordCompilerDiscoveryResultFailure(result(), 'entrypoint-evaluation', cause);
  const id = 'a'.repeat(64);
  const decoded = readApplicationDiscoveryWorkerReply<never>(
    structuredClone(applicationDiscoveryWorkerReply(issued, id)), id);
  if (!decoded || decoded.ok) throw new Error('NEUTRAL_MISSING_FAILED_RESULT');
  const escaped = localNativeCompilerDiscoveryRefusal(decoded);
  expect(escaped.message).toBe('LOCAL_NATIVE_COMPILER_DISCOVERY_INVALID: NEUTRAL_PRIVATE_DIAGNOSTIC');
  expect(localRuntimeCompilerDiscoveryFailure(escaped)).toEqual({
    stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED',
    observedCodeSource: 'own-code', routeTransform: 'ts:node-typescript:complete',
  });
  expect(applicationFailureObservation(escaped)).toBeUndefined();
});

it('retains the original compiler observation on actual owner composition algebra without inspecting raw errors', () => {
  const operation = localNativeCompilerDiscoveryRefusal(recordCompilerDiscoveryResultFailure(result(), 'profile-plan'));
  const retirement = new Error('NEUTRAL_RETIREMENT');
  const combined = inheritLocalRuntimeCompilerDiscoveryFailure(
    applicationReaggregateFailure([operation], [retirement], 'NEUTRAL_CLOSE'), [operation]);
  expect(combined).toBeInstanceOf(AggregateError);
  expect(localRuntimeCompilerDiscoveryFailure(combined)).toEqual({ stage: 'profile-plan' });
  expect(localRuntimeCompilerDiscoveryFailure({ ...Object(combined) })).toBeUndefined();
});

it('preserves single-cause identity and refuses forged Result observation fields', () => {
  const plain = result();
  Object.assign(plain, { discoveryFailure: { stage: 'entrypoint-evaluation' } });
  const cause = localNativeCompilerDiscoveryRefusal(plain);
  expect(localRuntimeCompilerDiscoveryFailure(cause)).toBeUndefined();
  expect(inheritLocalRuntimeCompilerDiscoveryFailure(
    applicationReaggregateFailure([cause], [], 'NEUTRAL_CLOSE'), [cause])).toBe(cause);
});

it('retirement failures cannot replace a known operation observation', () => {
  const operation = localNativeCompilerDiscoveryRefusal(recordCompilerDiscoveryResultFailure(result(), 'entrypoint-setup'));
  const retirement = localNativeCompilerDiscoveryRefusal(recordCompilerDiscoveryResultFailure(result(), 'profile-plan'));
  expect(localRuntimeCompilerDiscoveryFailure(inheritLocalRuntimeCompilerDiscoveryFailure(
    applicationReaggregateFailure([operation], [retirement], 'NEUTRAL_CLOSE'), [operation])))
    .toEqual({ stage: 'entrypoint-setup' });
  expect(localRuntimeCompilerDiscoveryFailure(inheritLocalRuntimeCompilerDiscoveryFailure(
    applicationReaggregateFailure([], [retirement, new Error('NEUTRAL')], 'NEUTRAL_CLOSE'), [])))
    .toBeUndefined();
});

it('keeps arbitrary nested aggregates unavailable instead of traversing private properties', () => {
  const source = localNativeCompilerDiscoveryRefusal(recordCompilerDiscoveryResultFailure(result(), 'entrypoint-setup'));
  const nested = applicationReaggregateFailure([source], [new Error('NEUTRAL_RETIREMENT')], 'NEUTRAL_NESTED');
  const combined = inheritLocalRuntimeCompilerDiscoveryFailure(
    applicationReaggregateFailure([nested], [new Error('NEUTRAL_OUTER')], 'NEUTRAL_CLOSE'), [nested]);
  expect(localRuntimeCompilerDiscoveryFailure(combined)).toBeUndefined();
});
