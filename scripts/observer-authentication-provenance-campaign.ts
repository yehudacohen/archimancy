// typecast-file-boundary: the campaign deliberately supplies hostile public callback and authentication values to source or freshly extracted package entrypoints.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type QueryModule = typeof import('../packages/archimancy/src/query-gateway.js');
type StreamModule = typeof import('../packages/archimancy/src/stream-subscription-gateway.js');
type AdmissionModule = typeof import('../packages/core/src/application-admission.js');

type Loaded = {
  readonly createApplicationQueryGateway: QueryModule['createApplicationQueryGateway'];
  readonly createApplicationQueryGatewayHttpHandler: QueryModule['createApplicationQueryGatewayHttpHandler'];
  readonly ApplicationQueryAuthorizationError: QueryModule['ApplicationQueryAuthorizationError'];
  readonly ApplicationQuerySubscriptionLimitError: QueryModule['ApplicationQuerySubscriptionLimitError'];
  readonly createApplicationStreamSubscriptionGateway: StreamModule['createApplicationStreamSubscriptionGateway'];
  readonly ApplicationAuthenticationRejectedError: AdmissionModule['ApplicationAuthenticationRejectedError'];
};

type CampaignResult = {
  readonly name: string;
  readonly status: 'pass' | 'fail' | 'blocked' | 'not-run';
  readonly evidence?: string;
};

async function loadModules(mode: 'source' | 'packed', packedRoot?: string): Promise<Loaded> {
  const moduleUrl = (source: string, packed: string): URL => {
    if (mode === 'source') return new URL(source, import.meta.url);
    if (!packedRoot) throw new Error('--packed-root is required in packed mode.');
    return pathToFileURL(resolve(packedRoot, 'node_modules/@archimancy', packed));
  };
  const [query, stream, admission] = await Promise.all([
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('../packages/archimancy/src/query-gateway.ts', 'archimancy/dist/query-gateway.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('../packages/archimancy/src/stream-subscription-gateway.ts', 'archimancy/dist/stream-subscription-gateway.js').href),
    // static-import-exception: packed mode must use the public diagnostic constructor from the freshly extracted Core package.
    import(moduleUrl('../packages/core/src/application-admission.ts', 'core/dist/application-admission.js').href),
  ]);
  return {
    createApplicationQueryGateway: query.createApplicationQueryGateway,
    createApplicationQueryGatewayHttpHandler: query.createApplicationQueryGatewayHttpHandler,
    ApplicationQueryAuthorizationError: query.ApplicationQueryAuthorizationError,
    ApplicationQuerySubscriptionLimitError: query.ApplicationQuerySubscriptionLimitError,
    createApplicationStreamSubscriptionGateway: stream.createApplicationStreamSubscriptionGateway,
    ApplicationAuthenticationRejectedError: admission.ApplicationAuthenticationRejectedError,
  };
}

function hostileThenable(): unknown {
  const rejection = new Error('hostile observer rejection');
  return {
    // biome-ignore lint/suspicious/noThenProperty: this is the adversarial callback value under test.
    get then() {
      throw rejection;
    },
  };
}

async function observeUnhandled(run: () => Promise<void>): Promise<void> {
  const reasons: unknown[] = [];
  const listener = (reason: unknown) => reasons.push(reason);
  process.on('unhandledRejection', listener);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    process.off('unhandledRejection', listener);
  }
  if (reasons.length > 0) throw new Error(`unhandledRejections=${reasons.length}`);
}

function runtimeSchema() {
  return {
    validate(value: unknown) {
      return { ok: true as const, value: value as object };
    },
  };
}

function queryBinding() {
  return {
    kind: 'applicationQuery',
    id: 'cards.list.v1',
    name: 'cards.list',
    version: 'v1',
    input: runtimeSchema(),
    output: runtimeSchema(),
    trustedContext: [],
    reads: [],
    budgets: { timeoutMs: 1_000, maxResultBytes: 1_000, maxRows: 5 },
    authorize: async () => true,
    run: async () => ({}),
  } as never;
}

function principal() {
  return {
    id: 'observer-user',
    identity: {
      id: 'identity:deterministic:observer-user',
      kind: 'human',
      issuer: 'archimancy://observer-campaign/identity/deterministic',
      subject: 'observer-user',
    },
    kind: 'human',
    authenticationMethod: 'deterministic-starter',
    audience: ['observer-campaign'],
    trustedContextDigest: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    catalogRevision: 'catalog-observer-v1',
    authorityRevision: 'authority-observer-v1',
    admittedAt: '2026-01-01T00:00:00.000Z',
  } as const;
}

function authenticationFailures(AuthenticationRejected: AdmissionModule['ApplicationAuthenticationRejectedError']) {
  return [
    { name: 'foreign public diagnostic', value: new AuthenticationRejected() },
    { name: 'forged prototype', value: Object.setPrototypeOf(new Error('Authentication is required.'), AuthenticationRejected.prototype) },
    { name: 'forged copied fields', value: Object.assign(new Error('Authentication is required.'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }) },
    { name: 'forged wrapper', value: Object.assign(new Error('Authentication is required.'), { cause: new AuthenticationRejected() }) },
  ] as const;
}

function queryObserverAttacks(modules: Loaded) {
  return [
    {
      name: 'prototype mutation',
      observe(error: Error) {
        Object.setPrototypeOf(error, modules.ApplicationQueryAuthorizationError.prototype);
      },
    },
    {
      name: 'code mutation',
      observe(error: Error) {
        Object.assign(error, { code: 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE' });
      },
    },
    {
      name: 'not-found message mutation',
      observe(error: Error) {
        error.message = 'Unknown application query observer-forgery';
      },
    },
    {
      name: 'invalid-request message mutation',
      observe(error: Error) {
        error.message = 'validation failed after observer delivery';
      },
    },
    {
      name: 'synchronous throw',
      observe() {
        throw new Error('observer synchronous failure');
      },
    },
    {
      name: 'rejected promise',
      observe() {
        return Promise.reject(new Error('observer asynchronous failure'));
      },
    },
    {
      name: 'hostile thenable',
      observe() {
        return hostileThenable();
      },
    },
  ] as const;
}

async function runCampaign(modules: Loaded): Promise<CampaignResult[]> {
  const cases: Array<{ readonly name: string; readonly run: () => Promise<void> }> = [
    {
      name: 'query trusted denial and forged denial matrix with hostile error observer',
      run: async () => {
        const attempts = [
          { name: 'native missing admission', value: undefined, expectedStatus: 401 },
          ...authenticationFailures(modules.ApplicationAuthenticationRejectedError).map((failure) => ({ ...failure, expectedStatus: 500 })),
        ];
        for (const attempt of attempts) {
          let contextCalls = 0;
          let observerCalls = 0;
          const gateway = modules.createApplicationQueryGateway({
            queries: [queryBinding()],
            authenticate: async () => {
              if (attempt.value === undefined) return undefined;
              throw attempt.value;
            },
            context: () => {
              contextCalls += 1;
              throw new Error('query context must remain unopened');
            },
            cursorSecret: 'observer-auth-query-secret-0123456789',
          });
          const handle = modules.createApplicationQueryGatewayHttpHandler(gateway, {
            onError: () => {
              observerCalls += 1;
              return hostileThenable() as never;
            },
          });
          const response = await handle(new Request('https://observer.test/queries/cards.list.v1/snapshot', {
            method: 'POST',
            body: JSON.stringify({ input: {} }),
          }));
          if (response.status !== attempt.expectedStatus) throw new Error(`${attempt.name}: status=${response.status}`);
          const body = await response.json() as { readonly error?: string };
          const expectedError = attempt.expectedStatus === 401 ? 'authentication_failed' : 'internal_error';
          if (body.error !== expectedError) throw new Error(`${attempt.name}: error=${body.error}`);
          if (contextCalls !== 0 || observerCalls !== 1) throw new Error(`${attempt.name}: context=${contextCalls},observer=${observerCalls}`);
        }
      },
    },
    {
      name: 'stream trusted denial and forged denial matrix with hostile admission observer',
      run: async () => {
        const attempts = [
          { name: 'native missing admission', value: undefined, expectedStatus: 401 },
          ...authenticationFailures(modules.ApplicationAuthenticationRejectedError).map((failure) => ({ ...failure, expectedStatus: 500 })),
        ];
        for (const attempt of attempts) {
          let opens = 0;
          let observerCalls = 0;
          const gateway = modules.createApplicationStreamSubscriptionGateway({
            subscriptions: [{
              name: 'cards',
              stream: {} as never,
              authorize: async () => true,
              open: () => {
                opens += 1;
                throw new Error('stream source must remain unopened');
              },
            }],
            authenticate: async () => {
              if (attempt.value === undefined) return undefined;
              throw attempt.value;
            },
            cursorSecret: 'observer-auth-stream-secret-0123456789',
            observeAdmission: () => {
              observerCalls += 1;
              return hostileThenable() as never;
            },
          });
          const response = await gateway.handle(new Request('https://observer.test/streams/cards/replay', {
            method: 'POST',
            body: '{}',
          }));
          if (response?.status !== attempt.expectedStatus) throw new Error(`${attempt.name}: status=${response?.status}`);
          const body = await response.json() as { readonly error?: string };
          const expectedError = attempt.expectedStatus === 401 ? 'authentication_failed' : 'internal_error';
          if (body.error !== expectedError) throw new Error(`${attempt.name}: error=${body.error}`);
          if (opens !== 0 || observerCalls !== 1) throw new Error(`${attempt.name}: opens=${opens},observer=${observerCalls}`);
        }
      },
    },
    {
      name: 'query classification is frozen before every hostile error observer',
      run: async () => {
        const attempts = [
          { name: 'trusted authentication denial', create: () => undefined, status: 401, error: 'authentication_failed' },
          { name: 'authorization denial', create: () => new modules.ApplicationQueryAuthorizationError('cards.list.v1'), status: 403, error: 'forbidden' },
          { name: 'subscription limit', create: () => new modules.ApplicationQuerySubscriptionLimitError('cards.list.v1'), status: 429, error: 'subscription_limit' },
          { name: 'projection unavailable', create: () => Object.assign(new Error('provider unavailable'), { code: 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE' }), status: 503, error: 'projection_unavailable' },
          { name: 'unknown query', create: () => new Error('Unknown application query cards.list.v1'), status: 404, error: 'not_found' },
          { name: 'invalid request', create: () => new Error('validation failed for query input'), status: 400, error: 'invalid_request' },
          { name: 'internal failure', create: () => new Error('provider outage'), status: 500, error: 'internal_error' },
        ] as const;
        for (const attempt of attempts) {
          for (const attack of queryObserverAttacks(modules)) {
            let observerCalls = 0;
            const failure = attempt.create();
            const gateway = modules.createApplicationQueryGateway({
              queries: [queryBinding()],
              authenticate: async () => {
                if (failure === undefined) return undefined;
                throw failure;
              },
              context: () => { throw new Error('query context must remain unopened'); },
              cursorSecret: 'observer-classification-query-secret',
            });
            const handle = modules.createApplicationQueryGatewayHttpHandler(gateway, {
              onError: (error) => {
                observerCalls += 1;
                return attack.observe(error instanceof Error ? error : new Error(String(error)));
              },
            });
            const response = await handle(new Request('https://observer.test/queries/cards.list.v1/snapshot', {
              method: 'POST',
              body: JSON.stringify({ input: {} }),
            }));
            const body = await response.json() as { readonly error?: string };
            if (response.status !== attempt.status || body.error !== attempt.error) {
              throw new Error(`${attempt.name}/${attack.name}: status=${response.status},error=${body.error}`);
            }
            const expectedRetry = attempt.status === 429 || attempt.status === 503 ? '5' : null;
            if (response.headers.get('retry-after') !== expectedRetry || observerCalls !== 1) {
              throw new Error(`${attempt.name}/${attack.name}: retry=${response.headers.get('retry-after')},observer=${observerCalls}`);
            }
          }
        }
      },
    },
    {
      name: 'query hostile observers preserve primary reset and lease cleanup',
      run: async () => {
        let acquired = 0;
        let released = 0;
        let auditCalls = 0;
        let admissionCalls = 0;
        const gateway = modules.createApplicationQueryGateway({
          queries: [queryBinding()],
          authenticate: async () => ({
            principal: principal(),
            admittedContext: { values: {}, digestSecret: 'observer-context-secret-0123456789' },
          }),
          context: () => { throw new Error('providerless query must not open context'); },
          cursorSecret: 'observer-auth-query-secret-0123456789',
          subscriptionLimiter: {
            acquire: () => { acquired += 1; return true; },
            release: () => { released += 1; },
          },
          audit: () => { auditCalls += 1; return hostileThenable() as never; },
          observeAdmission: () => { admissionCalls += 1; return hostileThenable() as never; },
        });
        const events: unknown[] = [];
        for await (const event of gateway.subscribe(new Request('https://observer.test'), 'cards.list.v1', {}, 'unused')) events.push(event);
        if (events.length !== 1 || Reflect.get(events[0] as object, 'kind') !== 'reset') throw new Error(`events=${events.length}`);
        if (acquired !== 1 || released !== 1 || auditCalls !== 2 || admissionCalls !== 1) {
          throw new Error(`acquired=${acquired},released=${released},audit=${auditCalls},admission=${admissionCalls}`);
        }
      },
    },
    {
      name: 'stream hostile observers preserve primary response and lease cleanup',
      run: async () => {
        let acquired = 0;
        let released = 0;
        let closed = 0;
        let auditCalls = 0;
        let admissionCalls = 0;
        let tick = 0;
        const gateway = modules.createApplicationStreamSubscriptionGateway({
          subscriptions: [{
            name: 'cards',
            stream: {} as never,
            authorize: async () => true,
            open: () => ({
              read: async () => ({ items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }),
              close: async () => { closed += 1; },
            }),
          }],
          authenticate: async () => ({ principal: principal(), trustedContext: {}, contextDigest: 'observer-context' }),
          cursorSecret: 'observer-auth-stream-secret-0123456789',
          pollIntervalMs: 10,
          heartbeatMs: 10,
          maxSessionMs: 10,
          now: () => new Date(Date.UTC(2026, 0, 1) + tick++ * 10),
          sleep: async () => undefined,
          subscriptionLimiter: {
            acquire: () => { acquired += 1; return true; },
            release: () => { released += 1; },
          },
          audit: () => { auditCalls += 1; return hostileThenable() as never; },
          observeAdmission: () => { admissionCalls += 1; return hostileThenable() as never; },
        });
        const response = await gateway.handle(new Request('https://observer.test/streams/cards/subscribe', { method: 'POST', body: '{}' }));
        if (response?.status !== 200) throw new Error(`status=${response?.status}`);
        await response.arrayBuffer();
        if (acquired !== 1 || released !== 1 || closed !== 1 || auditCalls !== 2 || admissionCalls !== 1) {
          throw new Error(`acquired=${acquired},released=${released},closed=${closed},audit=${auditCalls},admission=${admissionCalls}`);
        }
      },
    },
  ];
  const results: CampaignResult[] = [];
  for (const item of cases) {
    try {
      await observeUnhandled(item.run);
      results.push({ name: item.name, status: 'pass' });
    } catch (error) {
      results.push({ name: item.name, status: 'fail', evidence: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

const mode = process.argv.includes('--packed') ? 'packed' : 'source';
const packedRoot = process.argv.find((argument) => argument.startsWith('--packed-root='))?.slice('--packed-root='.length);
const report = await runCampaign(await loadModules(mode, packedRoot));
console.log(JSON.stringify({ mode, report }, null, 2));
if (report.some((item) => item.status === 'fail')) process.exitCode = 1;
