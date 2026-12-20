import { applicationConfigurationBindingVersion, type ApplicationConfigSourceBinding } from './application-configuration-binding.js';
import { applicationPublicInvocationOriginalKeyV2 } from './application-public-invocation-data.js';
import { canonicalJsonV1String } from './canonical-json.js';

/** Explicit authoring intent DATA, carried by typed HTTP graph lowering.
 * A declaration is not a selected profile,
 * resolved configuration, compiled policy, principal, receipt or permission. */
export interface ApplicationPublicInvocationOriginSourceV2 extends Omit<
  ApplicationConfigSourceBinding<string>, 'default' | 'kubernetes' | 'required' | 'valueType' | 'urlProtocols'
> {
  readonly required: true;
  readonly valueType: 'url';
  readonly urlProtocols: readonly ('https:' | 'http:')[];
}
export interface ApplicationPublicInvocationBudgetV2 {
  readonly maximumRequests: number;
  readonly windowMs: number;
  readonly maximumConcurrent: number;
}
export interface ApplicationPublicInvocationDeclarationV2 {
  readonly apiVersion: 'archimancy.public-invocation-declaration/v2';
  readonly operationId: string;
  readonly enabled: boolean;
  /** Exact existing application permission declarations explicitly selected
   * for native children of this root. Missing means NO child purpose. IDs are
   * intent only; compiler/canonical store must prove definitions and closure. */
  readonly nativePermissionIds?: readonly string[];
  readonly transport: 'same-origin-browser-json-post';
  readonly credentialHandling: 'validate-recognized-then-public-purpose';
  readonly origin: ApplicationPublicInvocationOriginSourceV2;
  readonly allowLoopbackHttp: boolean;
  readonly maximumLifetimeMs: number;
  readonly budgets: {
    readonly operation: ApplicationPublicInvocationBudgetV2;
    readonly application: ApplicationPublicInvocationBudgetV2;
  };
  readonly replay: {
    readonly maximumOriginals: number;
    readonly retentionMs: number;
    readonly maximumResultBytes: number;
  };
  readonly resultVisibility: 'public-projection';
  readonly effects: 'same-authority-transaction';
}

/** Private declaration envelope, not an allocation promise or runtime quota.
 * The actual selected owner must enforce every configured lower bound. */
export const applicationPublicInvocationDeclarationLimitsV2 = Object.freeze({
  maximumBytes: 8_192,
  maximumLifetimeMs: 60_000,
  maximumRequests: 1_000_000,
  maximumWindowMs: 86_400_000,
  maximumConcurrent: 1_024,
  maximumOriginals: 100_000,
  maximumRetentionMs: 604_800_000,
  maximumResultBytes: 1_048_576,
});
const invalid = (): never => { throw new Error('PUBLIC_INVOCATION_DATA_INVALID'); };
function record(value: unknown, fields: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) return invalid();
  const keys = Object.keys(value);
  if (fields.some(key => !Object.hasOwn(value, key))
    || keys.some(key => !fields.includes(key) && !optional.includes(key))) return invalid();
  return Object.fromEntries(Object.entries(value));
}
function permissionIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) return invalid();
  const result: string[] = [];
  for (const id of value) {
    if (typeof id !== 'string' || !id.startsWith('permission:') || id.length <= 'permission:'.length || id.length > 256
      || id.trim() !== id || /[\p{Cc}\p{Cs}]/u.test(id) || result.includes(id)) return invalid();
    result.push(id);
  }
  return Object.freeze(result.sort());
}
function positive(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) return invalid();
  return value;
}
function budget(value: unknown): ApplicationPublicInvocationBudgetV2 {
  const row = record(value, ['maximumRequests', 'windowMs', 'maximumConcurrent']);
  return Object.freeze({
    maximumRequests: positive(row.maximumRequests, applicationPublicInvocationDeclarationLimitsV2.maximumRequests),
    windowMs: positive(row.windowMs, applicationPublicInvocationDeclarationLimitsV2.maximumWindowMs),
    maximumConcurrent: positive(row.maximumConcurrent, applicationPublicInvocationDeclarationLimitsV2.maximumConcurrent),
  });
}
function originSource(value: unknown, allowLoopbackHttp: boolean): ApplicationPublicInvocationOriginSourceV2 {
  const row = record(value, ['apiVersion', 'kind', 'source', 'reference', 'valueType', 'required', 'urlProtocols']);
  if (row.apiVersion !== applicationConfigurationBindingVersion || row.kind !== 'config' || row.source !== 'environment'
    || row.valueType !== 'url' || row.required !== true || typeof row.reference !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(row.reference) || !Array.isArray(row.urlProtocols)
    || row.urlProtocols.length < 1 || row.urlProtocols.length > 2
    || new Set(row.urlProtocols).size !== row.urlProtocols.length
    || !row.urlProtocols.includes('https:')
    || row.urlProtocols.some(protocol => protocol !== 'https:' && protocol !== 'http:')
    || (!allowLoopbackHttp && row.urlProtocols.includes('http:'))) return invalid();
  const protocols: ('https:' | 'http:')[] = ['https:'];
  if (row.urlProtocols.includes('http:')) protocols.push('http:');
  return Object.freeze({ apiVersion: applicationConfigurationBindingVersion, kind: 'config', source: 'environment',
    reference: row.reference, valueType: 'url', required: true, urlProtocols: Object.freeze(protocols) });
}

/** Decode bounded closed intent only. In particular, never read an environment
 * value, select a profile, manufacture a principal, publish a policy or change
 * a native guard here. The compiler producer must prove the genuine selected
 * profile/configuration before projecting its origin, catalog and content. */
export function decodeApplicationPublicInvocationDeclarationV2(encoded: string): ApplicationPublicInvocationDeclarationV2 {
  if (typeof encoded !== 'string' || encoded.length > applicationPublicInvocationDeclarationLimitsV2.maximumBytes
    || new TextEncoder().encode(encoded).byteLength > applicationPublicInvocationDeclarationLimitsV2.maximumBytes) return invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(encoded); } catch { return invalid(); }
  const row = record(parsed, ['apiVersion', 'operationId', 'enabled', 'transport', 'credentialHandling', 'origin',
    'allowLoopbackHttp', 'maximumLifetimeMs', 'budgets', 'replay', 'resultVisibility', 'effects'], ['nativePermissionIds']);
  if (row.apiVersion !== 'archimancy.public-invocation-declaration/v2' || typeof row.operationId !== 'string'
    || typeof row.enabled !== 'boolean' || typeof row.allowLoopbackHttp !== 'boolean'
    || row.transport !== 'same-origin-browser-json-post'
    || row.credentialHandling !== 'validate-recognized-then-public-purpose'
    || row.resultVisibility !== 'public-projection' || row.effects !== 'same-authority-transaction') return invalid();
  // The existing DATA validator checks the operation coordinate, not authority.
  applicationPublicInvocationOriginalKeyV2('declaration-validation', row.operationId, 'validation');
  const maximumLifetimeMs = positive(row.maximumLifetimeMs, applicationPublicInvocationDeclarationLimitsV2.maximumLifetimeMs);
  const budgets = record(row.budgets, ['operation', 'application']);
  const replay = record(row.replay, ['maximumOriginals', 'retentionMs', 'maximumResultBytes']);
  const retentionMs = positive(replay.retentionMs, applicationPublicInvocationDeclarationLimitsV2.maximumRetentionMs);
  if (retentionMs < maximumLifetimeMs) return invalid();
  return Object.freeze({ apiVersion: 'archimancy.public-invocation-declaration/v2', operationId: row.operationId,
    enabled: row.enabled, ...(Object.hasOwn(row, 'nativePermissionIds') ? { nativePermissionIds: permissionIds(row.nativePermissionIds) } : {}),
    transport: 'same-origin-browser-json-post',
    credentialHandling: 'validate-recognized-then-public-purpose',
    origin: originSource(row.origin, row.allowLoopbackHttp), allowLoopbackHttp: row.allowLoopbackHttp, maximumLifetimeMs,
    budgets: Object.freeze({ operation: budget(budgets.operation), application: budget(budgets.application) }),
    replay: Object.freeze({ maximumOriginals: positive(replay.maximumOriginals, applicationPublicInvocationDeclarationLimitsV2.maximumOriginals),
      retentionMs, maximumResultBytes: positive(replay.maximumResultBytes, applicationPublicInvocationDeclarationLimitsV2.maximumResultBytes) }),
    resultVisibility: 'public-projection', effects: 'same-authority-transaction' });
}

/** Canonical intent bytes only; these bytes/digests cannot supply provenance or
 * compensate for an absent selected-profile, native commit or budget proof. */
export function canonicalApplicationPublicInvocationDeclarationV2(encoded: string): string {
  return canonicalJsonV1String(decodeApplicationPublicInvocationDeclarationV2(encoded));
}
