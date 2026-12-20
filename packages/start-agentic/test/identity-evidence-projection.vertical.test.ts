import type { ApplicationRequestIdentityEvidence } from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import { type AgenticVerifiedIdentityProjection, projectVerifiedAgenticIdentityEvidence } from '../src/identity-evidence-projection.js';

const now = '2026-11-01T17:00:00.000Z';
const expiry = '2026-11-01T17:10:00.000Z';
function evidence(): ApplicationRequestIdentityEvidence {
  return {
    kind: 'provider-identity-evidence',
    principal: {
      id: 'principal:neutral:ory:subject', kind: 'human',
      identity: { id: 'identity:neutral:subject', kind: 'human', issuer: 'https://identity.example.test', subject: 'subject' },
      authenticationMethod: 'password', audience: ['neutral'], roles: ['authenticated'],
      sessionId: 'session', attributes: { previous: true }, expiresAt: expiry,
    }, trustedContext: { issuer: 'https://identity.example.test' },
  };
}
function context(signal = new AbortController().signal) {
  return { application: 'neutral', profile: 'local', now, dependencies: { issuer: 'https://identity.example.test' }, signal };
}

describe('internal preserving verified-evidence projection', () => {
  it('replaces attributes and narrows expiry while preserving all managed fields', async () => {
    const original = evidence();
    const narrowed = '2026-11-01T17:05:00.000Z';
    const result = await projectVerifiedAgenticIdentityEvidence(original, async (verified, selected) => {
      expect(verified).not.toBe(original);
      expect(Object.isFrozen(verified.principal.identity)).toBe(true);
      expect(Object.isFrozen(verified.principal.roles)).toBe(true);
      expect(Object.isFrozen(verified.trustedContext)).toBe(true);
      expect(selected.dependencies.issuer).toBe('https://identity.example.test');
      return { attributes: { scope: 'catalog-read' }, expiresAt: narrowed };
    }, context());
    expect(result).toEqual({ ...original, principal: { ...original.principal,
      attributes: { scope: 'catalog-read' }, expiresAt: narrowed } });
    expect(original.principal.attributes).toEqual({ previous: true });
    expect(Object.isFrozen(result.principal.attributes)).toBe(true);
  });

  it('removes earlier attributes on absence and preserves the verified expiry', async () => {
    const result = await projectVerifiedAgenticIdentityEvidence(evidence(), async () => ({}), context());
    expect(Object.hasOwn(result.principal, 'attributes')).toBe(false);
    expect(result.principal.expiresAt).toBe(expiry);
  });

  it('does not lend the callback a mutable identity or roles object', async () => {
    await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async verified => {
      Object.defineProperty(verified.principal.identity, 'subject', { value: 'forged' });
      return {};
    }, context())).rejects.toThrow(TypeError);
  });

  it('keeps the pre-await identity snapshot if the caller changes its original alias', async () => {
    const original = evidence();
    const result = await projectVerifiedAgenticIdentityEvidence(original, async () => {
      Object.defineProperty(original.principal, 'id', { value: 'forged' });
      Object.defineProperty(original.principal.identity, 'subject', { value: 'forged' });
      return {};
    }, context());
    expect(result.principal.id).toBe('principal:neutral:ory:subject');
    expect(result.principal.identity.subject).toBe('subject');
  });

  it('allows finite expiry where verified evidence has none', async () => {
    const original = evidence();
    const { expiresAt: _expiry, ...principal } = original.principal;
    const result = await projectVerifiedAgenticIdentityEvidence({ ...original, principal }, async () => ({ expiresAt: expiry }), context());
    expect(result.principal.expiresAt).toBe(expiry);
  });

  it('preserves an existing provider offset timestamp without adding a canonical-format refusal', async () => {
    const original = evidence();
    const expiresAt = '2026-11-01T18:10:00+01:00';
    const result = await projectVerifiedAgenticIdentityEvidence({ ...original,
      principal: { ...original.principal, expiresAt } }, async () => ({}), context());
    expect(result.principal.expiresAt).toBe(expiresAt);
  });

  it.each(['2026-11-01T17:11:00.000Z', now, '2026-11-01T16:59:59.999Z', 'invalid', '2026-02-30T17:01:00.000Z'])(
    'refuses extension, expired or malformed expiry %s', async expiresAt => {
      await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async () => ({ expiresAt }), context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    });

  it.each(['roles', 'identity', 'id', 'audience', 'trustedContext', 'principal', 'authenticationMethod', 'sessionId', 'catalogRevision'])(
    'refuses an attempted managed-field return %s', async key => {
      await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async () => ({ attributes: {}, [key]: 'forged' }), context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    });

  it('rejects an expired original before invoking policy', async () => {
    const original = evidence(), project = vi.fn(async () => ({}));
    await expect(projectVerifiedAgenticIdentityEvidence({ ...original, principal: { ...original.principal, expiresAt: now } }, project, context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    expect(project).not.toHaveBeenCalled();
  });

  it.each(['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest', 'executionId'])(
    'refuses an admitted/managed field %s in alleged pre-canonical input', async key => {
      const original = evidence(), project = vi.fn(async () => ({}));
      await expect(projectVerifiedAgenticIdentityEvidence({ ...original,
        principal: { ...original.principal, [key]: 'unverified' } }, project, context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
      expect(project).not.toHaveBeenCalled();
    });

  it('keeps pending callback ownership on cancellation and refuses its late result', async () => {
    const controller = new AbortController();
    let resolve: ((value: AgenticVerifiedIdentityProjection) => void) | undefined;
    const pending = new Promise<AgenticVerifiedIdentityProjection>(done => { resolve = done; });
    let settled = false;
    const result = projectVerifiedAgenticIdentityEvidence(evidence(), () => pending, context(controller.signal));
    void result.then(() => { settled = true; }, () => { settled = true; });
    controller.abort(new Error('cancelled'));
    await Promise.resolve();
    expect(settled).toBe(false);
    resolve?.({});
    await expect(result).rejects.toThrow('cancelled');
  });

  it('withholds dispatch when already aborted', async () => {
    const controller = new AbortController(), project = vi.fn(async () => ({}));
    controller.abort(new Error('cancelled'));
    await expect(projectVerifiedAgenticIdentityEvidence(evidence(), project, context(controller.signal))).rejects.toThrow('cancelled');
    expect(project).not.toHaveBeenCalled();
  });

  it('does not inspect output getters or proxy traps', async () => {
    const getter = vi.fn(() => 'secret');
    const output = Object.defineProperty({}, 'attributes', { enumerable: true, get: getter });
    await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async () => output, context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    const trap = vi.fn(() => { throw new Error('must not run'); });
    const proxy = new Proxy({}, { getPrototypeOf: trap, ownKeys: trap });
    await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async () => proxy, context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
  });

  it('rejects non-JSON, cyclic, sparse and oversized attribute bodies', async () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    for (const attributes of [null, [], { item: undefined }, { item: Number.NaN }, { item: new Array(2) }, cyclic,
      { item: 'x'.repeat(8192) }, { toJSON: () => ({}) }]) {
      // Deliberately malformed runtime values; the actual owning validator must reject them.
      const project = async () => ({ attributes });
      // @ts-expect-error Negative boundary: malformed values cannot satisfy the typed projection.
      await expect(projectVerifiedAgenticIdentityEvidence(evidence(), project, context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    }
  });

  it('refuses an excessive member vector before reading its property values', async () => {
    const getter = vi.fn(() => 'must not run');
    const attributes = Object.fromEntries(Array.from({ length: 4098 }, (_, index) => [String(index), false]));
    Object.defineProperty(attributes, '0', { enumerable: true, get: getter });
    await expect(projectVerifiedAgenticIdentityEvidence(evidence(), async () => ({ attributes }), context())).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    expect(getter).not.toHaveBeenCalled();
  });
});
