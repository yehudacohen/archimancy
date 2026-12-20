import { type ApplicationRequestIdentityEvidence, type JsonObject } from '@archimancy/core';
import { types } from 'node:util';

/** Preserving projection result for the maintained Ory composition hook.
 * This module itself does not verify a session or issue canonical admission. */
export interface AgenticVerifiedIdentityProjection {
  /** Complete replacement: omission removes earlier projected attributes. */
  readonly attributes?: JsonObject;
  /** Optional narrowing only. Omission preserves the verified expiry. */
  readonly expiresAt?: string;
}

export interface AgenticVerifiedIdentityProjectionContext<TDependencies> {
  readonly application: string;
  readonly profile: string;
  readonly now: string;
  readonly dependencies: TDependencies;
  readonly signal: AbortSignal;
}

/** The composition owner must provide actual verified evidence and resolved
 * selected dependencies. A DTO, this return value, or a dependency object is
 * not proof of verification, provider selection, role or admission authority.
 * The original callback promise is awaited even after cancellation; no timer
 * claims that an ignored abort joined the callback or stopped its effects. */
export async function projectVerifiedAgenticIdentityEvidence<TDependencies>(
  verified: ApplicationRequestIdentityEvidence,
  project: (evidence: ApplicationRequestIdentityEvidence,
    context: AgenticVerifiedIdentityProjectionContext<TDependencies>) => Promise<AgenticVerifiedIdentityProjection>,
  context: AgenticVerifiedIdentityProjectionContext<TDependencies>,
): Promise<ApplicationRequestIdentityEvidence> {
  const signal = context.signal;
  signal.throwIfAborted();
  assertJsonData(verified, 65_536);
  if (!verified || typeof verified !== 'object' || Array.isArray(verified)
    || verified.kind !== 'provider-identity-evidence' || !verified.principal
    || typeof verified.principal !== 'object' || Array.isArray(verified.principal)
    || ['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest',
      'executionId', 'executionContext', 'authorizationReceipt', 'workloadIdentity']
      .some(key => Object.hasOwn(verified.principal, key))) throw refusal();
  const original = freezeJsonData(structuredClone(verified));
  const now = timestamp(context.now);
  if (!context.application || !context.profile || !Array.isArray(original.principal.audience)
    || !original.principal.audience.includes(context.application) || typeof project !== 'function') throw refusal();
  const originalExpiry = original.principal.expiresAt === undefined ? undefined : timestamp(original.principal.expiresAt, false);
  if (originalExpiry !== undefined && originalExpiry <= now) throw refusal();
  const projected = await project(original, Object.freeze({ ...context }));
  signal.throwIfAborted();
  assertJsonData(projected, 8_192);
  if (!projected || typeof projected !== 'object' || Array.isArray(projected)
    || Object.keys(projected).some(key => key !== 'attributes' && key !== 'expiresAt')) throw refusal();
  const result = freezeJsonData(structuredClone(projected));
  if (result.attributes !== undefined && (!result.attributes || typeof result.attributes !== 'object' || Array.isArray(result.attributes))) throw refusal();
  const expiry = result.expiresAt === undefined ? originalExpiry : timestamp(result.expiresAt);
  if (expiry !== undefined && (expiry <= now || originalExpiry !== undefined && expiry > originalExpiry)) throw refusal();
  // Construct from the immutable original. The callback never returns managed
  // principal fields, roles, identity, audience or trusted context to merge.
  const { attributes: _attributes, expiresAt: _expiresAt, ...principal } = original.principal;
  return Object.freeze({
    kind: original.kind,
    principal: Object.freeze({ ...principal,
      ...(result.attributes === undefined ? {} : { attributes: result.attributes }),
      ...(expiry === undefined ? {} : { expiresAt: result.expiresAt ?? original.principal.expiresAt }),
    }),
    trustedContext: original.trustedContext,
  });
}

function timestamp(value: unknown, canonical = true): number {
  if (typeof value !== 'string' || value.length > 128) throw refusal();
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || canonical && new Date(parsed).toISOString() !== value) throw refusal();
  return parsed;
}

/** Bounded, own DATA only: no getters, coercion, proxies, cycles or toJSON. */
function assertJsonData(value: unknown, maximumBytes: number): void {
  const seen = new Set<object>();
  let nodes = 0, bytes = 0;
  const count = (size: number) => { bytes += size; if (bytes > maximumBytes) throw refusal(); };
  const visit = (current: unknown, depth: number): void => {
    if (++nodes > 4096 || depth > 16) throw refusal();
    if (current === null || typeof current === 'boolean' || typeof current === 'string'
      || typeof current === 'number' && Number.isFinite(current)) {
      if (typeof current === 'string' && current.length > maximumBytes) throw refusal();
      count(Buffer.byteLength(JSON.stringify(current), 'utf8')); return;
    }
    if (typeof current !== 'object' || types.isProxy(current) || seen.has(current)) throw refusal();
    const prototype = Object.getPrototypeOf(current);
    const array = Array.isArray(current);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw refusal();
    seen.add(current);
    const keys = Reflect.ownKeys(current);
    if (keys.length > 4097) throw refusal();
    count(2);
    let entries = 0;
    for (const key of keys) {
      if (typeof key !== 'string' || key.length > maximumBytes) throw refusal();
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw refusal();
      if (array && key === 'length') continue;
      if (!descriptor.enumerable || descriptor.value === undefined) throw refusal();
      if (array && (!/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= current.length)) throw refusal();
      if (entries++) count(1);
      if (!array) count(Buffer.byteLength(JSON.stringify(key), 'utf8') + 1);
      visit(descriptor.value, depth + 1);
    }
    if (array && entries !== current.length) throw refusal();
    seen.delete(current);
  };
  visit(value, 0);
}

function freezeJsonData<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeJsonData(child);
    Object.freeze(value);
  }
  return value;
}

function refusal(): Error { return new Error('AGENTIC_IDENTITY_PROJECTION_REFUSED'); }
