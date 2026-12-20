import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationModelCommandContext, ApplicationModelCommandTarget } from './application-models.js';
import { applicationFrameworkActorAuthenticationMethodPrefix } from './command-principal.js';

/** Framework rejection codes added to every fenced operation. */
export const applicationModelOperationFenceRejections = Object.freeze(['stale-generation', 'generation-exhausted'] as const);
export type ApplicationModelOperationFenceRejection = typeof applicationModelOperationFenceRejections[number];

/** The largest generation a fenced target can reach; one more is `generation-exhausted`. */
export const applicationModelOperationGenerationLimit = 2_147_483_647;

/** Record properties the framework stamps when the record model declares them. */
export const applicationModelOperationStampProperties = Object.freeze({
  requestDigest: 'requestDigest',
  generation: 'generation',
  principal: 'operatedByPrincipalId',
  time: 'operatedAt',
  outcome: 'outcome',
  rejection: 'rejectionCode',
} as const);

/** Serializable configuration for how the framework stamps `requestDigest`. */
export interface ApplicationModelOperationRequestDigestConfig {
  /** Digest encoding: `'prefixed'` (`sha256:<hex>`, default) or `'hex'` (bare 64-char hex). */
  readonly format?: 'prefixed' | 'hex';
  /**
   * Canonical payload hashed:
   * - `'operation-and-request'` (default): `{ operation, request }`
   * - `'request'`: `request`
   * - `{ tagField, tagValue, mode?: 'envelope' | 'spread' }`:
   *   `'envelope'` (default) hashes `{ [tagField]: tagValue, request }`;
   *   `'spread'` hashes `{ [tagField]: tagValue, ...request }`.
   */
  readonly payload?:
    | 'operation-and-request'
    | 'request'
    | { readonly tagField: string; readonly tagValue: string; readonly mode?: 'envelope' | 'spread' };
}

/** Authoring option for `Model.operation(..., { requestDigest })`. */
export type ApplicationModelOperationRequestDigestOption =
  | false
  | 'prefixed'
  | 'hex'
  | ApplicationModelOperationRequestDigestConfig;

/** Closed, serializable operation contract carried into the generated command. */
export interface ApplicationModelOperationContract {
  readonly apiVersion: 'archimancy.modelOperation/v1';
  readonly name: string;
  /** Target model name as a transaction participant. */
  readonly model: string;
  readonly modelIdentity: string;
  /** Record model name; its create is the operation command. */
  readonly record: string;
  readonly recordIdentity: string;
  /** Input properties copied onto the record, besides its identity. */
  readonly input: readonly string[];
  readonly rejections: readonly string[];
  /** Dotted input path of the expected target generation. */
  readonly fence?: readonly string[];
  readonly stamps: Partial<Record<keyof typeof applicationModelOperationStampProperties | 'payload', string>>;
  /** Optional custom digest encoding/envelope; omitted preserves default `sha256:<hex>` over `{ operation, request }`. */
  readonly requestDigest?: ApplicationModelOperationRequestDigestConfig;
}

export interface ApplicationModelOperationTarget<TValue extends object> {
  /** Target identity this operation serializes on. */
  readonly key: string;
  /** Current committed value, or undefined when the target does not exist yet. */
  readonly value: TValue | undefined;
  /** Current generation (0 before the first successful fenced operation). */
  readonly generation: number;
  /**
   * Stages the target write. The framework applies it once, after the handler
   * succeeds, together with the next generation; a rejection discards it.
   */
  update(patch: Partial<TValue>): void;
}

export type ApplicationModelOperationContext<
  TValue extends object,
  TRecord extends object,
  TRejection extends string,
> = Omit<ApplicationModelCommandContext, 'reject'> & {
  /** The operation identity (the record identity and idempotency key). */
  readonly operationId: string;
  /**
   * Opens the operation's one target at `key` inside the operation's
   * transaction. A fenced operation is rejected here with `stale-generation` or
   * `generation-exhausted`. `observe` names record fields that describe the
   * observed target; they are retained whatever the outcome.
   */
  target(
    key: string,
    observe?: (current: TValue | undefined) => Partial<TRecord>,
  ): Promise<ApplicationModelOperationTarget<TValue>>;
  /**
   * Ends the operation with a declared rejection. The rejection is committed
   * as the retained outcome; the staged target write is discarded.
   */
  reject(code: TRejection, fields?: Partial<TRecord>): never;
};

export type ApplicationModelOperationHandler<
  TRequest,
  TValue extends object,
  TRecord extends object,
  TRejection extends string,
> = (
  request: TRequest,
  context: ApplicationModelOperationContext<TValue, TRecord, TRejection>,
) => Partial<TRecord> | Promise<Partial<TRecord>>;

const rejectionMarker = Symbol.for('archimancy.modelOperationRejection');

class ApplicationModelOperationRejection extends Error {
  readonly [rejectionMarker] = true;
  constructor(readonly code: string, readonly fields: Readonly<Record<string, unknown>> | undefined) {
    super(`archimancy-model-operation-rejected: ${code}`);
  }
}

function isOperationRejection(error: unknown): error is ApplicationModelOperationRejection {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, rejectionMarker) === true);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Canonical digest of one operation request; identical requests share it, any change alters it. */
export function applicationModelOperationRequestDigest(
  operation: string,
  request: unknown,
): `sha256:${string}`;
export function applicationModelOperationRequestDigest(
  operation: string,
  request: unknown,
  config: ApplicationModelOperationRequestDigestConfig & { readonly format: 'hex' },
): string;
export function applicationModelOperationRequestDigest(
  operation: string,
  request: unknown,
  config?: ApplicationModelOperationRequestDigestConfig,
): string;
export function applicationModelOperationRequestDigest(
  operation: string,
  request: unknown,
  config?: ApplicationModelOperationRequestDigestConfig,
): string {
  const payload = config?.payload === 'request'
    ? request
    : config?.payload && typeof config.payload === 'object'
      ? config.payload.mode === 'spread' && isPlainObject(request)
        ? { ...request, [config.payload.tagField]: config.payload.tagValue }
        : { [config.payload.tagField]: config.payload.tagValue, request }
      : { operation, request };
  const hex = createHash('sha256').update(canonicalJsonV1String(payload)).digest('hex');
  return config?.format === 'hex' ? hex : `sha256:${hex}`;
}

function inputPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (!current || typeof current !== 'object') return undefined;
    current = Reflect.get(current, segment);
  }
  return current;
}

function principalOf(context: ApplicationModelCommandContext): string | undefined {
  const principal = context.principal;
  if (!principal) return undefined;
  const causal = 'causalPrincipalId' in principal && typeof principal.causalPrincipalId === 'string'
    ? principal.causalPrincipalId : undefined;
  const attributed = principal.kind === 'execution'
    || (principal.kind === 'service' && principal.authenticationMethod.startsWith(applicationFrameworkActorAuthenticationMethodPrefix));
  return attributed && causal ? causal : principal.id;
}

/** @internal Transactional checkpoint registered by command runtimes for `Model.operation` rejection rollback. */
export interface ApplicationModelOperationCheckpoint {
  begin(): Promise<{
    release(): Promise<void>;
    rollback(): Promise<void>;
  }>;
}

const operationCheckpoints = new WeakMap<object, ApplicationModelOperationCheckpoint>();

/** @internal Attaches a transactional savepoint/rollback hook to a command context. */
export function registerApplicationModelOperationCheckpoint(
  context: object,
  checkpoint: ApplicationModelOperationCheckpoint,
): void {
  operationCheckpoints.set(context, checkpoint);
}

/**
 * Runs one declared operation inside its record's create transaction. The
 * generated command calls this through `runApplicationModelBeforeCommit`; the
 * handler is the authored callback.
 */
export async function runApplicationModelOperation(
  contract: ApplicationModelOperationContract,
  record: ApplicationModelCommandTarget<object, object>,
  input: object,
  context: ApplicationModelCommandContext,
  handler: (request: object, context: object) => unknown,
): Promise<void> {
  const operationId = String(Reflect.get(input, contract.recordIdentity) ?? record.identity);
  // An omitted optional input property is absent from the request, not `undefined`:
  // the request digest is canonical JSON, which has no undefined.
  const request = Object.fromEntries(contract.input
    .filter(property => Reflect.get(input, property) !== undefined)
    .map(property => [property, Reflect.get(input, property)]));
  const stamps: Record<string, unknown> = {};
  if (contract.stamps.requestDigest) {
    stamps[contract.stamps.requestDigest] = applicationModelOperationRequestDigest(
      `${contract.model}.${contract.name}`,
      request,
      contract.requestDigest,
    );
  }
  if (contract.stamps.principal) {
    const principalId = principalOf(context);
    if (!principalId) throw new Error(`ARCHIMANCY_MODEL_OPERATION_PRINCIPAL_REQUIRED: ${contract.model}.${contract.name} stamps ${contract.stamps.principal} and needs an admitted principal.`);
    stamps[contract.stamps.principal] = principalId;
  }
  if (contract.stamps.time) stamps[contract.stamps.time] = context.now;
  const participant = context.models[contract.model];
  if (!participant) throw new Error(`ARCHIMANCY_MODEL_OPERATION_TARGET_UNAVAILABLE: ${contract.model} is not a participant of ${contract.record}.create.`);
  let opened: { key: string; exists: boolean; generation: number; staged: Record<string, unknown> | undefined } | undefined;
  let observed: Record<string, unknown> = {};
  const checkpointFactory = operationCheckpoints.get(context);
  const bufferedEffects: Array<() => void> = [];
  const operationContext = Object.create(context, {
    operationId: { value: operationId, enumerable: true },
    target: {
      enumerable: true,
      value: async (key: unknown, observe?: (current: object | undefined) => object) => {
        if (opened) throw new Error(`ARCHIMANCY_MODEL_OPERATION_TARGET_REOPENED: ${contract.model}.${contract.name} opens one target.`);
        if ((typeof key !== 'string' && typeof key !== 'number') || String(key).length === 0) {
          throw new Error(`ARCHIMANCY_MODEL_OPERATION_TARGET_KEY_INVALID: ${contract.model}.${contract.name} needs a non-empty target key.`);
        }
        const targetKey = String(key);
        // The operation writes this one target, so it reads it for edit (its fence exclusively, up front).
        const existing = await participant.get({ id: targetKey }, { forEdit: true });
        const value = existing && isPlainObject(existing.spec) ? existing.spec : undefined;
        const generation = Number(value?.generation ?? 0);
        opened = { key: targetKey, exists: Boolean(existing), generation, staged: undefined };
        observed = { ...(observe?.(value) ?? {}) };
        if (contract.fence) {
          if (generation !== inputPath(input, contract.fence)) throw new ApplicationModelOperationRejection('stale-generation', undefined);
          if (generation >= applicationModelOperationGenerationLimit) throw new ApplicationModelOperationRejection('generation-exhausted', undefined);
        }
        const target = opened;
        return Object.freeze({
          key: targetKey,
          value,
          generation,
          update(patch: object) {
            target.staged = { ...target.staged, ...patch };
          },
        });
      },
    },
    reject: {
      enumerable: true,
      value: (code: string, fields?: Readonly<Record<string, unknown>>) => {
        if (!contract.rejections.includes(code)) {
          throw new Error(`ARCHIMANCY_MODEL_OPERATION_REJECTION_UNDECLARED: ${contract.model}.${contract.name} does not declare rejection ${JSON.stringify(code)}.`);
        }
        throw new ApplicationModelOperationRejection(code, fields);
      },
    },
    ...(!checkpointFactory && typeof context.emit === 'function'
      ? {
          emit: {
            enumerable: true,
            value: (...args: unknown[]) => {
              bufferedEffects.push(() => Reflect.apply(context.emit, context, args));
            },
          },
        }
      : {}),
    ...(!checkpointFactory && typeof context.send === 'function'
      ? {
          send: {
            enumerable: true,
            value: (...args: unknown[]) => {
              bufferedEffects.push(() => Reflect.apply(context.send, context, args));
            },
          },
        }
      : {}),
  });
  const outcome = (fields: Readonly<Record<string, unknown>>) => {
    const values: Record<string, unknown> = { ...request, ...stamps, ...observed, ...fields };
    // The record is the retained receipt; it never carries an unrequested identity.
    delete values[contract.recordIdentity];
    return values;
  };
  const activeCheckpoint = checkpointFactory ? await checkpointFactory.begin() : undefined;
  try {
    const result = await handler(request, operationContext);
    if (contract.fence && !opened) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_TARGET_REQUIRED: fenced operation ${contract.model}.${contract.name} must open its target.`);
    }
    if (!isPlainObject(result)) {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_RESULT_INVALID: ${contract.model}.${contract.name} must return the record fields of its outcome.`);
    }
    const fields: Record<string, unknown> = { ...result };
    if (contract.stamps.outcome && fields[contract.stamps.outcome] === 'rejected') {
      throw new Error(`ARCHIMANCY_MODEL_OPERATION_RESULT_INVALID: ${contract.model}.${contract.name} rejects through context.reject(...).`);
    }
    if (contract.stamps.rejection) fields[contract.stamps.rejection] = '';
    if (opened) {
      const generation = contract.fence ? opened.generation + 1 : undefined;
      if (generation !== undefined && contract.stamps.generation) fields[contract.stamps.generation] = generation;
      const write = { ...opened.staged, ...(generation === undefined ? {} : { generation }) };
      if (Object.keys(write).length > 0) {
        if (opened.exists) await participant.patch({ id: opened.key }, { spec: write });
        else await participant.create({ id: opened.key, spec: { [contract.modelIdentity]: opened.key, ...write } });
      }
    }
    if (activeCheckpoint) {
      await activeCheckpoint.release();
    } else {
      for (const flush of bufferedEffects) flush();
    }
    record.patch({ spec: outcome(fields) });
  } catch (error) {
    if (!isOperationRejection(error)) throw error;
    if (activeCheckpoint) {
      await activeCheckpoint.rollback();
    } else {
      bufferedEffects.length = 0;
    }
    const fields: Record<string, unknown> = { ...error.fields };
    if (contract.stamps.outcome) fields[contract.stamps.outcome] = 'rejected';
    if (contract.stamps.rejection) fields[contract.stamps.rejection] = error.code;
    if (opened && contract.stamps.generation) fields[contract.stamps.generation] = opened.generation;
    if (contract.stamps.payload && !(contract.stamps.payload in fields)) {
      fields[contract.stamps.payload] = null;
    }
    record.patch({ spec: outcome(fields) });
  }
}
