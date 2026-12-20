import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import type { ApplicationJobReference } from '../src/application-finite-jobs.js';
import { createApplicationJobBinding } from '../src/application-finite-jobs.js';
import {
  ApplicationJobControllerRequestError,
  createRemoteApplicationJobRuntime,
} from '../src/application-job-remote-runtime.js';

describe('remote finite Job runtime', () => {
  test.each([
    ['run_access_denied', 403], ['run_not_found', 404], ['job_not_found', 404],
    ['JOB_IDEMPOTENCY_CONFLICT', 409], ['request_failed', 500], ['unexpected_provider_code', 500],
  ])('classifies %s without flattening known caller failures', (code, status) => {
    expect(new ApplicationJobControllerRequestError('controlled failure', String(code)).httpStatus).toBe(status);
  });

  test('preserves the function-native handle across the private controller boundary', async () => {
    const actions: string[] = [];
    let outcomeReads = 0;
    const runtime = createRemoteApplicationJobRuntime({
      endpoint: 'http://jobs.application-system.svc.cluster.local/v1/jobs',
      authorization: 'internal-job-token',
      pollIntervalMs: 1,
      admission: () => admission,
      async encodeAdmission(value) {
        expect(value).toBe(admission);
        return 'signed-admission';
      },
      async fetch(_input, init) {
        expect(init?.headers).toMatchObject({ authorization: 'Bearer internal-job-token' });
        const body = JSON.parse(String(init?.body));
        actions.push(body.action);
        expect(body.invocation).toEqual({ admissionEnvelope: 'signed-admission' });
        if (body.action === 'start') {
          expect(body).toMatchObject({ job: 'reports.export.v1', input: { value: 4 } });
          expect(body.invocation).toEqual({ admissionEnvelope: 'signed-admission' });
          expect(body).not.toHaveProperty('handler');
          return json({ ok: true, result: reference });
        }
        if (body.action === 'attach') return json({ ok: true, result: reference });
        if (body.action === 'outcome') {
          outcomeReads += 1;
          return json({
            ok: true,
            result: outcomeReads === 1
              ? { status: 'pending' }
              : { status: 'terminal', outcome: { status: 'succeeded', output: { doubled: 8 } } },
          });
        }
        if (body.action === 'progress') {
          return json({ ok: true, result: { run: reference, sequence: 1, recordedAt: reference.admittedAt, value: { completed: 1 } } });
        }
        if (body.action === 'cancel') {
          return json({ ok: true, result: { status: 'requested', receipt: { run: reference, requestedAt: reference.admittedAt, reason: body.reason } } });
        }
        return json({ error: 'unsupported_action' }, 400);
      },
    });
    const definition = {
      id: 'reports.export.v1',
      contract: {
        input: type({ value: 'number' }),
        output: type({ doubled: 'number' }),
        progress: type({ completed: 'number' }),
      },
      options: {},
      handler: () => ({ doubled: -1 }),
    };
    const job = createApplicationJobBinding(definition, runtime);
    const run = await job.start({ value: 4 }, { admission });
    await expect(run.progress()).resolves.toMatchObject({ value: { completed: 1 } });
    await expect(run.result()).resolves.toEqual({ doubled: 8 });
    await expect(job.attach(reference)).resolves.toMatchObject({ reference });
    await expect(run.cancel('superseded')).resolves.toMatchObject({
      status: 'requested',
      receipt: { reason: 'superseded' },
    });
    expect(actions).toEqual(['start', 'progress', 'outcome', 'outcome', 'attach', 'cancel']);
  });

  test('does not send a request when the configured caller scope is absent', async () => {
    let requests = 0;
    const runtime = createRemoteApplicationJobRuntime({
      endpoint: 'http://127.0.0.1:9999/v1/jobs', authorization: 'private-test-key',
      admission: () => undefined,
      fetch: async () => { requests += 1; return json({ ok: true, result: reference }); },
    });
    await expect(runtime.attach('reports.export.v1', reference)).rejects.toMatchObject({ code: 'admission_required' });
    expect(requests).toBe(0);
  });

  test('re-signs the current caller admission when a fresh runtime reattaches a durable run', async () => {
    const signed: ApplicationAdmissionInvocationContextV1[] = [];
    const recreatedRuntime = createRemoteApplicationJobRuntime({
      endpoint: 'http://jobs.application-system.svc.cluster.local/v1/jobs',
      authorization: 'internal-job-token',
      admission: () => admission,
      async encodeAdmission(value) {
        signed.push(value);
        return 'signed-current-admission';
      },
      async fetch(_input, init) {
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({
          action: 'attach',
          job: 'reports.export.v1',
          reference,
          invocation: { admissionEnvelope: 'signed-current-admission' },
        });
        return json({ ok: true, result: reference });
      },
    });
    const definition = {
      id: 'reports.export.v1',
      contract: {
        input: type({ value: 'number' }),
        output: type({ doubled: 'number' }),
      },
      options: {},
      handler: () => ({ doubled: -1 }),
    };
    const recreatedJob = createApplicationJobBinding(definition, recreatedRuntime);
    await expect(recreatedJob.attach(reference)).resolves.toMatchObject({ reference });
    expect(signed).toEqual([admission]);
  });

  test('fails closed on malformed and unbounded controller responses', async () => {
    const malformed = createRemoteApplicationJobRuntime({
      endpoint: 'https://jobs.example.test/v1/jobs',
      authorization: 'token',
      fetch: async () => new Response('{', { status: 200 }),
    });
    await expect(malformed.attach('reports.export.v1', reference)).rejects.toBeInstanceOf(ApplicationJobControllerRequestError);

    const oversized = createRemoteApplicationJobRuntime({
      endpoint: 'https://jobs.example.test/v1/jobs',
      authorization: 'token',
      fetch: async () => new Response('', { headers: { 'content-length': '1048577' } }),
    });
    await expect(oversized.attach('reports.export.v1', reference)).rejects.toMatchObject({ code: 'response_too_large' });

    let cancelled = false;
    const unbounded = createRemoteApplicationJobRuntime({
      endpoint: 'https://jobs.example.test/v1/jobs',
      authorization: 'token',
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(524_289));
        },
        cancel() {
          cancelled = true;
        },
      })),
    });
    await expect(unbounded.attach('reports.export.v1', reference)).rejects.toMatchObject({ code: 'response_too_large' });
    expect(cancelled).toBe(true);

    const rejectingCancellation = createRemoteApplicationJobRuntime({
      endpoint: 'https://jobs.example.test/v1/jobs',
      authorization: 'token',
      fetch: async () => new Response(oversizedStream(() => Promise.reject(new Error('cleanup failed')))),
    });
    await expect(rejectingCancellation.attach('reports.export.v1', reference))
      .rejects.toMatchObject({ code: 'response_too_large' });

    const hangingCancellation = createRemoteApplicationJobRuntime({
      endpoint: 'https://jobs.example.test/v1/jobs',
      authorization: 'token',
      fetch: async () => new Response(oversizedStream(() => new Promise<void>(() => undefined))),
    });
    await expect(Promise.race([
      hangingCancellation.attach('reports.export.v1', reference),
      new Promise((_, reject) => setTimeout(() => reject(new Error('overflow classification stalled')), 100)),
    ])).rejects.toMatchObject({ code: 'response_too_large' });
  });
});

function oversizedStream(cancel: () => void | Promise<void>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(524_289));
    },
    cancel,
  });
}

const reference: ApplicationJobReference = {
  protocol: 'archimancy.jobRuntime/v1alpha1',
  job: 'reports.export.v1',
  runId: 'run-1',
  admittedAt: '2026-01-01T00:00:00.000Z',
};

const admission: ApplicationAdmissionInvocationContextV1 = {
  apiVersion: 'archimancy.admission/v1',
  principal: {
    id: 'principal:test',
    identity: { id: 'identity:test', kind: 'service', issuer: 'test', subject: 'test' },
    kind: 'service',
    authenticationMethod: 'framework',
    audience: ['test'],
    trustedContextDigest: 'sha256:test',
    catalogRevision: 'test',
    authorityRevision: 'test',
    admittedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-02T00:00:00.000Z',
  },
  authorityRevision: 'test',
  trustedContext: { values: {}, digest: 'sha256:test' },
  operation: { id: 'test', transport: 'framework' },
  correlationId: 'test',
  deadline: '2026-01-02T00:00:00.000Z',
};

function json(value: object, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
