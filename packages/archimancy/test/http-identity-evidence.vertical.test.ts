import type { ApplicationRequestIdentityEvidence } from '@archimancy/core';
import { admitApplicationProviderIdentityEvidence } from '@archimancy/operations';
import { describe, expect, it, vi } from 'vitest';
import { applicationAdmittedContextDigest } from '../src/stream-worker-runtime.js';
import { createApplicationTaskOperationRuntime } from '../src/task-operation-runtime.js';

const secret = 'owned-test-context-secret-at-least-32-characters';
const evidence: ApplicationRequestIdentityEvidence = {
  kind: 'provider-identity-evidence',
  principal: {
    id: 'publisher', kind: 'human', authenticationMethod: 'test-session',
    identity: { id: 'person', kind: 'human', issuer: 'test-provider', subject: 'person' },
    audience: ['test-application'], roles: ['publisher'],
  },
  trustedContext: { ownerId: 'owner' },
};

function fixture() {
  const admitPrincipal = vi.fn(async (_principal, digest: string) => ({
    ...evidence.principal, catalogRevision: 'catalog', authorityRevision: 'authority',
    trustedContextDigest: digest, admittedAt: new Date().toISOString(),
  }));
  const runtime = createApplicationTaskOperationRuntime({
    commands: [{ id: 'Entry.create.v1', bindingId: 'Entry.create', model: 'Entry',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      databaseUrl: 'postgres://unused', key: input => Reflect.get(input, 'id') }],
    cursorSecret: secret,
    eventLogPublisher: { async publish() { throw new Error('Binding must not publish'); }, async drain() {} },
  });
  return { runtime, authority: { admitPrincipal } };
}

describe('HTTP evidence to native operation context', () => {
  it('admits the maintained keyed digest and binds the same context without rewriting authority', async () => {
    const { runtime, authority } = fixture();
    const digest = applicationAdmittedContextDigest({ values: evidence.trustedContext, digestSecret: secret });
    const admitted = await admitApplicationProviderIdentityEvidence(evidence, authority, digest);
    const principal = admitted.principal;
    if (principal.kind !== 'human') throw new Error('Expected human admission');
    expect(admitted.principal).toBe(await authority.admitPrincipal.mock.results[0]?.value);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toBe(applicationAdmittedContextDigest({ values: { ownerId: 'other' }, digestSecret: secret }));
    expect(digest).not.toBe(applicationAdmittedContextDigest({ values: evidence.trustedContext, digestSecret: 'different-test-context-secret-at-least-32-characters' }));
    const operations = runtime.bind({ create: 'Entry.create.v1' }, principal, {
      invocationId: 'request', idempotencyKey: 'intent', signal: new AbortController().signal,
      trustedContext: { values: admitted.trustedContext, digest: admitted.principal.trustedContextDigest },
    });
    expect(operations.create).toBeTypeOf('function');
    await runtime.close();
  });

  it('reproduces the old unkeyed digest rejection without weakening bind validation', async () => {
    const { runtime, authority } = fixture();
    const admitted = await admitApplicationProviderIdentityEvidence(evidence, authority);
    const principal = admitted.principal;
    if (principal.kind !== 'human') throw new Error('Expected human admission');
    expect(() => runtime.bind({ create: 'Entry.create.v1' }, principal, {
      invocationId: 'request', idempotencyKey: 'intent', signal: new AbortController().signal,
      trustedContext: { values: admitted.trustedContext, digest: admitted.principal.trustedContextDigest },
    })).toThrow('invalid trusted-context digest');
    await runtime.close();
  });

  it('rejects provider-forged framework digest and reserved command context', async () => {
    const { runtime, authority } = fixture();
    await expect(admitApplicationProviderIdentityEvidence({
      ...evidence, principal: { ...evidence.principal, ...{ trustedContextDigest: 'forged' } },
    }, authority, 'a'.repeat(64))).rejects.toThrow('invalid evidence');
    expect(authority.admitPrincipal).not.toHaveBeenCalled();
    const reserved = { ...evidence, trustedContext: { 'archimancy.com/principal': 'forged' } };
    const admitted = await admitApplicationProviderIdentityEvidence(reserved, authority,
      applicationAdmittedContextDigest({ values: reserved.trustedContext, digestSecret: secret }));
    const principal = admitted.principal;
    if (principal.kind !== 'human') throw new Error('Expected human admission');
    expect(() => runtime.bind({ create: 'Entry.create.v1' }, principal, {
      invocationId: 'request', idempotencyKey: 'intent', signal: new AbortController().signal,
      trustedContext: { values: admitted.trustedContext, digest: admitted.principal.trustedContextDigest },
    })).toThrow('reserved durable command context');
    await runtime.close();
  });
});
