// typecast-file-boundary: Task-query HTTP payloads are validated against signed admission and declared schemas before generic conversion.
import {
  type ApplicationQueryOperation,
  type ApplicationQuerySnapshot,
  createApplicationQueryOperation,
  queryInputKey,
} from '@archimancy/client';
import {
  type ApplicationAdmissionContextV1,
  type ApplicationAdmittedPrincipal,
  type ApplicationIdentityReference,
  type ApplicationRequestAdmission,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
  canonicalJsonV1Value,
  createApplicationAdmissionContextV1,
  type JsonObject,
  readBoundedResponseText,
  validateApplicationAdmissionContextV1WithoutReceipt,
  withApplicationAdmissionExecutionV1,
  withApplicationAdmissionTraceV1,
} from '@archimancy/core';
import { nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import {
  createRollingSignedEnvelopeCodec,
  signedEnvelopeUtf8Key,
  staticSignedEnvelopeKeyProvider,
} from '@archimancy/runtime/signed-envelope';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import { observeApplicationRuntimeIntegrityEnvelope } from './application-telemetry-runtime.js';
import type { ApplicationTaskServicePrincipal } from './application-workflows.js';

const protocol = 'archimancy.task-query/v1alpha1';
const maximumTokenLifetimeMs = 60_000;
const maximumTokenBytes = 32 * 1_024;
const maximumEncodedTokenBytes = 64 * 1_024;
const tokenPurpose = 'archimancy.task-query-admission/v1';

export interface ApplicationTaskQueryRuntimeContract {
  /** The view's public query id, which its gateway serves. */
  readonly id: string;
  /** The view's operation identity, which the bound handle carries as its operation contract. */
  readonly model: string;
  readonly name: string;
  readonly version: string;
  readonly audience: string;
  readonly endpoint: string;
  readonly inputSchema: JsonObject;
  readonly outputSchema: JsonObject;
  readonly timeoutMs: number;
  readonly maxResultBytes: number;
  readonly authority?: string;
}

export interface ApplicationTaskQueryRuntime {
  /**
   * Binds each declared alias to a view handle with the public view contract: calling it returns an invocation
   * that the caller snapshots, preloads or awaits. Every read is a snapshot from the view's gateway, admitted for
   * the task's service principal, and is abandoned when `metadata.signal` (the task's own cancellation) aborts.
   */
  bind(
    aliases: Readonly<Record<string, string>>,
    principal: ApplicationTaskServicePrincipal | undefined,
    metadata?: {
      readonly correlationId?: string;
      readonly causationId?: string;
      readonly traceparent?: string;
      readonly signal?: AbortSignal;
    },
  ): Readonly<Record<string, ApplicationQueryOperation<object | undefined, unknown>>>;
}

/**
 * Identifies a declared task query whose own execution budget expired.
 *
 * Keeping this distinct from a caller cancellation prevents an internal view
 * dependency from being misreported as an inference-provider timeout by an
 * agent or workflow that consumes the query.
 */
export class ApplicationTaskQueryTimeoutError extends Error {
  readonly code = 'ARCHIMANCY_TASK_QUERY_TIMEOUT';

  constructor(
    readonly query: string,
    readonly timeoutMs: number,
    options: ErrorOptions = {},
  ) {
    super(
      `Application task query ${query} exceeded its ${timeoutMs}ms execution budget.`,
      options,
    );
    this.name = 'ApplicationTaskQueryTimeoutError';
  }
}

interface ApplicationTaskQueryToken {
  readonly protocol: typeof protocol;
  readonly audience: string;
  readonly query: string;
  readonly operation: 'snapshot';
  readonly inputBinding?: string;
  /** Legacy unhashed input key accepted on verify during rolling upgrades. */
  readonly inputKey?: string;
  readonly principal: {
    readonly id: string;
    readonly identity?: ApplicationIdentityReference;
    readonly kind?: 'service';
    readonly authenticationMethod?: string;
    readonly roles?: readonly string[];
    readonly attributes?: JsonObject;
  };
  readonly authorizationVersion: string;
  readonly trustedContext: Readonly<Record<string, unknown>>;
  readonly context?: ApplicationAdmissionContextV1;
  readonly expiresAt: number;
}

export function createApplicationTaskQueryRuntime(options: {
  readonly queries: readonly ApplicationTaskQueryRuntimeContract[];
  readonly cursorSecret?: string;
  readonly cursorSecrets?: Readonly<Record<string, string>>;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
}): ApplicationTaskQueryRuntime {
  if (options.cursorSecret === undefined && !options.cursorSecrets) throw new Error('archimancy-task-query-authority-missing');
  if (options.cursorSecret !== undefined) assertSecret(options.cursorSecret);
  const cursorSecrets = new Map(Object.entries(options.cursorSecrets ?? {}));
  for (const secret of cursorSecrets.values()) assertSecret(secret);
  const now = options.now ?? (() => new Date());
  const request = options.fetch ?? globalThis.fetch;
  const queries = new Map(options.queries.map((query) => {
    if (!query.id || !query.model || !query.name || !query.version || !query.audience || !/^https?:\/\//.test(query.endpoint)) throw new Error(`archimancy-task-query-contract-invalid: ${query.id || '<unnamed>'}`);
    if (!Number.isSafeInteger(query.timeoutMs) || query.timeoutMs < 1 || !Number.isSafeInteger(query.maxResultBytes) || query.maxResultBytes < 1) throw new Error(`archimancy-task-query-bounds-invalid: ${query.id}`);
    const cursorSecret = query.authority ? cursorSecrets.get(query.authority) : options.cursorSecret;
    if (!cursorSecret) throw new Error(`archimancy-task-query-authority-unknown: ${query.id}`);
    return [query.id, {
      ...query,
      cursorSecret,
      input: runtimeSchema(query.inputSchema, `${query.id}.input`),
      output: runtimeSchema(query.outputSchema, `${query.id}.output`),
    }] as const;
  }));
  if (queries.size !== options.queries.length) throw new Error('archimancy-task-query-contract-duplicate');
  return {
    bind(aliases, principal, metadata = {}) {
      if (Object.keys(aliases).length === 0) return Object.freeze({});
      const admitted = requiredServicePrincipal(principal);
      return Object.freeze(Object.fromEntries(Object.entries(aliases).map(([alias, queryId]) => {
        const contract = queries.get(queryId);
        if (!contract) throw new Error(`archimancy-task-query-undeclared: ${alias}`);
        const snapshot = async (rawInput: object | undefined): Promise<ApplicationQuerySnapshot<unknown>> => {
          // The handle hands an omitted input on as {}, so a view without inputs needs none.
          const input = validate(contract.input, rawInput, `${contract.id}.input`);
          const timeoutMs = boundedTimeout(contract.timeoutMs);
          const issuedAt = now().getTime();
          const expiresAt = issuedAt + Math.min(timeoutMs + 5_000, maximumTokenLifetimeMs);
          const inputKey = queryInputKey(input);
          const inputBinding = taskQueryInputBinding(contract.cursorSecret, inputKey);
          const inputKeyBytes = Buffer.byteLength(inputKey, 'utf8');
          const context = taskQueryAdmissionContext({
            principal: admitted,
            trustedContext: admitted.trustedContext ?? {},
            secret: contract.cursorSecret,
            audience: contract.audience,
            query: contract.id,
            inputBinding,
            issuedAt,
            expiresAt,
            metadata,
          });
          const token = await encodeToken(contract.cursorSecret, {
            protocol,
            audience: contract.audience,
            query: contract.id,
            operation: 'snapshot',
            inputBinding,
            principal: {
              id: admitted.id,
              ...(admitted.identity ? { identity: admitted.identity } : {}),
              ...(admitted.kind ? { kind: admitted.kind } : {}),
              ...(admitted.authenticationMethod
                ? { authenticationMethod: admitted.authenticationMethod }
                : {}),
              ...(admitted.roles ? { roles: admitted.roles } : {}),
              ...(admitted.attributes ? { attributes: admitted.attributes } : {}),
            },
            authorizationVersion: admitted.authorizationVersion,
            trustedContext: admitted.trustedContext ?? {},
            context,
            expiresAt,
          });
          const timeout = AbortSignal.timeout(timeoutMs);
          const signal = metadata.signal
            ? AbortSignal.any([metadata.signal, timeout])
            : timeout;
          let response: Response;
          let text: string;
          try {
            response = await request(contract.endpoint, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-archimancy-task-query': token,
                ...(metadata.correlationId ? { 'x-archimancy-correlation-id': metadata.correlationId } : {}),
                ...(metadata.causationId ? { 'x-archimancy-causation-id': metadata.causationId } : {}),
                ...(metadata.traceparent ? { traceparent: metadata.traceparent } : {}),
              },
              body: JSON.stringify({ input }),
              signal,
            });
            text = await boundedResponseText(response, contract.maxResultBytes + inputKeyBytes + 64 * 1_024);
          } catch (cause) {
            if (timeout.aborted && !metadata.signal?.aborted) {
              throw new ApplicationTaskQueryTimeoutError(contract.id, timeoutMs, { cause });
            }
            throw cause;
          }
          if (!response.ok) throw new Error(`archimancy-task-query-failed: ${contract.id} returned ${response.status}: ${text.slice(0, 512)}`);
          let body: unknown;
          try { body = JSON.parse(text); }
          catch (cause) { throw new Error(`archimancy-task-query-response-invalid: ${contract.id}`, { cause }); }
          const responseProtocol = body && typeof body === 'object' ? Reflect.get(body, 'protocol') : undefined;
          if (!body || typeof body !== 'object' || (responseProtocol !== 'archimancy.query/v1alpha1' && responseProtocol !== 'query/v1') || Reflect.get(body, 'kind') !== 'snapshot' || Reflect.get(body, 'query') !== contract.id) {
            throw new Error(`archimancy-task-query-response-invalid: ${contract.id}`);
          }
          // typecast: the gateway's snapshot envelope was checked above; its value is validated against the view's output schema.
          return { ...(body as ApplicationQuerySnapshot<unknown>), value: validate(contract.output, Reflect.get(body, 'value'), `${contract.id}.output`) };
        };
        return [alias, createApplicationQueryOperation<object | undefined, unknown>({
          apiVersion: 'archimancy.operation/v1alpha1',
          kind: 'applicationOperation',
          id: contract.id,
          model: contract.model,
          name: contract.name,
          operation: 'query',
          transport: 'query',
          version: contract.version,
        }, { snapshot: (_operation, input) => snapshot(input) })];
      })));
    },
  };
}

/** Verifies the compiler-owned service principal before application authentication runs. */
export async function verifyApplicationTaskQueryAdmission(options: {
  readonly request: Request;
  readonly cursorSecret: string;
  readonly audience: string;
  readonly query: string;
  readonly input: unknown;
  readonly now?: Date;
}): Promise<ApplicationRequestAdmission | undefined> {
  assertSecret(options.cursorSecret);
  const encoded = options.request.headers.get('x-archimancy-task-query');
  if (!encoded) return undefined;
  const timestamp = (options.now ?? new Date()).getTime();
  const token = await decodeToken(options.cursorSecret, encoded, timestamp);
  const expectedInputKey = queryInputKey(options.input);
  const expectedInputBinding = taskQueryInputBinding(options.cursorSecret, expectedInputKey);
  const inputMatches = token !== undefined
    && (token.inputBinding !== undefined || token.inputKey !== undefined)
    && (token.inputBinding === undefined || token.inputBinding === expectedInputBinding)
    && (token.inputKey === undefined || token.inputKey === expectedInputKey);
  if (!token || token.audience !== options.audience || token.query !== options.query || token.operation !== 'snapshot' || !inputMatches || token.expiresAt <= timestamp || token.expiresAt > timestamp + maximumTokenLifetimeMs) return undefined;
  try {
    if (!new URL(options.request.url).pathname.endsWith('/snapshot')) return undefined;
  } catch {
    return undefined;
  }
  if (!token.principal.id || !token.authorizationVersion) return undefined;
  let context: ApplicationAdmissionContextV1;
  try {
    context = token.context
      ? validateApplicationAdmissionContextV1WithoutReceipt(token.context, { now: timestamp })
      : legacyTaskQueryAdmissionContext(token, options.cursorSecret);
  } catch {
    return undefined;
  }
  const admittedAt = Date.parse(context.principal.admittedAt);
  if (!Number.isFinite(admittedAt)) return undefined;
  const expectedPrincipal = taskQueryPrincipal({
    principal: {
      ...token.principal,
      authorizationVersion: token.authorizationVersion,
      trustedContext: token.trustedContext as JsonObject,
    },
    trustedContext: token.trustedContext as JsonObject,
    secret: options.cursorSecret,
    audience: token.audience,
    issuedAt: admittedAt,
    expiresAt: token.expiresAt,
  });
  const deliveryInputRef = token.inputBinding ?? token.inputKey ?? '';
  const expectedDeliveryId = `task-query:${token.query}:${deliveryInputRef}:${admittedAt}`;
  if (
    canonicalJsonV1String(context.principal) !== canonicalJsonV1String(expectedPrincipal)
    || context.authorityRevision !== token.authorizationVersion
    || canonicalJsonV1String(context.trustedContext.values)
      !== canonicalJsonV1String(token.trustedContext)
    || context.operation.id !== taskQueryOperationId(token.query)
    || context.operation.transport !== 'workflow'
    || context.deadline !== new Date(token.expiresAt).toISOString()
    || (token.context !== undefined && (
      context.delivery?.id !== expectedDeliveryId
      || context.delivery.source !== 'archimancy://workflow/task-query'
    ))
  ) return undefined;
  return {
    principal: context.principal,
    trustedContext: context.trustedContext.values,
  };
}

function taskQueryAdmissionContext(input: {
  readonly principal: ApplicationTaskQueryServicePrincipal;
  readonly trustedContext: JsonObject;
  readonly secret: string;
  readonly audience: string;
  readonly query: string;
  readonly inputBinding: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly metadata: {
    readonly correlationId?: string;
    readonly causationId?: string;
    readonly traceparent?: string;
  };
}): ApplicationAdmissionContextV1 {
  const principal = taskQueryPrincipal(input);
  const deliveryId = `task-query:${input.query}:${input.inputBinding}:${input.issuedAt}`;
  const base = createApplicationAdmissionContextV1({
    admission: { principal, trustedContext: input.trustedContext },
    operation: { id: taskQueryOperationId(input.query), transport: 'workflow' },
    correlationId: input.metadata.correlationId ?? deliveryId,
  });
  const traced = input.metadata.traceparent
    ? withApplicationAdmissionTraceV1(base, {
        traceparent: input.metadata.traceparent,
      })
    : base;
  return withApplicationAdmissionExecutionV1(traced, {
    ...(input.metadata.causationId
      ? { causationId: input.metadata.causationId }
      : {}),
    deadline: new Date(input.expiresAt).toISOString(),
    delivery: {
      id: deliveryId,
      source: 'archimancy://workflow/task-query',
    },
  });
}

function legacyTaskQueryAdmissionContext(
  token: ApplicationTaskQueryToken,
  secret: string,
): ApplicationAdmissionContextV1 {
  const principal = taskQueryPrincipal({
    principal: {
      ...token.principal,
      authorizationVersion: token.authorizationVersion,
      trustedContext: token.trustedContext as JsonObject,
    },
    trustedContext: token.trustedContext as JsonObject,
    secret,
    audience: token.audience,
    issuedAt: token.expiresAt - maximumTokenLifetimeMs,
    expiresAt: token.expiresAt,
  });
  const legacyInputRef = token.inputBinding ?? token.inputKey ?? '';
  return withApplicationAdmissionExecutionV1(
    createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: token.trustedContext as JsonObject },
      operation: { id: taskQueryOperationId(token.query), transport: 'workflow' },
      correlationId: `legacy-task-query:${token.query}:${legacyInputRef}`,
    }),
    {
      deadline: new Date(token.expiresAt).toISOString(),
      delivery: {
        id: `legacy-task-query:${token.query}:${legacyInputRef}`,
        source: 'archimancy://workflow/task-query/legacy',
      },
    },
  );
}

function taskQueryPrincipal(input: {
  readonly principal: ApplicationTaskQueryServicePrincipal;
  readonly trustedContext: JsonObject;
  readonly secret: string;
  readonly audience: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}): ApplicationAdmittedPrincipal {
  const contextDigest = `sha256:${nodeKeyedDigestHex({
    key: input.secret,
    purpose: 'archimancy.task-query-trusted-context/v1',
    value: canonicalJsonV1String(input.trustedContext),
  })}`;
  return {
    id: input.principal.id,
    identity: input.principal.identity ?? {
      id: `identity:task-query:service:${input.principal.id}`,
      kind: 'service',
      issuer: 'archimancy://task-query',
      subject: input.principal.id,
    },
    kind: 'service',
    authenticationMethod: input.principal.authenticationMethod ?? 'workload-identity',
    audience: [input.audience],
    trustedContextDigest: contextDigest,
    catalogRevision: input.principal.authorizationVersion,
    authorityRevision: input.principal.authorizationVersion,
    admittedAt: new Date(input.issuedAt).toISOString(),
    expiresAt: new Date(input.expiresAt).toISOString(),
    ...(input.principal.roles ? { roles: input.principal.roles } : {}),
    ...(input.principal.attributes ? { attributes: input.principal.attributes } : {}),
  };
}

function taskQueryOperationId(query: string): string {
  return `archimancy://queries/${encodeURIComponent(query)}/snapshot`;
}

async function encodeToken(
  secret: string,
  token: ApplicationTaskQueryToken,
): Promise<string> {
  const payload = canonicalJsonV1Value(
    token,
    canonicalJsonCompatibleV1Policy,
  );
  if (new TextEncoder().encode(canonicalJsonV1String(payload)).byteLength > maximumTokenBytes) {
    throw new Error('archimancy-task-query-principal-too-large');
  }
  const issuedAt = token.context
    ? Date.parse(token.context.principal.admittedAt)
    : token.expiresAt - maximumTokenLifetimeMs;
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) {
    throw new Error('archimancy-task-query-admission-time-invalid');
  }
  return taskQueryTokenCodec(secret, issuedAt).sign(token, {
    issuedAt,
    expiresAt: token.expiresAt,
  });
}

async function decodeToken(
  secret: string,
  encoded: string,
  now: number,
): Promise<ApplicationTaskQueryToken | undefined> {
  try {
    return await taskQueryTokenCodec(secret, now).verify(encoded);
  } catch {
    return undefined;
  }
}

function taskQueryTokenCodec(secret: string, now: number) {
  const key = signedEnvelopeUtf8Key(secret);
  return createRollingSignedEnvelopeCodec<ApplicationTaskQueryToken, ApplicationTaskQueryToken>({
    purpose: tokenPurpose,
    keys: staticSignedEnvelopeKeyProvider({
      current: { id: 'task-query-current', key },
    }),
    now: () => now,
    maximumLifetimeMs: maximumTokenLifetimeMs,
    maximumEncodedBytes: maximumEncodedTokenBytes,
    validatePayload(value) {
      return validateTaskQueryToken(value);
    },
    observe: observeApplicationRuntimeIntegrityEnvelope,
    writer: 'legacy',
    legacy: {
      key,
      validatePayload: validateTaskQueryToken,
      toCurrent: (payload) => payload,
      fromCurrent: (payload) => canonicalJsonV1Value(
        payload,
        canonicalJsonCompatibleV1Policy,
      ),
    },
  });
}

function validateTaskQueryToken(value: unknown): ApplicationTaskQueryToken {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'protocol') !== protocol) {
    throw new TypeError('Task query token protocol is invalid.');
  }
  const principal = Reflect.get(value, 'principal');
  const trustedContext = Reflect.get(value, 'trustedContext');
  if (!principal || typeof principal !== 'object' || typeof Reflect.get(principal, 'id') !== 'string' || !trustedContext || typeof trustedContext !== 'object' || Array.isArray(trustedContext)) throw new TypeError('Task query token principal is invalid.');
  const identity = Reflect.get(principal, 'identity');
  if (identity !== undefined && (
    !identity
    || typeof identity !== 'object'
    || typeof Reflect.get(identity, 'id') !== 'string'
    || typeof Reflect.get(identity, 'kind') !== 'string'
    || typeof Reflect.get(identity, 'issuer') !== 'string'
    || typeof Reflect.get(identity, 'subject') !== 'string'
  )) throw new TypeError('Task query token identity is invalid.');
  const principalKind = Reflect.get(principal, 'kind');
  if (principalKind !== undefined && principalKind !== 'service') throw new TypeError('Task query token principal kind is invalid.');
  if (identity !== undefined && Reflect.get(identity, 'kind') !== 'service') throw new TypeError('Task query token identity must be a service identity.');
  const authenticationMethod = Reflect.get(principal, 'authenticationMethod');
  if (authenticationMethod !== undefined && typeof authenticationMethod !== 'string') throw new TypeError('Task query token authentication method is invalid.');
  const inputBinding = Reflect.get(value, 'inputBinding');
  const legacyInputKey = Reflect.get(value, 'inputKey');
  if (
    typeof Reflect.get(value, 'audience') !== 'string'
    || typeof Reflect.get(value, 'query') !== 'string'
    || Reflect.get(value, 'operation') !== 'snapshot'
    || (inputBinding === undefined && legacyInputKey === undefined)
    || (inputBinding !== undefined && (typeof inputBinding !== 'string' || !/^[0-9a-f]{64}$/u.test(inputBinding)))
    || (legacyInputKey !== undefined && typeof legacyInputKey !== 'string')
    || typeof Reflect.get(value, 'authorizationVersion') !== 'string'
    || typeof Reflect.get(value, 'expiresAt') !== 'number'
  ) {
    throw new TypeError('Task query token contract is invalid.');
  }
  return value as ApplicationTaskQueryToken;
}

function taskQueryInputBinding(secret: string, inputKey: string): string {
  return nodeKeyedDigestHex({
    key: secret,
    purpose: 'archimancy.task-query-admission.input/v1',
    value: inputKey,
  });
}

type ApplicationTaskQueryServicePrincipal = Omit<ApplicationTaskServicePrincipal, 'kind'> & {
  readonly kind?: 'service';
};

function requiredServicePrincipal(
  principal: ApplicationTaskServicePrincipal | undefined,
): ApplicationTaskQueryServicePrincipal {
  if (!principal?.id?.trim() || !principal.authorizationVersion?.trim()) throw new Error('archimancy-task-query-principal-invalid');
  if (
    (principal.kind !== undefined && principal.kind !== 'service')
    || (principal.identity !== undefined && principal.identity.kind !== 'service')
  ) throw new Error('archimancy-task-query-principal-not-service');
  return principal as ApplicationTaskQueryServicePrincipal;
}

function validate<T extends object>(schema: ReturnType<typeof normalizeSchema<T>>, value: unknown, label: string): T {
  const result = schema.validate(value as never);
  if (!result.ok) throw createApplicationSchemaValidationFailure(`archimancy-task-query-schema-invalid: ${label}: ${result.error.message}`, result.error);
  return result.value;
}

function runtimeSchema(schema: JsonObject, name: string) {
  return normalizeSchema<object>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: name }, schema }, name);
}

function boundedTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 60_000) throw new Error('archimancy-task-query-timeout-invalid');
  return value;
}

function boundedResponseText(response: Response, maximumBytes: number): Promise<string> {
  return readBoundedResponseText(response, maximumBytes, {
    cancelReason: 'archimancy-task-query-response-too-large',
    createTooLargeError: (bytes) => new Error(`archimancy-task-query-response-too-large: ${bytes}`),
  });
}

function assertSecret(secret: string): void {
  if (secret.length < 32) throw new Error('archimancy-task-query-secret-invalid');
}
