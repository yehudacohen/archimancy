import {
  applicationAdmittedContextDigest,
  applicationCommandPrincipalValues,
  applicationGeneratedModelCommandFor,
  applicationRelationalChangeScopes,
  DurableCommandRejectedError,
} from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { ApplicationPrincipal, JsonValue } from '@archimancy/core';
import { runInSatelliteProviderCallScope } from './provider-operations.js';

/** One declared model operation, run through the framework's own command kernel. */
export interface ModelOperationExecution {
  /** The application: a hub's attached composition (`application.composition`), or a satellite application as declared. */
  readonly composition: object;
  /** The declared operation handle, for example the value `Model.operation(...)` returned. */
  readonly operation: object;
  /** `{ <record identity>, ...input }`. */
  readonly input: object;
  /** The admitted principal: a person, a service, or a framework execution such as a processor delivery. */
  readonly principal: ApplicationPrincipal;
  /** The command's execution id; retries reuse it. */
  readonly deliveryId: string;
  /** The admitted trusted context the command runs under; its digest goes into every envelope id. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly digestSecret: string;
}

export class SatelliteOperationError extends Error {
  constructor(readonly code: 'SATELLITE_OPERATION_NOT_INSTALLED' | 'SATELLITE_OPERATION_DELIVERY_INVALID', message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteOperationError';
  }
}

/**
 * Runs one model operation in one transaction on `sql`: the record (receipt),
 * target and participant writes and the outbox rows commit together.
 *
 * This is the provider-side bridge every runtime supplies (G21), used by the
 * satellite's local operations and by the hub's satellite server alike. It
 * holds no command semantics: idempotency, rejection, fences and outbox writes
 * stay in the kernel. A declared rejection commits its durable result and is
 * then thrown as `DurableCommandRejectedError`; anything else rolls back.
 */
export async function executeModelOperation<TResult = unknown>(sql: ApplicationPostgresSql, request: ModelOperationExecution): Promise<TResult> {
  const generated = applicationGeneratedModelCommandFor(request.composition, request.operation);
  if (!generated) throw new SatelliteOperationError('SATELLITE_OPERATION_NOT_INSTALLED', 'The operation is not a declared model operation of this composition.');
  if (!request.deliveryId.trim()) throw new SatelliteOperationError('SATELLITE_OPERATION_DELIVERY_INVALID', 'A delivery identity is required.');
  const { binding } = generated;
  const digest = applicationAdmittedContextDigest({ values: request.trustedContext, digestSecret: request.digestSecret });
  // Principals ride in the reserved principal key, which the digest skips.
  const values = Object.freeze({ ...request.trustedContext, ...applicationCommandPrincipalValues(request.principal) });
  const admitted = { values, digestSecret: request.digestSecret };
  if (applicationAdmittedContextDigest(admitted) !== digest) {
    throw new Error('SATELLITE_CONTEXT_DIGEST_DRIFT: the principal changed the admitted context digest.');
  }
  const context = Object.freeze({ values, digest, changeScopes: applicationRelationalChangeScopes(admitted) });
  const route = binding.route(request.input, request.deliveryId, {
    principal: request.principal,
    authorizationVersion: request.principal.authorityRevision,
    trustedContext: request.trustedContext,
  });
  const outcome = await sql.begin(async (transaction) => {
    try {
      // Provider calls the handler makes are keyed to this command: a retry makes the same calls with the same ids.
      return { accepted: true as const, result: await runInSatelliteProviderCallScope({ declaration: binding.name, execution: request.deliveryId }, () => binding.execute(request.input, {
        id: request.deliveryId, targetKey: route.targetKey, idempotencyKey: route.idempotencyKey, context, transaction,
      })) };
    } catch (error) {
      if (error instanceof DurableCommandRejectedError) return { accepted: false as const, error };
      throw error;
    }
  });
  if (!outcome.accepted) throw outcome.error;
  // typecast: the generated binding returns the operation's declared result; the caller names it.
  return outcome.result as TResult;
}

/**
 * True when an operation's identity was already recorded with different input
 * (or a concurrent first admission of it won the race): the caller answers
 * from the recorded outcome instead.
 */
export function isModelOperationInputConflict(error: unknown): boolean {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  const message = error instanceof Error ? error.message : '';
  return code === '23505' || error?.constructor?.name === 'ApplicationCommandAdmissionConflictError'
    || /archimancy-command-input-conflict/u.test(message);
}

/**
 * The receipt an operation with a `record` wrote. A rejection through
 * `context.reject(...)` completes the command with a `rejected` receipt
 * rather than throwing, so callers read the outcome here.
 */
export function modelOperationReceipt(result: unknown): { readonly outcome?: string; readonly rejectionCode?: string } | undefined {
  const output = result && typeof result === 'object' ? Reflect.get(result, 'output') : undefined;
  const value = output && typeof output === 'object' ? Reflect.get(output, 'value') : undefined;
  if (!value || typeof value !== 'object') return undefined;
  const outcome = Reflect.get(value, 'outcome');
  const rejectionCode = Reflect.get(value, 'rejectionCode');
  return Object.freeze({
    ...(typeof outcome === 'string' ? { outcome } : {}),
    ...(typeof rejectionCode === 'string' && rejectionCode ? { rejectionCode } : {}),
  });
}
