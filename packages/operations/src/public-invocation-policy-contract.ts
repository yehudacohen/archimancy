import { decodePublicInvocationNativeChildren, type PublicInvocationNativeChildPolicy } from './public-invocation-native-child.js';
/** Private policy DATA only. No runtime admission/budget implementation, public
 * factory or HTTP/native selector. Both canonical reader and owner decode this
 * exact contract; omissions never acquire defaults. */
export interface PublicInvocationBudget {
  readonly maximumRequests: number;
  readonly windowMs: number;
  readonly maximumConcurrent: number;
}
export interface PublicInvocationPolicyContract {
  readonly nativeChildren?: readonly PublicInvocationNativeChildPolicy[];
  readonly transport: 'same-origin-browser-json-post';
  readonly credentialHandling: 'validate-recognized-then-public-purpose';
  readonly budgets: {
    readonly operation: PublicInvocationBudget;
    readonly application: PublicInvocationBudget;
  };
  readonly replay: {
    readonly maximumOriginals: number;
    readonly retentionMs: number;
    readonly maximumResultBytes: number;
  };
  readonly resultVisibility: 'public-projection';
  readonly effects: 'same-authority-transaction';
}
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
function record(value: unknown, fields: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  const row = Object.fromEntries(Object.entries(value));
  if (fields.some(key => !Object.hasOwn(row, key)) || Object.keys(row).some(key => !fields.includes(key) && !optional.includes(key))) return unavailable();
  return row;
}
function positive(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) return unavailable();
  return value;
}
function budget(value: unknown): PublicInvocationBudget {
  const row = record(value, ['maximumRequests', 'windowMs', 'maximumConcurrent']);
  return Object.freeze({ maximumRequests: positive(row.maximumRequests, 1_000_000),
    windowMs: positive(row.windowMs, 86_400_000), maximumConcurrent: positive(row.maximumConcurrent, 1_024) });
}
/** Accept bounded encoded DATA, never caller objects/accessors. The ceilings
 * match the private declaration envelope; actual selected native enforcement
 * and configuration provenance remain mandatory before any runtime selection. */
export function decodePublicInvocationPolicyContract(encoded: string, maximumLifetimeMs: number): PublicInvocationPolicyContract {
  if (typeof encoded !== 'string' || encoded.length > 8_192
    || new TextEncoder().encode(encoded).byteLength > 8_192) return unavailable();
  positive(maximumLifetimeMs, 60_000);
  let parsed: unknown;
  try { parsed = JSON.parse(encoded); } catch { return unavailable(); }
  const row = record(parsed, ['transport', 'credentialHandling', 'budgets', 'replay', 'resultVisibility', 'effects'], ['nativeChildren']);
  if (row.transport !== 'same-origin-browser-json-post'
    || row.credentialHandling !== 'validate-recognized-then-public-purpose'
    || row.resultVisibility !== 'public-projection' || row.effects !== 'same-authority-transaction') return unavailable();
  const budgets = record(row.budgets, ['operation', 'application']);
  const replay = record(row.replay, ['maximumOriginals', 'retentionMs', 'maximumResultBytes']);
  const retentionMs = positive(replay.retentionMs, 604_800_000);
  if (retentionMs < maximumLifetimeMs) return unavailable();
  return Object.freeze({ transport: row.transport, credentialHandling: row.credentialHandling,
    ...(Object.hasOwn(row, 'nativeChildren') ? { nativeChildren: decodePublicInvocationNativeChildren(JSON.stringify(row.nativeChildren)) } : {}),
    budgets: Object.freeze({ operation: budget(budgets.operation), application: budget(budgets.application) }),
    replay: Object.freeze({ maximumOriginals: positive(replay.maximumOriginals, 100_000),
      retentionMs, maximumResultBytes: positive(replay.maximumResultBytes, 1_048_576) }),
    resultVisibility: row.resultVisibility, effects: row.effects });
}
