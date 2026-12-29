import {
  ApplicationRequestError,
  ApplicationWebhookRefusalError,
  type ApplicationWebhookRefusalReason,
} from '@archimancy/core';
import type { ApplicationPaymentProvider } from './index.js';
import { bindApplicationPaymentProviderRuntime } from './runtime-contract.js';

export type DisabledPaymentWebhookErrorSpec =
  | ApplicationWebhookRefusalReason
  | {
    readonly reason: ApplicationWebhookRefusalReason;
    readonly message?: string;
  };

export interface DisabledPaymentProviderOptions {
  /** Stable provider identity (default: 'disabled'). */
  readonly provider?: string;
  /** HTTP status returned when payment operations are invoked (default: 409). */
  readonly status?: number;
  /** Machine-readable error code returned when payment operations are invoked (default: 'billing_unavailable'). */
  readonly code?: string;
  /**
   * Optional custom webhook refusal for verifyWebhook (defaults to
   * ApplicationRequestError(status, code)). Accepts an error factory or a
   * serializable ApplicationWebhookRefusalReason descriptor (for example
   * 'authentication-failed' or { reason: 'authentication-failed', message }).
   */
  readonly webhookError?: DisabledPaymentWebhookErrorSpec | (() => Error);
}

const DEFAULT_DISABLED_PROVIDER = 'disabled';
const DEFAULT_DISABLED_STATUS = 409;
const DEFAULT_DISABLED_CODE = 'billing_unavailable';

const WEBHOOK_REFUSAL_REASON_BY_CODE: Readonly<Record<string, ApplicationWebhookRefusalReason>> = Object.freeze({
  ARCHIMANCY_WEBHOOK_AUTHENTICATION_FAILED: 'authentication-failed',
  ARCHIMANCY_WEBHOOK_EVENT_UNSUPPORTED: 'event-unsupported',
  ARCHIMANCY_WEBHOOK_PAYLOAD_INVALID: 'payload-invalid',
  ARCHIMANCY_WEBHOOK_VERIFICATION_INVALID: 'verification-invalid',
  ARCHIMANCY_WEBHOOK_NOT_CONFIGURED: 'not-configured',
  ARCHIMANCY_WEBHOOK_UPSTREAM_UNAVAILABLE: 'upstream-unavailable',
});

/**
 * Normalize a serializable webhook refusal descriptor (or a factory returning a
 * coded ApplicationWebhookRefusalError) into plain JSON parameters for compiled
 * capability providers.
 */
export function normalizeDisabledPaymentWebhookErrorSpec(
  webhookError: DisabledPaymentWebhookErrorSpec | (() => Error),
): { readonly reason: ApplicationWebhookRefusalReason; readonly message?: string } {
  if (typeof webhookError === 'string') {
    new ApplicationWebhookRefusalError(webhookError);
    return { reason: webhookError };
  }
  if (typeof webhookError === 'function') {
    const sample = webhookError();
    if (sample instanceof ApplicationWebhookRefusalError) {
      return {
        reason: sample.reason,
        ...(sample.message ? { message: sample.message } : {}),
      };
    }
    const rawCode = sample && typeof sample === 'object' ? Reflect.get(sample, 'code') : undefined;
    const reason = typeof rawCode === 'string' ? WEBHOOK_REFUSAL_REASON_BY_CODE[rawCode] : undefined;
    if (reason) {
      return {
        reason,
        ...(sample instanceof Error && sample.message ? { message: sample.message } : {}),
      };
    }
    throw new Error(
      'disabledPaymentCapability webhookError factories must return an ApplicationWebhookRefusalError or coded webhook refusal error.',
    );
  }
  new ApplicationWebhookRefusalError(webhookError.reason, webhookError.message);
  return {
    reason: webhookError.reason,
    ...(webhookError.message !== undefined ? { message: webhookError.message } : {}),
  };
}

function createDisabledWebhookErrorFactory(
  webhookError: DisabledPaymentWebhookErrorSpec | (() => Error) | undefined,
): (() => Error) | undefined {
  if (webhookError === undefined) return undefined;
  if (typeof webhookError === 'function') return webhookError;
  const spec = normalizeDisabledPaymentWebhookErrorSpec(webhookError);
  return () => new ApplicationWebhookRefusalError(spec.reason, spec.message);
}

/**
 * Construct a fail-closed payment provider for deployments that have not
 * provisioned a payment processor. Every payment action refuses with a typed
 * request error while other application features continue operating normally.
 */
export function disabledPayments(
  options: DisabledPaymentProviderOptions = {},
): ApplicationPaymentProvider {
  const providerId = options.provider ?? DEFAULT_DISABLED_PROVIDER;
  if (typeof providerId !== 'string' || !providerId.trim()) {
    throw new Error('Disabled payment provider identity must be a non-empty string.');
  }
  const status = options.status ?? DEFAULT_DISABLED_STATUS;
  const code = options.code ?? DEFAULT_DISABLED_CODE;
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('Disabled payment provider error code must be a non-empty string.');
  }
  // Eagerly validate against ApplicationRequestError's status and code invariants.
  new ApplicationRequestError(status, code);
  const webhookError = createDisabledWebhookErrorFactory(options.webhookError);

  async function paymentUnavailable(): Promise<never> {
    throw new ApplicationRequestError(status, code);
  }

  async function webhookUnavailable(): Promise<never> {
    throw webhookError ? webhookError() : new ApplicationRequestError(status, code);
  }

  const provider: ApplicationPaymentProvider = {
    provider: providerId,
    kind: 'disabled',
    mode: 'simulated',
    capabilities: Object.freeze({
      checkout: false,
      portal: false,
      subscriptionChanges: false,
      scheduledChanges: false,
      meteredUsage: false,
    }),
    async identity() {
      return providerId;
    },
    startCheckout: paymentUnavailable,
    openPortal: paymentUnavailable,
    syncCatalog: paymentUnavailable,
    createCoupon: paymentUnavailable,
    createPromotionCode: paymentUnavailable,
    updatePromotionCode: paymentUnavailable,
    listPromotionCodes: paymentUnavailable,
    previewSubscriptionChange: paymentUnavailable,
    changeSubscription: paymentUnavailable,
    cancelSubscription: paymentUnavailable,
    resumeSubscription: paymentUnavailable,
    reportUsage: paymentUnavailable,
    verifyWebhook: webhookUnavailable,
    refreshWebhookSubscription: paymentUnavailable,
  };

  if (
    providerId === DEFAULT_DISABLED_PROVIDER
    && status === DEFAULT_DISABLED_STATUS
    && code === DEFAULT_DISABLED_CODE
    && webhookError === undefined
  ) {
    return Object.freeze(
      bindApplicationPaymentProviderRuntime(provider, {
        env: { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'disabled' },
      }),
    );
  }
  return Object.freeze(provider);
}

/** A deployment that has not provisioned payments can serve its other features. */
export const disabledPaymentProvider: ApplicationPaymentProvider = disabledPayments();
