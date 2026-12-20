import { describe, expect, it } from 'vitest';
import { applicationCommandPrincipal, applicationRequestContextValues } from '../src/command-principal.js';
import { assertNoPublicCommandContextV2, publicCommandContextValuesV2 } from '../src/public-command-context.js';
import { executeFunctionNativePostgresModelEdit, executeFunctionNativePostgresTransaction,
  executePostgresModelCommand, recordPostgresModelCommandTerminalFailure } from '../src/model-command-postgres-runtime.js';

const inputDigest = `sha256:${'1'.repeat(64)}`;
const invocation = { apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
  receiptId: '00000000-0000-0000-0000-000000000001', application: 'neutral', operationId: 'archimancy://http/public/operations/write',
  operationVersion: 'operation-1', catalogRevision: 'catalog-1', authorityRevision: 'authority-1', policyRevision: 'policy-1',
  origin: 'https://public.example.test', inputDigest, idempotencyKey: 'original',
  deadlineUnixMs: 60_000, issuedAtUnixMs: 1_000, expiresAtUnixMs: 59_000 };
const encoded = JSON.stringify({ apiVersion: 'archimancy.public-command-carrier/v2', invocation,
  commandOperationId: 'archimancy://models/public/operations/write', commandInputDigest: inputDigest });

describe('versioned public-command carrier remains DATA until native execution is supported', () => {
  it('copies and freezes closed carrier values without manufacturing a principal', () => {
    const values = publicCommandContextValuesV2(encoded);
    expect(Object.isFrozen(values)).toBe(true);
    expect(Object.keys(values)).toEqual(['archimancy.com/public-command-v2']);
    expect(JSON.parse(String(values['archimancy.com/public-command-v2']))).toEqual(JSON.parse(encoded));
  });
  it('does not let the v1 principal restore path ignore a valid public carrier', () => {
    expect(() => applicationCommandPrincipal({ values: publicCommandContextValuesV2(encoded) }))
      .toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('does not let ordinary identity context creation overwrite that namespace', () => {
    // A deliberately incomplete principal must never be inspected: the
    // incompatible context is refused before existing identity serialization.
    // @ts-expect-error Inert malformed identity proves refusal ordering only.
    expect(() => applicationRequestContextValues({}, 'authority-1', publicCommandContextValuesV2(encoded)))
      .toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('refuses the carrier at the ordinary native entry before any model/SQL/effect access', async () => {
    // @ts-expect-error Intentionally partial framework input; only versioned context may be read before refusal.
    await expect(executePostgresModelCommand({ message: { context: { values: publicCommandContextValuesV2(encoded) } } }))
      .rejects.toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('also refuses unsupported public authority before writing a terminal-failure record', async () => {
    // @ts-expect-error Intentionally partial inert input; no connection or command record can be used.
    await expect(recordPostgresModelCommandTerminalFailure({ message: { context: { values: publicCommandContextValuesV2(encoded) } } }, {}))
      .rejects.toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('refuses the carrier before a function-native transaction can open a connection', async () => {
    // @ts-expect-error Intentionally partial inert input proves refusal before connection/model access.
    await expect(executeFunctionNativePostgresTransaction({ delivery: { context: { values: publicCommandContextValuesV2(encoded) } } }, () => {}))
      .rejects.toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('refuses the carrier before a function-native model edit can enter its old kernel', async () => {
    // @ts-expect-error Intentionally partial inert input; no model edit or transaction can begin.
    await expect(executeFunctionNativePostgresModelEdit({ delivery: { context: { values: publicCommandContextValuesV2(encoded) } } }, {}))
      .rejects.toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('leaves empty and ordinary principal-free contexts alone', () => {
    expect(assertNoPublicCommandContextV2(undefined)).toBeUndefined();
    expect(assertNoPublicCommandContextV2({ neutral: 'value' })).toBeUndefined();
    expect(applicationCommandPrincipal({ values: {} })).toBeUndefined();
  });
  it('refuses unsupported carrier presence even if its value was replaced or inherited', () => {
    expect(() => assertNoPublicCommandContextV2({ 'archimancy.com/public-command-v2': null })).toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
    expect(() => assertNoPublicCommandContextV2(Object.create({ 'archimancy.com/public-command-v2': 'not-a-grant' })))
      .toThrow('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  });
  it('refuses foreign or extra carrier fields rather than treating them as identity', () => {
    expect(() => publicCommandContextValuesV2(JSON.stringify({ ...JSON.parse(encoded), principal: {} })))
      .toThrow('PUBLIC_INVOCATION_DATA_INVALID');
    expect(() => publicCommandContextValuesV2(JSON.stringify({ ...JSON.parse(encoded), apiVersion: 'archimancy.admission/v1' })))
      .toThrow('PUBLIC_INVOCATION_DATA_INVALID');
  });
});
