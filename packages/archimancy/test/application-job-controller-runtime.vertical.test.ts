// typecast-file-boundary: the in-memory test store intentionally implements
// only the read seam exercised by the controller after typed fixture creation.
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import {
  createApplicationJobBinding,
  createDeterministicApplicationJobRuntime,
} from '../src/application-finite-jobs.js';
import { createApplicationJobControllerHandler } from '../src/application-job-controller-runtime.js';
import { type ApplicationJobStore, type ApplicationJobStoredRun, defaultApplicationJobLifecycleFactContracts } from '../src/application-job-store.js';

const Input = type({ value: 'number.integer' });
const Output = type({ doubled: 'number.integer' });

describe('application Job private controller', () => {
  test('authenticates, admits, observes, attaches, and returns terminal outcomes', async () => {
    const runtime = createDeterministicApplicationJobRuntime({ id: () => 'run-1' });
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const binding = createApplicationJobBinding(definition, runtime);
    const run = await binding.start({ value: 4 });
    const store = memoryStore(async () => ({
      reference: run.reference,
      admittedAt: run.reference.admittedAt,
      input: { value: 4 },
      inputDigest: 'sha256:test',
      admission: admission(),
      events: defaultApplicationJobLifecycleFactContracts(definition.id),
      phase: 'terminal',
      attempt: 1,
      maximumAttempts: 1,
      availableAt: run.reference.admittedAt,
      outcome: { status: 'succeeded', output: { doubled: 8 } },
      terminalAt: run.reference.admittedAt,
    }));
    const handler = createApplicationJobControllerHandler({
      runtime,
      store,
      definitions: [definition],
      authorization: 'controller-secret',
    });

    await expect(handler(request({ action: 'outcome', reference: run.reference }))).resolves.toMatchObject({ status: 401 });
    const response = await handler(request(
      { action: 'outcome', reference: run.reference },
      'controller-secret',
    ));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      result: {
        status: 'terminal',
        outcome: { status: 'succeeded', output: { doubled: 8 } },
      },
    });
    const attached = await handler(request(
      { action: 'attach', job: definition.id, reference: run.reference },
      'controller-secret',
    ));
    expect(await attached.json()).toEqual({ ok: true, result: run.reference });
  });

  test('bounds bodies and fails closed for unknown definitions and references', async () => {
    const runtime = createDeterministicApplicationJobRuntime();
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      maximumRequestBytes: 32,
    });
    const oversized = await handler(new Request('http://controller/jobs', {
      method: 'POST',
      headers: { authorization: 'Bearer secret', 'content-length': '33' },
      body: '{}',
    }));
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: 'request_too_large' });

    const missing = await createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
    })(request({ action: 'start', job: 'missing.v1', input: {} }, 'secret'));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'job_not_found' });

    const missingRun = await createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
    })(request({
      action: 'outcome',
      reference: {
        protocol: 'archimancy.jobRuntime/v1alpha1',
        job: definition.id,
        runId: 'missing-run',
        admittedAt: '2026-01-01T00:00:00.000Z',
      },
    }, 'secret'));
    expect(missingRun.status).toBe(404);
    expect(await missingRun.json()).toEqual({ error: 'run_not_found' });
  });

  test('stops a chunked body at the byte limit without waiting for cancellation or entering admission', async () => {
    const f = bodyBudgetController(32); let pulls = 0, cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { pulls++; controller.enqueue(new Uint8Array(17)); },
      cancel() { cancelled++; return new Promise<void>(() => {}); },
    }, { highWaterMark: 0 });
    const response = await f.handle(streamRequest(body));
    expect(response.status).toBe(413); expect(await response.json()).toEqual({ error: 'request_too_large' });
    expect(pulls).toBe(2); expect(cancelled).toBe(1); expect(f.calls()).toBe(0);
  });

  test('accepts an exact UTF-8 byte budget before the ordinary unknown-job check', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ apiVersion: 'archimancy.jobControllerRequest/v1alpha1', action: 'start', job: 'unknown', input: { value: 'é' } }));
    const f = bodyBudgetController(bytes.byteLength), split = bytes.indexOf(0xc3) + 1; let pulls = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (pulls === 0) controller.enqueue(bytes.slice(0, split));
      else if (pulls === 1) controller.enqueue(bytes.slice(split));
      else controller.close();
      pulls++;
    } }, { highWaterMark: 0 });
    const response = await f.handle(streamRequest(body));
    expect(response.status).toBe(404); expect(await response.json()).toEqual({ error: 'job_not_found' }); expect(f.calls()).toBe(0);
  });

  test.each([new TextEncoder().encode('{"action":"start","action":"cancel"}'), new Uint8Array([0xff])])('rejects ambiguous JSON or invalid UTF-8 before admission', async bytes => {
    const f = bodyBudgetController(128);
    const response = await f.handle(new Request('http://controller/jobs', { method: 'POST', headers: { authorization: 'Bearer body-test' }, body: bytes }));
    expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'invalid_json' }); expect(f.calls()).toBe(0);
  });

  test('preserves the malformed-object diagnostic for valid JSON arrays', async () => {
    const f = bodyBudgetController(32);
    const response = await f.handle(new Request('http://controller/jobs', { method: 'POST', headers: { authorization: 'Bearer body-test' }, body: '[]' }));
    expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'job_controller_request_invalid' }); expect(f.calls()).toBe(0);
  });

  test('interrupts a pending body read on abort without admission', async () => {
    const f = bodyBudgetController(32), controller = new AbortController(); let started: () => void = () => {};
    const reading = new Promise<void>(resolve => { started = resolve; });
    const body = new ReadableStream<Uint8Array>({ pull() { started(); return new Promise<void>(() => {}); } }, { highWaterMark: 0 });
    const pending = f.handle(streamRequest(body, controller.signal)); await reading; controller.abort();
    const response = await pending; expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'invalid_json' }); expect(f.calls()).toBe(0);
  });

  test('retains credential refusal before pulling any request body', async () => {
    const f = bodyBudgetController(32); let pulls = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(33)); } }, { highWaterMark: 0 });
    const init = { method: 'POST', body, duplex: 'half' }, request = new Request('http://controller/jobs', init);
    const response = await f.handle(request); expect(response.status).toBe(401); expect(pulls).toBe(0); expect(f.calls()).toBe(0);
    await request.body?.cancel();
  });

  test.each(['attach', 'outcome', 'progress', 'cancel'])('rejects another principal on %s despite a valid controller credential and exact run reference', async action => {
    const runtime = createDeterministicApplicationJobRuntime();
    const definition = { id: 'numbers.double.v1', contract: { input: Input, output: Output }, options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }) };
    const run = await createApplicationJobBinding(definition, runtime).start({ value: 4 });
    await run.result();
    const owner = admission();
    const foreign = { ...owner, principal: { ...owner.principal, id: 'principal:foreign',
      identity: { ...owner.principal.identity, id: 'identity:foreign', subject: 'foreign' } } };
    const store = memoryStore(async () => ({
      reference: run.reference, admittedAt: run.reference.admittedAt, input: { value: 4 },
      inputDigest: 'sha256:test', admission: owner,
      events: defaultApplicationJobLifecycleFactContracts(definition.id), phase: 'terminal',
      attempt: 1, maximumAttempts: 1, availableAt: run.reference.admittedAt,
      outcome: { status: 'succeeded', output: { doubled: 8 } }, terminalAt: run.reference.admittedAt,
    }));
    let caller = foreign;
    const handler = createApplicationJobControllerHandler({ runtime, store, definitions: [definition],
      authorization: 'secret', decodeAdmission: async () => caller });
    const response = await handler(request({ action, job: definition.id, reference: run.reference,
      invocation: { admissionEnvelope: 'verified-foreign-principal' } }, 'secret'));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'run_access_denied' });
    const missing = await handler(request({ action, job: definition.id, reference: run.reference }, 'secret'));
    expect(missing.status).toBe(403);
    caller = owner;
    const allowed = await handler(request({ action, job: definition.id, reference: run.reference,
      invocation: { admissionEnvelope: 'verified-original-principal' } }, 'secret'));
    expect(allowed.status).toBe(200);
  });

  test('returns a stable HTTP conflict for a foreign retained-job collision', async () => {
    const runtime = createDeterministicApplicationJobRuntime();
    const definition = { id: 'numbers.double.v1', contract: { input: Input, output: Output }, options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }) };
    const owner = admission();
    const run = await createApplicationJobBinding(definition, runtime).start({ value: 4 }, { admission: owner, idempotencyKey: 'shared-key' });
    await run.result();
    const foreign = { ...owner, principal: { ...owner.principal, id: 'foreign', identity: { ...owner.principal.identity, id: 'foreign', subject: 'foreign' } } };
    const handler = createApplicationJobControllerHandler({ runtime, store: memoryStore(async () => undefined),
      definitions: [definition], authorization: 'secret', decodeAdmission: async () => foreign });
    const response = await handler(request({ action: 'start', job: definition.id, input: { value: 4 },
      invocation: { admissionEnvelope: 'foreign', idempotencyKey: 'shared-key' } }, 'secret'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'JOB_IDEMPOTENCY_CONFLICT' });
  });

  test('rejects client-authored admission and admits only verified envelopes', async () => {
    const runtime = createDeterministicApplicationJobRuntime({ id: () => 'verified-run' });
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const decoded: string[] = [];
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      decodeAdmission: async envelope => {
        decoded.push(envelope);
        return admission();
      },
    });
    const raw = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
      invocation: { admission: admission() },
    }, 'secret'));
    expect(raw.status).toBe(400);
    expect(await raw.json()).toEqual({ error: 'raw_admission_rejected' });

    const verified = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
      invocation: { admissionEnvelope: 'signed-admission' },
    }, 'secret'));
    expect(verified.status).toBe(200);
    expect(decoded).toEqual(['signed-admission']);
  });

  test('reports only bounded error classification and preserves the fail-closed response', async () => {
    const diagnostic: unknown[] = [];
    const secret = 'postgresql://operator:secret-password@database/application';
    const failure = Object.assign(new Error(secret), {
      name: 'KubernetesApplicationJobDispatchError',
      code: 'JOB_KUBERNETES_DISPATCH_FAILED',
    });
    const runtime = createDeterministicApplicationJobRuntime();
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    runtime.start = async () => { throw failure; };
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      onRequestError(value) {
        diagnostic.push(value);
        throw new Error('observer failure');
      },
    });

    const response = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
    }, 'secret'));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'request_failed' });
    expect(diagnostic).toEqual([{
      event: 'archimancy.jobController.requestFailed',
      code: 'request_failed',
      causeName: 'KubernetesApplicationJobDispatchError',
      causeCode: 'JOB_KUBERNETES_DISPATCH_FAILED',
    }]);
    expect(JSON.stringify(diagnostic)).not.toContain(secret);
  });

  test('does not evaluate a throwing provider code accessor while reporting failure', async () => {
    const diagnostic: unknown[] = [];
    const failure = new Error('provider failed');
    Object.defineProperty(failure, 'code', {
      get() {
        throw new Error('throwing code accessor');
      },
    });
    const runtime = createDeterministicApplicationJobRuntime();
    runtime.start = async () => { throw failure; };
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      onRequestError: value => diagnostic.push(value),
    });

    const response = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
    }, 'secret'));

    expect(await response.json()).toEqual({ error: 'request_failed' });
    expect(diagnostic).toEqual([{
      event: 'archimancy.jobController.requestFailed',
      code: 'request_failed',
      causeName: 'Error',
    }]);
  });

  test('does not let a throwing provider name accessor replace the fail-closed response', async () => {
    const diagnostic: unknown[] = [];
    const failure = new Error('provider failed');
    Object.defineProperty(failure, 'name', {
      get() {
        throw new Error('throwing name accessor');
      },
    });
    const runtime = createDeterministicApplicationJobRuntime();
    runtime.start = async () => { throw failure; };
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      onRequestError: value => diagnostic.push(value),
    });

    const response = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
    }, 'secret'));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'request_failed' });
    expect(diagnostic).toEqual([{
      event: 'archimancy.jobController.requestFailed',
      code: 'request_failed',
      causeName: 'Error',
    }]);
  });

  test('reads and validates a provider name accessor exactly once', async () => {
    const diagnostic: unknown[] = [];
    const failure = new Error('provider failed');
    let nameReads = 0;
    Object.defineProperty(failure, 'name', {
      get() {
        nameReads += 1;
        return nameReads === 1
          ? 'KubernetesApplicationJobDispatchError'
          : 'postgresql://operator:secret-password@database/application';
      },
    });
    const runtime = createDeterministicApplicationJobRuntime();
    runtime.start = async () => { throw failure; };
    const definition = {
      id: 'numbers.double.v1',
      contract: { input: Input, output: Output },
      options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    };
    const handler = createApplicationJobControllerHandler({
      runtime,
      store: memoryStore(async () => undefined),
      definitions: [definition],
      authorization: 'secret',
      onRequestError: value => diagnostic.push(value),
    });

    const response = await handler(request({
      action: 'start',
      job: definition.id,
      input: { value: 2 },
    }, 'secret'));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'request_failed' });
    expect(nameReads).toBe(1);
    expect(diagnostic).toEqual([{
      event: 'archimancy.jobController.requestFailed',
      code: 'request_failed',
      causeName: 'KubernetesApplicationJobDispatchError',
    }]);
    expect(JSON.stringify(diagnostic)).not.toContain('secret-password');
  });
});

function bodyBudgetController(maximumRequestBytes: number) {
  let calls = 0;
  const runtime = createDeterministicApplicationJobRuntime();
  runtime.start = async () => { calls++; throw new Error('Unexpected neutral runtime entry.'); };
  const handle = createApplicationJobControllerHandler({ runtime, definitions: [], maximumRequestBytes, authorization: 'body-test',
    store: memoryStore(async () => { calls++; return undefined; }),
    decodeAdmission: async () => { calls++; throw new Error('Unexpected neutral admission entry.'); } });
  return { handle, calls: () => calls };
}

function streamRequest(body: ReadableStream<Uint8Array>, signal?: AbortSignal): Request {
  const init = { method: 'POST', body, duplex: 'half', headers: { authorization: 'Bearer body-test' }, ...(signal ? { signal } : {}) };
  return new Request('http://controller/jobs', init);
}

function request(body: Record<string, unknown>, token?: string): Request {
  return new Request('http://controller/jobs', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      apiVersion: 'archimancy.jobControllerRequest/v1alpha1',
      ...body,
    }),
  });
}

function memoryStore(
  read: (runId: string) => Promise<ApplicationJobStoredRun | undefined>,
): ApplicationJobStore {
  return {
    protocol: 'archimancy.jobStore/v1alpha1',
    admit: unsupported,
    claim: unsupported,
    heartbeat: unsupported,
    recordProgress: unsupported,
    retry: unsupported,
    cancel: unsupported,
    terminalize: unsupported,
    beginProviderDispatch: unsupported,
    recordProviderExecution: unsupported,
    recordProviderCleanup: unsupported,
    completeProviderCleanup: unsupported,
    recoveryCandidates: unsupported,
    recoverCancellation: unsupported,
    recoverAttempt: unsupported,
    read,
    purge: unsupported,
  } as ApplicationJobStore;
}

async function unsupported(): Promise<never> {
  throw new Error('unsupported');
}

function admission(): ApplicationJobStoredRun['admission'] {
  return {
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
}
