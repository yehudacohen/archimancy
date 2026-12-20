import * as coreRoot from '../src/index.js';
import { describe, expect, it } from 'vitest';
import {
  applicationPublicInvocationOriginalKeyV2,
  decodeApplicationPublicCommandCarrierDataV2,
  decodeApplicationPublicInvocationDataV2,
  decodeApplicationPublicInvocationRequestV2,
} from '../src/application-public-invocation-data.js';
import { validateApplicationAdmissionContextV1WithoutReceipt } from '../src/application-admission.js';

const inputDigest = `sha256:${'1'.repeat(64)}`;
const request = { operationId: 'archimancy://http/public/operations/write', origin: 'https://public.example.test',
  inputDigest, idempotencyKey: 'original-request', deadlineUnixMs: 60_000 };
const receipt = { ...request, apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
  receiptId: '00000000-0000-0000-0000-000000000001', application: 'neutral', operationVersion: 'operation-1',
  catalogRevision: 'catalog-1', authorityRevision: 'authority-1', policyRevision: 'policy-1',
  issuedAtUnixMs: 1_000, expiresAtUnixMs: 59_000 };
const decode = (value: unknown) => decodeApplicationPublicInvocationDataV2(JSON.stringify(value));

describe('closed public invocation v2 DATA, not an admission issuer', () => {
  it('keeps experimental DATA decoders off the ordinary root while preserving v1', () => {
    expect('decodeApplicationPublicInvocationDataV2' in coreRoot).toBe(false);
    expect(coreRoot.applicationAdmissionContextVersion).toBe('archimancy.admission/v1');
    expect(coreRoot.createApplicationAdmissionContextV1).toBeTypeOf('function');
    // Preserve the preexisting type-only async delivery export as well.
    const delivery: typeof import('../src/index.js').deliverApplicationAdmissionObservationV1 = async () => ({ delivered: false });
    expect(delivery).toBeTypeOf('function');
  });
  it('copies/freeze snapshots and never inserts identity, roles or principal', () => {
    const value = decode(receipt);
    expect(value).toEqual(receipt);
    expect(value).not.toBe(receipt);
    expect(Object.isFrozen(value)).toBe(true);
    expect('principal' in value).toBe(false);
    expect('identity' in value).toBe(false);
  });
  it.each(['apiVersion', 'subject', 'purpose', 'receiptId', 'application', 'operationVersion', 'catalogRevision',
    'authorityRevision', 'policyRevision', 'operationId', 'origin', 'inputDigest', 'idempotencyKey',
    'deadlineUnixMs', 'issuedAtUnixMs', 'expiresAtUnixMs'])(
    'refuses a missing required field %s', field => {
      const candidate = Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== field));
      expect(() => decode(candidate)).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    });
  it.each([
    ['subject', 'anonymous'], ['purpose', 'result-read'], ['apiVersion', 'archimancy.admission/v1'],
    ['receiptId', 'chosen-token'], ['application', ' neutral'], ['operationId', 'http://example.test'],
    ['inputDigest', 'sha256:short'], ['idempotencyKey', 'x\n'], ['policyRevision', ''],
    ['origin', 'https://public.example.test/'], ['origin', 'https://user:password@public.example.test'],
    ['origin', 'https://public.example.test?x=1'], ['origin', 'null'],
    ['expiresAtUnixMs', 1_000], ['expiresAtUnixMs', 61_001], ['issuedAtUnixMs', -1],
    ['issuedAtUnixMs', 0.5], ['deadlineUnixMs', Number.MAX_SAFE_INTEGER + 1],
  ])('refuses malformed binding %s=%s', (field, value) => {
    expect(() => decode({ ...receipt, [field]: value })).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  });
  it.each(['principal', 'roles', 'trustedContext', 'authorizationReceipt', 'resultRead', '__proto__'])(
    'refuses an extra authority-looking field %s', field => {
      expect(() => decode({ ...receipt, [field]: {} })).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    });
  it('enforces maximum lifetime separately from the request deadline', () => {
    expect(() => decode({ ...receipt, deadlineUnixMs: 120_000, expiresAtUnixMs: 61_001 })).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    expect(decode({ ...receipt, deadlineUnixMs: 61_000, expiresAtUnixMs: 61_000 }).expiresAtUnixMs).toBe(61_000);
  });
  it('refuses oversized or object intake before object hooks can execute', () => {
    expect(() => decodeApplicationPublicInvocationDataV2(' '.repeat(8_193))).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    expect(() => decodeApplicationPublicInvocationDataV2(`"${'😀'.repeat(2_050)}"`)).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    const hostile = new Proxy({}, { get() { throw new Error('UNTRUSTED_GET'); } });
    // @ts-expect-error JSON-string-only intake intentionally rejects objects.
    expect(() => decodeApplicationPublicInvocationDataV2(hostile)).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  });
  it('does not change the v1 identity-required context to accept this DATA', () => {
    expect(() => validateApplicationAdmissionContextV1WithoutReceipt(decode(receipt))).toThrow();
  });
  it('binds original namespace only to application, stable operation and original key', () => {
    const coordinates = applicationPublicInvocationOriginalKeyV2(receipt.application, receipt.operationId, receipt.idempotencyKey);
    const revised = { ...receipt, policyRevision: 'next', operationVersion: 'next', receiptId: '00000000-0000-0000-0000-000000000002',
      issuedAtUnixMs: 2_000, expiresAtUnixMs: 59_000 };
    expect(applicationPublicInvocationOriginalKeyV2(revised.application, revised.operationId, revised.idempotencyKey)).toBe(coordinates);
    expect(applicationPublicInvocationOriginalKeyV2(receipt.application, receipt.operationId, 'different')).not.toBe(coordinates);
    expect(applicationPublicInvocationOriginalKeyV2('other', receipt.operationId, receipt.idempotencyKey)).not.toBe(coordinates);
  });
  it('strictly separates the request shape from an already-issued record', () => {
    expect(decodeApplicationPublicInvocationRequestV2(JSON.stringify(request))).toEqual(request);
    expect(() => decodeApplicationPublicInvocationRequestV2(JSON.stringify(receipt))).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  });
  it('copies the versioned native carrier without manufacturing command authority', () => {
    const value = decodeApplicationPublicCommandCarrierDataV2(JSON.stringify({ apiVersion: 'archimancy.public-command-carrier/v2',
      invocation: receipt, commandOperationId: 'archimancy://models/public/operations/write', commandInputDigest: inputDigest }));
    expect(value.invocation).toEqual(receipt);
    expect(Object.isFrozen(value.invocation)).toBe(true);
    expect(Object.isFrozen(value)).toBe(true);
    expect(() => decodeApplicationPublicCommandCarrierDataV2(JSON.stringify({ ...value, principal: {} }))).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    expect(() => decodeApplicationPublicCommandCarrierDataV2(JSON.stringify({ ...value, commandInputDigest: 'bad' }))).toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  });
});
