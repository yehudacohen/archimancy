import { describe, expect, it } from 'vitest';
import { sameDurableCommandAuthorizationEvidence } from '../src/command-authorization-admission.js';

function evidence() {
  return {
    id: 'evaluation-one', admittedAt: '2026-10-07T00:00:00.000Z',
    operationId: 'original-operation', authorityRevision: 'original-authority',
    trustedContextDigest: 'original-context', inputDigest: 'original-input',
    matchedGrantIds: ['one', 'two'], target: { model: 'Entry', identity: { id: 'one' } },
    principal: { id: 'original-principal', admittedAt: '2026-10-07T00:00:00.000Z', authorityRevision: 'original-authority' },
  };
}

describe('durable command authorization JSON evidence', () => {
  it('matches the stored JSON value after receipt re-evaluation and optional undefined fields', () => {
    const stored = JSON.stringify(evidence());
    const current = { ...evidence(), id: 'evaluation-two', admittedAt: '2026-10-07T01:00:00.000Z',
      expiresAt: undefined, target: { ...evidence().target, extra: undefined },
      principal: { ...evidence().principal, admittedAt: '2026-10-07T01:00:00.000Z', expiresAt: undefined } };
    expect(sameDurableCommandAuthorizationEvidence(stored, current)).toBe(true);
    expect(sameDurableCommandAuthorizationEvidence(JSON.parse(JSON.stringify(current)), evidence())).toBe(true);
  });

  it('uses canonical object ordering without changing array order', () => {
    const current = evidence();
    expect(sameDurableCommandAuthorizationEvidence(current, Object.fromEntries(Object.entries(current).reverse()))).toBe(true);
    expect(sameDurableCommandAuthorizationEvidence(current, { ...current, matchedGrantIds: ['two', 'one'] })).toBe(false);
  });

  it.each([
    { authorityRevision: 'different' },
    { trustedContextDigest: 'different' },
    { inputDigest: 'different' },
    { expiresAt: '2026-10-07T02:00:00.000Z' },
    { target: { model: 'Entry', identity: { id: 'other' } } },
    { principal: { ...evidence().principal, id: 'different-principal' } },
  ])('does not discard authority, scope, input, expiry or owner differences (%j)', patch => {
    expect(sameDurableCommandAuthorizationEvidence(evidence(), { ...evidence(), ...patch })).toBe(false);
  });

  it.each([
    { label: 'undefined', value: undefined }, { label: 'null', value: null },
    { label: 'array', value: [] }, { label: 'number', value: 1 },
    { label: 'invalid JSON', value: 'invalid-json' }, { label: 'BigInt', value: { malformed: 1n } },
  ])('fails closed for unavailable or non-durable evidence ($label)', ({ value }) => {
    expect(sameDurableCommandAuthorizationEvidence(value, value)).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(value, evidence())).toBe(false);
  });
  it('preserves prototype-named and non-ASCII authority fields as ordinary JSON data', () => {
    const extra = JSON.parse('{"__proto__":{"owner":"original"},"constructor":"principal","Ä":"a","Z":"z"}');
    const stored = { ...evidence(), ...extra };
    const reordered = Object.fromEntries(Object.entries(stored).reverse());
    expect(sameDurableCommandAuthorizationEvidence(JSON.stringify(stored), reordered)).toBe(true);
    const changed = JSON.parse(JSON.stringify(stored));
    Object.defineProperty(changed, '__proto__', { value: { owner: 'different' }, enumerable: true });
    expect(sameDurableCommandAuthorizationEvidence(stored, changed)).toBe(false);
  });

  it('lets a retried attempt of the same managed execution adopt its durable admission', () => {
    const attempt = (
      number: number,
      deadline: string,
      revisions: { readonly authorityRevision?: string; readonly catalogRevision?: string } = {},
    ) => {
      const authorityRevision = revisions.authorityRevision ?? 'original-authority';
      const catalogRevision = revisions.catalogRevision ?? 'original-catalog';
      return {
        ...evidence(), id: `evaluation-${number}`, expiresAt: deadline,
        authorityRevision, catalogRevision,
        executionPrincipalId: `principal:app:execution:task:run-1:${number}`,
        matchedPermissionIds: ['permission:item:write'],
        scopeEvidence: [{ model: 'Entry', scope: 'own' }],
        principal: {
          id: `principal:app:execution:task:run-1:${number}`, kind: 'execution', executionKind: 'task',
          executionId: 'run-1', attempt: number, workloadIdentity: { kind: 'workload', id: 'worker' },
          causalPrincipalId: 'user-1', cancellationRevision: 'active:run-1',
          authorityRevision, catalogRevision,
          admittedAt: deadline, deadline, expiresAt: deadline, effectiveAuthority: [{ attempt: number }],
        },
      };
    };
    const first = attempt(1, '2026-10-07T00:00:30.000Z');
    expect(sameDurableCommandAuthorizationEvidence(JSON.stringify(first), attempt(2, '2026-10-07T00:01:30.000Z'))).toBe(true);
    // Rolling deploys advance authorityRevision and/or catalogRevision while an execution is in flight.
    expect(sameDurableCommandAuthorizationEvidence(
      JSON.stringify(first),
      attempt(2, '2026-10-07T00:01:30.000Z', { authorityRevision: 'next-authority' }),
    )).toBe(true);
    expect(sameDurableCommandAuthorizationEvidence(
      JSON.stringify(first),
      attempt(2, '2026-10-07T00:01:30.000Z', { catalogRevision: 'next-catalog' }),
    )).toBe(true);
    expect(sameDurableCommandAuthorizationEvidence(
      JSON.stringify(first),
      attempt(2, '2026-10-07T00:01:30.000Z', { authorityRevision: 'next-authority', catalogRevision: 'next-catalog' }),
    )).toBe(true);
    const retry = attempt(2, '2026-10-07T00:01:30.000Z', {
      authorityRevision: 'next-authority',
      catalogRevision: 'next-catalog',
    });
    for (const principal of [
      { ...retry.principal, executionId: 'run-2' },
      { ...retry.principal, causalPrincipalId: 'user-2' },
      { ...retry.principal, cancellationRevision: 'cancelled:run-1' },
      { ...retry.principal, workloadIdentity: { kind: 'workload', id: 'other-worker' } },
    ]) expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, principal })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, inputDigest: 'different' })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, matchedPermissionIds: ['permission:item:admin'] })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, matchedGrantIds: ['one', 'other'] })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, scopeEvidence: [{ model: 'Entry', scope: 'all' }] })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, target: { model: 'Entry', identity: { id: 'other' } } })).toBe(false);
    expect(sameDurableCommandAuthorizationEvidence(first, { ...retry, trustedContextDigest: 'different-context' })).toBe(false);
  });

  it('rejects catalogRevision changes on non-execution, non-anonymous principals', () => {
    const first = { ...evidence(), catalogRevision: 'catalog-v1', principal: { ...evidence().principal, catalogRevision: 'catalog-v1' } };
    const next = { ...evidence(), catalogRevision: 'catalog-v2', principal: { ...evidence().principal, catalogRevision: 'catalog-v2' } };
    expect(sameDurableCommandAuthorizationEvidence(first, next)).toBe(false);
  });

  it('does not admit cyclic or throwing serialization evidence', () => {
    const cyclic: Record<string, unknown> = { ...evidence() };
    cyclic.cycle = cyclic;
    expect(sameDurableCommandAuthorizationEvidence(cyclic, cyclic)).toBe(false);
    const throwing = { ...evidence(), target: { toJSON() { throw new Error('not durable'); } } };
    expect(sameDurableCommandAuthorizationEvidence(throwing, throwing)).toBe(false);
  });

});
