import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import { expect, test } from 'vitest';
import { ApplicationJobIdempotencyConflictError, createApplicationJobBinding, createDeterministicApplicationJobRuntime } from '../src/application-finite-jobs.js';
import { createDurableApplicationJobRuntime } from '../src/application-job-durable-runtime.js';
import { createDeterministicApplicationJobStore } from '../src/application-job-store.js';

// Retained logical intent is stable across execution-context and authority rotation.
// An incompatible retry must conflict without disclosing the earlier result.
test.each(['context', 'authority', 'both'].flatMap(rotation => ['durable', 'reference'].map(provider => ({ rotation, provider }))))('retained $provider job intent rejects $rotation rotation without another effect', async ({ rotation, provider }) => {
  const durable = provider === 'durable' ? createDurableApplicationJobRuntime({ store: createDeterministicApplicationJobStore(), pollIntervalMs: 5 }) : undefined;
  const runtime = durable ?? createDeterministicApplicationJobRuntime();
  let effects = 0;
  const job = createApplicationJobBinding({ id: 'entries.rotate.v1',
    contract: { input: type({ entryId: 'string' }), output: type({ analyzed: 'boolean' }) }, options: {},
    handler: async () => { effects += 1; return { analyzed: true }; },
  }, runtime);
  const owner: ApplicationAdmissionInvocationContextV1 = {
    apiVersion: 'archimancy.admission/v1',
    principal: { id: 'owner', kind: 'service', identity: { id: 'owner', kind: 'service', issuer: 'test', subject: 'owner' },
      authenticationMethod: 'test', audience: ['entries'], trustedContextDigest: 'sha256:original',
      catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString() },
    authorityRevision: 'v1', trustedContext: { values: { ownerId: 'owner' }, digest: 'sha256:original' },
    operation: { id: 'archimancy://jobs/entries.rotate.v1/operations/run', transport: 'framework' }, correlationId: 'first',
  };
  const digest = rotation === 'authority' ? owner.trustedContext.digest : 'sha256:rotated';
  const revision = rotation === 'context' ? owner.authorityRevision : 'v2';
  const rotated = { ...owner, principal: { ...owner.principal, trustedContextDigest: digest, authorityRevision: revision },
    authorityRevision: revision, trustedContext: { ...owner.trustedContext, digest }, correlationId: 'retry' };
  try {
    const original = await job.start({ entryId: 'retained-entry' }, { admission: owner, idempotencyKey: 'analyze:retained-entry:v1' });
    await original.result();
    const replay = await job.start({ entryId: 'retained-entry' }, { admission: owner, idempotencyKey: 'analyze:retained-entry:v1' });
    expect(replay.reference).toEqual(original.reference);
    await expect(job.start({ entryId: 'retained-entry' }, { admission: rotated, idempotencyKey: 'analyze:retained-entry:v1' }))
      .rejects.toBeInstanceOf(ApplicationJobIdempotencyConflictError);
    await expect(job.start({ entryId: 'changed-entry' }, { admission: owner, idempotencyKey: 'analyze:retained-entry:v1' }))
      .rejects.toBeInstanceOf(ApplicationJobIdempotencyConflictError);
    expect(effects).toBe(1);
  } finally { await durable?.close(); }
});
