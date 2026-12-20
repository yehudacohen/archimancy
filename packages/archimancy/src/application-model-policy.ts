// Runtime-only module: avoid importing authoring-time arktype/drizzle-arktype into generated runtime bundles.
import { applicationRequestErrorResponse } from '@archimancy/core';
import {
  type ApplicationModelOperationContract,
  runApplicationModelOperation,
} from './application-model-operation-runtime.js';
import type { ApplicationModelCommandContext, ApplicationModelCommandTarget } from './application-models.js';

/**
 * A policy's durable rejection. `message` stays server-side. When the policy threw a declared client error
 * (`ApplicationRequestError` or a subclass), its status, code and notice are kept, so the caller that
 * reads the rejection can answer it as that declared error instead of an internal failure.
 */
export interface ApplicationModelPolicyRejection {
  readonly message: string;
  readonly status?: number;
  readonly code?: string;
  readonly notice?: string;
}

/**
 * Internal marker for an authored transaction policy that rejected a
 * conventional model mutation. The command runtime converts this marker into
 * a durable terminal result; infrastructure failures retain their normal
 * retry behavior.
 */
export class ApplicationModelPolicyRejectedError extends Error {
  readonly code = 'archimancy-model-policy-rejected';

  constructor(
    readonly rejection: {
      readonly name: 'policyRejected';
      readonly payload: ApplicationModelPolicyRejection;
    },
    readonly policyCause: unknown,
  ) {
    super(`archimancy-model-policy-rejected: ${rejection.payload.message}`, {
      cause: policyCause,
    });
    this.name = 'ApplicationModelPolicyRejectedError';
  }
}

/**
 * Executes a conventional model's beforeCommit policy while preserving the
 * distinction between an expected application decision and a runtime failure.
 *
 * This helper is compiler-facing. Application authors keep using ordinary
 * throws inside beforeCommit callbacks.
 */
export async function runApplicationModelBeforeCommit(
  callback: (...args: never[]) => unknown,
  operation?: {
    readonly contract: ApplicationModelOperationContract;
    readonly record: ApplicationModelCommandTarget<object, object>;
    readonly input: object;
    readonly context: ApplicationModelCommandContext;
  },
): Promise<void> {
  try {
    if (operation) {
      // A declared model operation: the framework owns the request digest,
      // stamps, fence, rejection outcome and target write around the callback.
      await runApplicationModelOperation(
        operation.contract,
        operation.record,
        operation.input,
        operation.context,
        // typecast: an operation callback takes (request, operation context), as the generated command passes it.
        callback as (request: object, context: object) => unknown,
      );
    } else {
      // typecast: a conventional policy callback is a nullary thunk.
      await (callback as () => unknown)();
    }
  } catch (error) {
    if (isApplicationModelPolicyRejectedError(error)) throw error;
    const declared = applicationRequestErrorResponse(error);
    throw new ApplicationModelPolicyRejectedError(
      {
        name: 'policyRejected',
        payload: { message: applicationModelPolicyErrorMessage(error), ...(declared ?? {}) },
      },
      error,
    );
  }
}

export function isApplicationModelPolicyRejectedError(
  error: unknown,
): error is ApplicationModelPolicyRejectedError {
  return error instanceof ApplicationModelPolicyRejectedError
    || Boolean(
      error
      && typeof error === 'object'
      && Reflect.get(error, 'code') === 'archimancy-model-policy-rejected'
      && Reflect.get(error, 'rejection'),
    );
}

function applicationModelPolicyErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (
    error
    && typeof error === 'object'
    && typeof Reflect.get(error, 'message') === 'string'
    && String(Reflect.get(error, 'message')).trim()
  ) {
    return String(Reflect.get(error, 'message'));
  }
  return 'The model mutation was rejected by its transaction policy.';
}
