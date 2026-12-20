import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { decodePublicInvocationPolicyContract } from '../src/public-invocation-policy-contract.js';
import { decodePublicInvocationPolicyRecord } from '../src/public-invocation-policy-record.js';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';

function policy(changes: Record<string, unknown> = {}): Record<string, unknown> & { readonly policyDigest: string } {
  const proposed = { ...publicPolicyContractFixture(), apiVersion: 'archimancy.public-invocation-policy/v2', application: 'neutral',
    catalogRevision: 'catalog-1', catalogDigest: `sha256:${'1'.repeat(64)}`,
    operationId: 'archimancy://http/public/operations/write', operationVersion: 'operation-1', policyRevision: 'policy-1',
    origin: 'https://public.example.test', allowLoopbackHttp: false, enabled: true, maximumLifetimeMs: 50_000, ...changes };
  // Hash the exact JSON document the decoder receives: missing fields must
  // reach that decoder, not accidentally fail in the fixture's hash helper.
  const content: Record<string, unknown> = JSON.parse(JSON.stringify(proposed));
  const policyDigest = `sha256:${createHash('sha256').update(canonicalJsonV1String(content)).digest('hex')}`;
  return { ...content, policyDigest };
}
const invalidValues = [undefined, null, 0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1', true];

describe('private public policy whole declaration contract, pure DATA only', () => {
  it('retains all exact declared semantics and limits in deeply frozen decoded policy', () => {
    const valid = policy(), decoded = decodePublicInvocationPolicyRecord(JSON.stringify(valid));
    expect(decoded).toEqual(valid);
    for (const value of [decoded, decoded.budgets, decoded.budgets.operation, decoded.budgets.application, decoded.replay])
      expect(Object.isFrozen(value)).toBe(true);
    expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(valid), `sha256:${'2'.repeat(64)}`)).toThrow();
  });
  it.each(['transport', 'credentialHandling', 'budgets', 'replay', 'resultVisibility', 'effects'])(
    'refuses missing %s even with a newly recomputed hash', key => {
      expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy({ [key]: undefined })))).toThrow();
    },
  );
  it.each([['transport', 'ordinary-post'], ['credentialHandling', 'ignore-credentials'],
    ['resultVisibility', 'private-result'], ['effects', 'arbitrary-provider']])(
    'refuses incompatible %s with an otherwise valid digest', (key, value) => {
      expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy({ [key]: value })))).toThrow();
    },
  );
  for (const dimension of ['operation', 'application']) {
    // typecast-purpose: fixed independent budget dimension vectors
    for (const [field, cap] of [['maximumRequests', 1_000_000], ['windowMs', 86_400_000], ['maximumConcurrent', 1_024]] as const) {
      it(`bounds ${dimension}.${field} without defaults or extra fields`, () => {
        const contract = publicPolicyContractFixture();
        for (const value of [...invalidValues, cap + 1]) {
          const budgets = { ...contract.budgets, [dimension]: { ...(dimension === 'operation' ? contract.budgets.operation : contract.budgets.application), [field]: value } };
          expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy({ budgets })))).toThrow();
        }
        const budgets = { ...contract.budgets, [dimension]: { ...(dimension === 'operation' ? contract.budgets.operation : contract.budgets.application), [field]: cap } };
        expect(decodePublicInvocationPolicyRecord(JSON.stringify(policy({ budgets }))).budgets).toEqual(budgets);
        expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy({ budgets: {
          ...budgets, [dimension]: { ...(dimension === 'operation' ? contract.budgets.operation : contract.budgets.application), unknown: true },
        } })))).toThrow();
      });
    }
  }
  // typecast-purpose: fixed independent replay dimension vectors
  for (const [field, cap] of [['maximumOriginals', 100_000], ['retentionMs', 604_800_000], ['maximumResultBytes', 1_048_576]] as const) {
    it(`bounds replay.${field} and binds changed values to the policy digest`, () => {
      const contract = publicPolicyContractFixture();
      for (const value of [...invalidValues, cap + 1])
        expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy({ replay: { ...contract.replay, [field]: value } })))).toThrow();
      const changed = policy({ replay: { ...contract.replay, [field]: cap } });
      expect(decodePublicInvocationPolicyRecord(JSON.stringify(changed)).replay).toEqual(changed.replay);
      expect(changed.policyDigest).not.toBe(policy().policyDigest);
      expect(() => decodePublicInvocationPolicyRecord(JSON.stringify({ ...changed, policyDigest: policy().policyDigest }))).toThrow();
    });
  }
  it('refuses unbounded nested shape, insufficient retention and malformed lifetime', () => {
    const contract = publicPolicyContractFixture();
    for (const changes of [{ budgets: { ...contract.budgets, other: contract.budgets.operation } },
      { replay: { ...contract.replay, unknown: true } }, { replay: { ...contract.replay, retentionMs: 49_999 } }])
      expect(() => decodePublicInvocationPolicyRecord(JSON.stringify(policy(changes)))).toThrow();
    for (const value of [0, 60_001, NaN, Infinity])
      expect(() => decodePublicInvocationPolicyContract(JSON.stringify(contract), value)).toThrow();
    expect(() => decodePublicInvocationPolicyContract(' '.repeat(8_193), 50_000)).toThrow();
    let touched = false;
    expect(() => Reflect.apply(decodePublicInvocationPolicyContract, undefined, [{ toString() { touched = true; return '{}'; } }, 50_000])).toThrow();
    expect(touched).toBe(false);
  });
  it('binds all six operation/application dimensions, not only replay data', () => {
    const contract = publicPolicyContractFixture(), original = policy();
    for (const dimension of ['operation', 'application']) {
      for (const field of ['maximumRequests', 'windowMs', 'maximumConcurrent']) {
        const changed = policy({ budgets: { ...contract.budgets,
          [dimension]: { ...(dimension === 'operation' ? contract.budgets.operation : contract.budgets.application), [field]: 1 } } });
        expect(changed.policyDigest).not.toBe(original.policyDigest);
        expect(() => decodePublicInvocationPolicyRecord(JSON.stringify({ ...changed, policyDigest: original.policyDigest }))).toThrow();
      }
    }
  });
});
