import { createHash, randomUUID } from 'node:crypto';
import { type HmacSignaturePolicy, verifyHmacWebhookSignature } from '@archimancy/webhook-schemes/hmac-signature';
import type {
  ApplicationPaymentProvider,
  BillingCatalogSyncAction,
  BillingCatalogSyncInput,
  BillingCheckoutPromotion,
  BillingCoupon,
  BillingCouponCreateInput,
  BillingPlanCatalog,
  BillingPlanPromotion,
  BillingPromotionCode,
  BillingPromotionCodeCreateInput,
  BillingPromotionCodeListInput,
  BillingPromotionCodeUpdateInput,
  BillingProviderDispatchResult,
  BillingUsageReport,
  BillingUsageReportInput,
  PaymentCheckout,
  PaymentCheckoutInput,
  PaymentPortal,
  PaymentPortalInput,
  PaymentProviderEvent,
  PaymentWebhookInput,
  SubscriptionCancellationInput,
  SubscriptionCancellationResult,
  SubscriptionChangeInput,
  SubscriptionChangePreview,
  SubscriptionChangeResult,
  SubscriptionEffectProviderObservation,
} from '@archimancy/billing';
import {
  billingCatalogPromotions, billingCatalogRecurringPrices, billingPromotionWindowOpen,
  bindApplicationPaymentProviderRuntime, defineBillingPlanCatalog,
} from '@archimancy/billing/runtime-contract';

export interface PaymentSecretReference {
  readonly name: string;
  readonly key?: string;
  readonly namespace?: string;
}

export interface StripePaymentSecrets {
  readonly apiKey: PaymentSecretReference;
  readonly webhookSecret: PaymentSecretReference;
}

type StripeFetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

export interface StripePaymentsOptions {
  readonly secrets: StripePaymentSecrets;
  resolveSecret(reference: PaymentSecretReference): Promise<string>;
  readonly endpoint?: string;
  readonly fetch?: StripeFetch;
  readonly clock?: () => Date;
  readonly webhookToleranceSeconds?: number;
}

export interface StripeSandboxCredentials {
  readonly environment: string;
  readonly apiKey: string;
  readonly publishableKey: string;
  readonly webhookSecret: string;
}

interface StripeCheckoutResponse {
  readonly id: string;
  readonly url: string;
  readonly customer: string | null;
  readonly expires_at?: number;
  readonly livemode?: boolean;
  readonly managed_payments?: { readonly enabled?: boolean };
}

interface StripePriceListResponse {
  readonly data?: readonly Partial<StripeCatalogPrice>[];
}

interface StripePortalResponse {
  readonly id: string;
  readonly url: string;
  readonly livemode?: boolean;
}

interface StripeSubscriptionResponse {
  readonly id: string;
  readonly status?: string;
  readonly deleted?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly cancel_at_period_end?: boolean;
  readonly current_period_end?: number;
  readonly items?: {
    readonly data?: readonly {
      readonly current_period_start?: number;
      readonly current_period_end?: number;
    }[];
  };
}

interface StripeInvoicePreviewResponse {
  readonly currency: string;
  readonly amount_due?: number;
  readonly total?: number;
  readonly lines?: {
    readonly data?: readonly {
      readonly description?: string;
      readonly amount?: number;
      readonly proration?: boolean;
    }[];
  };
}

interface StripeMeterEventResponse {
  readonly identifier?: string;
  readonly created?: number;
}

export class StripeWebhookAuthenticationError extends Error {
  readonly code = 'ARCHIMANCY_WEBHOOK_AUTHENTICATION_FAILED';

  constructor(message: string) {
    super(message);
    this.name = 'StripeWebhookAuthenticationError';
  }
}

export class StripeWebhookPayloadError extends Error {
  readonly code = 'ARCHIMANCY_WEBHOOK_PAYLOAD_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'StripeWebhookPayloadError';
  }
}

export class StripeWebhookUnsupportedEventError extends Error {
  readonly code = 'ARCHIMANCY_WEBHOOK_EVENT_UNSUPPORTED';

  constructor(readonly eventType: string) {
    super(`Stripe webhook event ${eventType} is not consumed by billing.`);
    this.name = 'StripeWebhookUnsupportedEventError';
  }
}

const managedStripeApiVersion = '2026-11-18.endive';

export const StripePayments = Object.freeze({
  fromSecret(options: StripePaymentsOptions): ApplicationPaymentProvider {
    return createStripePayments(options, false);
  },
  /** Called with already-hydrated private provider credentials at startup. */
  fromSandbox(credentials: StripeSandboxCredentials, options: Pick<StripePaymentsOptions, 'fetch' | 'clock' | 'webhookToleranceSeconds'> = {}): ApplicationPaymentProvider {
    if (credentials.environment !== 'test' || !/^(?:sk|rk)_test_[a-zA-Z0-9]+$/u.test(credentials.apiKey)
      || !/^pk_test_[a-zA-Z0-9]+$/u.test(credentials.publishableKey)
      || !/^whsec_[a-zA-Z0-9]+$/u.test(credentials.webhookSecret))
      throw new Error('Stripe sandbox payments require test mode and valid sandbox credentials.');
    const { apiKey, webhookSecret } = credentials;
    return createStripePayments({
      ...options,
      secrets: { apiKey: { name: 'sandbox', key: 'apiKey' }, webhookSecret: { name: 'sandbox', key: 'webhookSecret' } },
      resolveSecret: async reference => reference.key === 'apiKey' ? apiKey : webhookSecret,
    }, true);
  },
});

function createStripePayments(options: StripePaymentsOptions, sandbox: boolean): ApplicationPaymentProvider {
    const endpoint = options.endpoint ?? 'https://api.stripe.com/v1';
    const transport = options.fetch ?? fetch;
    const request: StripeFetch = sandbox ? (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('stripe-version', managedStripeApiVersion);
      return transport(input, { ...init, headers, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(10_000) });
    } : transport;
    const providerId = sandbox ? 'stripe-test' : 'stripe';
    const mode = sandbox ? 'test' as const : 'live' as const;
    const clock = options.clock ?? (() => new Date());
    const tolerance = options.webhookToleranceSeconds ?? 300;
    const provider: ApplicationPaymentProvider = {
      provider: providerId,
      kind: 'stripe',
      mode,
      async identity() { return providerId; },
      capabilities: {
        checkout: true,
        portal: true,
        subscriptionChanges: true,
        scheduledChanges: false,
        meteredUsage: true,
      },
      async startCheckout(
        input: PaymentCheckoutInput,
      ): Promise<PaymentCheckout> {
        const apiKey = await options.resolveSecret(options.secrets.apiKey);
        if (input.items && (input.items.length < 1 || input.items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity < 1)))
          throw new Error('Stripe checkout requires positive line item quantities.');
        const promotionCodeId = input.promotionCodeId !== undefined
          ? validateStripePromotionCodeId(input.promotionCodeId)
          : undefined;
        const allowPromotionCodes = input.allowPromotionCodes === true;
        const hasDiscountPromotion = input.promotion !== undefined && input.promotion.benefit.kind !== 'trial';
        if (
          (hasDiscountPromotion && promotionCodeId !== undefined)
          || (allowPromotionCodes && (hasDiscountPromotion || promotionCodeId !== undefined))
        ) {
          throw new Error(
            'Stripe checkout cannot combine promotion, promotionCodeId, and allowPromotionCodes.',
          );
        }
        const offer = input.promotion && billingPromotionWindowOpen(input.promotion.window, clock()) ? input.promotion : undefined;
        if (offer && (offer.planId !== input.plan || !input.items || input.items.length > 2 || input.items[0]?.quantity !== 1))
          throw new Error('The Stripe promotion requires the matching plan and its catalog prices.');
        const promotion = offer && !await stripeHasPriorSubscription(request, endpoint, apiKey, input.providerCustomerId) ? offer : undefined;
        const items = await stripeSubscriptionItems(request, endpoint, apiKey,
          input.items ?? [{ price: input.plan, quantity: 1 }], 'line_items', promotion, sandbox);
        const trialFields: Readonly<Record<string, string>> =
          promotion && promotion.benefit.kind === 'trial' && billingPromotionWindowOpen(promotion.window, clock())
            ? { 'subscription_data[trial_period_days]': String(promotion.benefit.days) }
            : {};
        const discountFields: Readonly<Record<string, string>> = promotionCodeId
          ? { 'discounts[0][promotion_code]': promotionCodeId }
          : allowPromotionCodes
            ? { allow_promotion_codes: 'true' }
            : promotion && promotion.benefit.kind !== 'trial' && billingPromotionWindowOpen(promotion.window, clock())
              ? await stripeCheckoutPromotionFields(request, endpoint, apiKey, promotion, sandbox)
              : {};
        const offerFields: Readonly<Record<string, string>> = {
          ...trialFields,
          ...discountFields,
        };
        const response = await stripeForm<StripeCheckoutResponse>(
          request,
          endpoint,
          '/checkout/sessions',
          apiKey,
          input.idempotencyKey,
          {
            mode: 'subscription',
            success_url: absoluteReturnUrl(input.returnTo, 'success'),
            cancel_url: absoluteReturnUrl(input.returnTo, 'cancelled'),
            client_reference_id: input.principalScope,
            'metadata[principalScope]': input.principalScope,
            'metadata[plan]': input.plan,
            'subscription_data[metadata][principalScope]':
              input.principalScope,
            'subscription_data[metadata][plan]': input.plan,
            ...(input.providerCustomerId
              ? { customer: input.providerCustomerId }
              : {}),
            ...(sandbox ? { 'managed_payments[enabled]': 'true' } : {}),
            ...offerFields,
            ...items,
          },
        );
        if (sandbox && (response.livemode !== false || response.managed_payments?.enabled !== true))
          throw new Error('Stripe did not return a managed sandbox checkout session.');
        if (!sandbox && response.livemode !== undefined && response.livemode !== true)
          throw new Error('Stripe did not return a live checkout session.');
        return {
          provider: providerId,
          ...(response.customer
            ? { providerCustomerId: response.customer }
            : {}),
          providerCheckoutId: response.id,
          url: response.url,
          mode,
          ...(response.expires_at
            ? { expiresAt: new Date(response.expires_at * 1000).toISOString() }
            : {}),
        };
      },
      async openPortal(input: PaymentPortalInput): Promise<PaymentPortal> {
        const response = await stripeForm<StripePortalResponse>(
          request,
          endpoint,
          '/billing_portal/sessions',
          await options.resolveSecret(options.secrets.apiKey),
          input.idempotencyKey,
          {
            customer: input.providerCustomerId,
            return_url: input.returnTo,
          },
        );
        if (sandbox && response.livemode !== false) throw new Error('Stripe did not return a sandbox portal session.');
        return {
          provider: providerId,
          url: response.url,
          mode,
        };
      },
      async syncCatalog({ catalog, mode }: BillingCatalogSyncInput) {
        return syncStripeCatalog(
          request,
          endpoint,
          await options.resolveSecret(options.secrets.apiKey),
          catalog,
          mode,
          clock(),
          sandbox,
        );
      },
      async createCoupon(input: BillingCouponCreateInput): Promise<BillingCoupon> {
        return createStripeCoupon(
          request,
          endpoint,
          await options.resolveSecret(options.secrets.apiKey),
          input,
          providerId,
          sandbox,
        );
      },
      async createPromotionCode(
        input: BillingPromotionCodeCreateInput,
      ): Promise<BillingPromotionCode> {
        return createStripePromotionCode(
          request,
          endpoint,
          await options.resolveSecret(options.secrets.apiKey),
          input,
          providerId,
          sandbox,
        );
      },
      async updatePromotionCode(
        input: BillingPromotionCodeUpdateInput,
      ): Promise<BillingPromotionCode> {
        return updateStripePromotionCode(
          request,
          endpoint,
          await options.resolveSecret(options.secrets.apiKey),
          input,
          providerId,
          sandbox,
        );
      },
      async listPromotionCodes(
        input?: BillingPromotionCodeListInput,
      ): Promise<readonly BillingPromotionCode[]> {
        return listStripePromotionCodes(
          request,
          endpoint,
          await options.resolveSecret(options.secrets.apiKey),
          input,
          providerId,
          sandbox,
        );
      },
      async refreshWebhookSubscription(event: PaymentProviderEvent) {
        const expectedLivemode = !sandbox;
        const subscription = await stripeGet<unknown>(
          request, endpoint, `/subscriptions/${encodeURIComponent(event.subscriptionId)}`,
          await options.resolveSecret(options.secrets.apiKey), {},
        );
        if (!subscription || typeof subscription !== 'object' || Reflect.get(subscription, 'livemode') !== expectedLivemode) {
          throw new StripeWebhookPayloadError(
            sandbox
              ? 'Stripe did not return a sandbox subscription.'
              : 'Stripe did not return a live subscription.',
          );
        }
        return stripeEvent({
          id: event.id,
          type: event.rawType,
          created: Date.parse(event.occurredAt) / 1000,
          livemode: expectedLivemode,
          data: { object: subscription },
        }, providerId, sandbox);
      },
      async previewSubscriptionChange(
        input: SubscriptionChangeInput,
      ): Promise<SubscriptionChangePreview> {
        if (input.timing !== 'immediate') {
          throw new Error(
            'Stripe period-end plan changes require a subscription-schedule adapter.',
          );
        }
        const effectiveAt = clock().toISOString();
        const apiKey = await options.resolveSecret(options.secrets.apiKey);
        const items = await stripeSubscriptionItems(
          request,
          endpoint,
          apiKey,
          input.items,
          'subscription_details[items]',
        );
        const response = await stripeForm<StripeInvoicePreviewResponse>(
          request,
          endpoint,
          '/invoices/create_preview',
          apiKey,
          input.idempotencyKey,
          {
            subscription: input.providerSubscriptionId,
            'subscription_details[proration_behavior]':
              stripeProration(input.proration),
            ...items,
          },
        );
        return {
          provider: providerId,
          currency: response.currency,
          amountDueMicrounits: minorToMicrounits(response.amount_due ?? 0),
          totalMicrounits: minorToMicrounits(response.total ?? 0),
          effectiveAt,
          lines: (response.lines?.data ?? [])
            .filter((line) => line.proration !== false)
            .slice(0, 20)
            .map((line) => ({
              description: line.description ?? 'Subscription change',
              amountMicrounits: minorToMicrounits(line.amount ?? 0),
            })),
        };
      },
      async changeSubscription(
        input: SubscriptionChangeInput,
      ): Promise<SubscriptionChangeResult> {
        if (input.timing !== 'immediate') {
          throw new Error(
            'Stripe period-end plan changes require a subscription-schedule adapter.',
          );
        }
        const apiKey = await options.resolveSecret(options.secrets.apiKey);
        const items = await stripeSubscriptionItems(
          request,
          endpoint,
          apiKey,
          input.items,
          'items',
        );
        const response = await stripeForm<StripeSubscriptionResponse>(
          request,
          endpoint,
          `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`,
          apiKey,
          input.idempotencyKey,
          {
            proration_behavior: stripeProration(input.proration),
            payment_behavior: 'pending_if_incomplete',
            'metadata[archimancyChangeId]': input.idempotencyKey,
            ...(input.items.length === 1
              ? { 'metadata[plan]': input.items[0]?.price ?? '' }
              : {}),
            ...items,
          },
        );
        return {
          provider: providerId,
          providerSubscriptionId: response.id,
          state: 'applied',
          effectiveAt: clock().toISOString(),
        };
      },
      async cancelSubscription(
        input: SubscriptionCancellationInput,
      ): Promise<SubscriptionCancellationResult> {
        const apiKey = await options.resolveSecret(options.secrets.apiKey);
        const response = input.timing === 'immediate'
          ? await stripeDelete<StripeSubscriptionResponse>(
              request,
              endpoint,
              `/subscriptions/${encodeURIComponent(
                input.providerSubscriptionId,
              )}`,
              apiKey,
              input.idempotencyKey,
            )
          : await stripeForm<StripeSubscriptionResponse>(
              request,
              endpoint,
              `/subscriptions/${encodeURIComponent(
                input.providerSubscriptionId,
              )}`,
              apiKey,
              input.idempotencyKey,
              {
                cancel_at_period_end: 'true',
                'metadata[archimancyCancellationId]': input.idempotencyKey,
              },
            );
        const periodEnd = stripeSubscriptionPeriodEnd(response);
        return {
          provider: providerId,
          providerSubscriptionId: response.id,
          cancelled: true,
          effectiveAt: periodEnd !== undefined
            ? new Date(periodEnd * 1000).toISOString()
            : clock().toISOString(),
        };
      },
      async dispatchSubscriptionChange(
        input: SubscriptionChangeInput,
      ): Promise<BillingProviderDispatchResult<SubscriptionChangeResult>> {
        let apiKey: string;
        let items: Readonly<Record<string, string>>;
        try {
          if (input.timing !== 'immediate') throw new Error('Stripe period-end plan changes require a subscription-schedule adapter.');
          apiKey = await options.resolveSecret(options.secrets.apiKey);
          items = await stripeSubscriptionItems(request, endpoint, apiKey, input.items, 'items');
        } catch (error) {
          return { providerCallEntered: false, error: error instanceof Error ? error.message : String(error) };
        }
        try {
          const response = await stripeForm<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, apiKey, input.idempotencyKey, {
            proration_behavior: stripeProration(input.proration),
            payment_behavior: 'pending_if_incomplete',
            'metadata[archimancyChangeId]': input.idempotencyKey,
            ...(input.items.length === 1 ? { 'metadata[plan]': input.items[0]?.price ?? '' } : {}),
            ...items,
          });
          return { providerCallEntered: true, outcome: 'applied', result: { provider: providerId, providerSubscriptionId: response.id, state: 'applied', effectiveAt: clock().toISOString() } };
        } catch (error) {
          return { providerCallEntered: true, outcome: 'unknown', error: error instanceof Error ? error.message : String(error) };
        }
      },
      async dispatchSubscriptionCancellation(
        input: SubscriptionCancellationInput,
      ): Promise<BillingProviderDispatchResult<SubscriptionCancellationResult>> {
        let apiKey: string;
        try {
          apiKey = await options.resolveSecret(options.secrets.apiKey);
        } catch (error) {
          return { providerCallEntered: false, error: error instanceof Error ? error.message : String(error) };
        }
        try {
          let response: StripeSubscriptionResponse;
          if (input.timing === 'immediate') {
            await stripeForm<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, apiKey, `${input.idempotencyKey}:marker`, {
              'metadata[archimancyCancellationId]': input.idempotencyKey,
            });
            response = await stripeDelete<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, apiKey, input.idempotencyKey);
          } else {
            response = await stripeForm<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, apiKey, input.idempotencyKey, {
              cancel_at_period_end: 'true',
              'metadata[archimancyCancellationId]': input.idempotencyKey,
            });
          }
          const periodEnd = stripeSubscriptionPeriodEnd(response);
          return { providerCallEntered: true, outcome: 'applied', result: { provider: providerId, providerSubscriptionId: response.id, cancelled: true, effectiveAt: periodEnd !== undefined ? new Date(periodEnd * 1000).toISOString() : clock().toISOString() } };
        } catch (error) {
          return { providerCallEntered: true, outcome: 'unknown', error: error instanceof Error ? error.message : String(error) };
        }
      },
      async observeSubscriptionChange(input): Promise<SubscriptionEffectProviderObservation> {
        const subscription = await stripeGet<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, await options.resolveSecret(options.secrets.apiKey), {});
        return subscription.metadata?.archimancyChangeId === input.idempotencyKey
          ? { state: 'applied', providerReference: subscription.id, effectiveAt: clock().toISOString() }
          : { state: 'not_found' };
      },
      async observeSubscriptionCancellation(input): Promise<SubscriptionEffectProviderObservation> {
        const subscription = await stripeGet<StripeSubscriptionResponse>(request, endpoint, `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`, await options.resolveSecret(options.secrets.apiKey), {});
        if (subscription.metadata?.archimancyCancellationId !== input.idempotencyKey) return { state: 'not_found' };
        const periodEnd = stripeSubscriptionPeriodEnd(subscription);
        return subscription.deleted || subscription.status === 'canceled' || subscription.cancel_at_period_end
          ? { state: 'applied', providerReference: subscription.id, effectiveAt: periodEnd !== undefined ? new Date(periodEnd * 1000).toISOString() : clock().toISOString() }
          : { state: 'unknown' };
      },
      async resumeSubscription(
        input: Omit<SubscriptionCancellationInput, 'timing'>,
      ): Promise<SubscriptionCancellationResult> {
        const response = await stripeForm<StripeSubscriptionResponse>(
          request,
          endpoint,
          `/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`,
          await options.resolveSecret(options.secrets.apiKey),
          input.idempotencyKey,
          {
            cancel_at_period_end: 'false',
            'metadata[archimancyCancellationId]': input.idempotencyKey,
          },
        );
        return {
          provider: providerId,
          providerSubscriptionId: response.id,
          cancelled: false,
          effectiveAt: clock().toISOString(),
        };
      },
      async reportUsage(
        input: BillingUsageReportInput,
      ): Promise<BillingUsageReport> {
        const response = await stripeForm<StripeMeterEventResponse>(
          request,
          endpoint,
          '/billing/meter_events',
          await options.resolveSecret(options.secrets.apiKey),
          input.idempotencyKey,
          {
            event_name: input.meter,
            identifier: input.idempotencyKey,
            timestamp: String(
              Math.floor(Date.parse(input.occurredAt) / 1000),
            ),
            'payload[stripe_customer_id]': input.providerCustomerId,
            'payload[value]': String(input.quantity),
          },
        );
        return {
          provider: providerId,
          providerEventId: response.identifier ?? input.idempotencyKey,
          idempotencyKey: input.idempotencyKey,
          acceptedAt: response.created
            ? new Date(response.created * 1000).toISOString()
            : clock().toISOString(),
        };
      },
      async verifyWebhook(
        input: PaymentWebhookInput,
      ): Promise<PaymentProviderEvent> {
        const secret = await options.resolveSecret(
          options.secrets.webhookSecret,
        );
        assertStripeSignature(
          input.body,
          stripeSignatureHeader(input.headers),
          secret,
          clock(),
          tolerance,
        );
        let decoded: unknown;
        try {
          decoded = JSON.parse(new TextDecoder().decode(input.body));
        } catch {
          throw new StripeWebhookPayloadError(
            'Stripe webhook body must contain valid JSON.',
          );
        }
        return stripeEvent(decoded, providerId, sandbox);
      },
    };
    if (sandbox || options.fetch || options.clock) return Object.freeze(provider);
    return Object.freeze(bindApplicationPaymentProviderRuntime(provider, {
      env: {
        ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'stripe',
        ARCHIMANCY_PAYMENT_ENDPOINT: endpoint,
        ARCHIMANCY_PAYMENT_WEBHOOK_TOLERANCE_SECONDS: String(tolerance),
      },
      secretEnv: {
        ARCHIMANCY_PAYMENT_API_KEY: {
          secret: {
            apiVersion: 'v1',
            kind: 'Secret',
            name: options.secrets.apiKey.name,
            ...(options.secrets.apiKey.namespace
              ? { namespace: options.secrets.apiKey.namespace }
              : {}),
          },
          key: options.secrets.apiKey.key ?? 'apiKey',
        },
        ARCHIMANCY_PAYMENT_WEBHOOK_SECRET: {
          secret: {
            apiVersion: 'v1',
            kind: 'Secret',
            name: options.secrets.webhookSecret.name,
            ...(options.secrets.webhookSecret.namespace
              ? { namespace: options.secrets.webhookSecret.namespace }
              : {}),
          },
          key: options.secrets.webhookSecret.key ?? 'webhookSecret',
        },
      },
    }));
}

/** Stripe's `stripe-signature` scheme: HMAC-SHA256 hex `v1` over `{t}.{body}` within a tolerance window. */
const stripeSignaturePolicy = (toleranceSeconds: number): HmacSignaturePolicy => ({
  header: 'stripe-signature',
  algorithm: 'sha256',
  encoding: 'hex',
  key: 'v1',
  timestamp: { key: 't', toleranceSeconds, signedPrefix: '{timestamp}.' },
});

export function assertStripeSignature(
  body: Uint8Array,
  signatureHeader: string,
  secret: string,
  now: Date,
  toleranceSeconds = 300,
): void {
  const result = verifyHmacWebhookSignature(
    stripeSignaturePolicy(toleranceSeconds),
    secret,
    { headers: { 'stripe-signature': signatureHeader }, body },
    now,
  );
  if (result.ok) return;
  throw new StripeWebhookAuthenticationError(
    result.failure === 'stale'
      ? 'Stripe webhook signature is outside the accepted timestamp window.'
      : result.failure === 'malformed'
        ? 'Stripe webhook signature is malformed.'
        : 'Stripe webhook signature is invalid.',
  );
}

async function stripeForm<T>(
  request: StripeFetch,
  endpoint: string,
  path: string,
  apiKey: string,
  idempotencyKey: string,
  values: Readonly<Record<string, string>>,
): Promise<T> {
  const response = await request(stripeApiUrl(endpoint, path), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/x-www-form-urlencoded',
      'idempotency-key': idempotencyKey,
    },
    body: new URLSearchParams(values),
  });
  if (!response.ok) {
    throw new Error(`Stripe request failed with HTTP ${response.status}.`);
  }
  // Stripe endpoint-specific decoders own T; this bounded server-only adapter
  // restores that reviewed response shape after HTTP success.
  // typecast: endpoint-specific generic response shape after successful HTTP validation.
  return await response.json() as T;
}

async function stripeDelete<T>(
  request: StripeFetch,
  endpoint: string,
  path: string,
  apiKey: string,
  idempotencyKey: string,
): Promise<T> {
  const response = await request(stripeApiUrl(endpoint, path), {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'idempotency-key': idempotencyKey,
    },
  });
  if (!response.ok) {
    throw new Error(`Stripe request failed with HTTP ${response.status}.`);
  }
  // typecast: endpoint-specific response shape after HTTP success.
  return await response.json() as T;
}

async function stripeGet<T>(
  request: StripeFetch,
  endpoint: string,
  path: string,
  apiKey: string,
  search: Readonly<Record<string, string>>,
): Promise<T> {
  const url = stripeApiUrl(endpoint, path);
  for (const [key, value] of Object.entries(search)) {
    url.searchParams.append(key, value);
  }
  const response = await request(url, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) {
    throw new StripeGetError(response.status);
  }
  // typecast: endpoint-specific response shape after HTTP success.
  return await response.json() as T;
}

class StripeGetError extends Error {
  constructor(readonly status: number) { super(`Stripe request failed with HTTP ${status}.`); }
}

async function stripePriceReference(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  logicalPrice: string,
  scope?: { readonly promotion: BillingCheckoutPromotion; readonly component: 'base' | 'seat'; readonly sandbox: boolean },
): Promise<string> {
  if (!scope && logicalPrice.startsWith('price_')) return logicalPrice;
  const response = await stripeGet<StripePriceListResponse>(
    request,
    endpoint,
    '/prices',
    apiKey,
    {
      'lookup_keys[]': logicalPrice,
      active: 'true',
      limit: '1',
    },
  );
  const price = response.data?.[0];
  if (!price?.id) {
    throw new Error(
      `Stripe has no active Price with lookup key ${logicalPrice}.`,
    );
  }
  if (scope) {
    const { catalog, planId, currency, interval } = scope.promotion;
    const expectedLivemode = !scope.sandbox;
    if (price.livemode !== expectedLivemode || price.active !== true || price.currency !== currency
      || price.recurring?.interval !== interval || price.recurring.interval_count !== 1
      || price.product !== stripeProductIdentity(`${catalog}_${planId}_${scope.component}`, scope.sandbox)
      || price.metadata?.archimancy_catalog !== catalog || price.metadata.archimancy_plan_id !== planId
      || price.metadata.archimancy_price_component !== scope.component) {
      throw new Error('The Stripe checkout price differs from the promoted catalog price.');
    }
  }
  return price.id;
}

async function stripeSubscriptionItems(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  items: SubscriptionChangeInput['items'],
  prefix: 'items' | 'subscription_details[items]' | 'line_items',
  promotion?: BillingCheckoutPromotion,
  sandbox = false,
): Promise<Readonly<Record<string, string>>> {
  const resolved = await Promise.all(items.map(async (item, index) => ({
    ...item,
    price: await stripePriceReference(
      request,
      endpoint,
      apiKey,
      item.price,
      promotion ? { promotion, component: index === 0 ? 'base' : 'seat', sandbox } : undefined,
    ),
  })));
  return Object.fromEntries(resolved.flatMap((item, index) => [
    ...(item.subscriptionItemId
      ? [[`${prefix}[${index}][id]`, item.subscriptionItemId]]
      : []),
    [`${prefix}[${index}][price]`, item.price],
    [`${prefix}[${index}][quantity]`, String(item.quantity ?? 1)],
  ]));
}

function stripeProration(
  value: SubscriptionChangeInput['proration'],
): string {
  if (value === 'alwaysInvoice') return 'always_invoice';
  if (value === 'none') return 'none';
  return 'create_prorations';
}

function minorToMicrounits(value: number): number {
  return value * 10_000;
}

function absoluteReturnUrl(returnTo: string, outcome: string): string {
  let url: URL;
  try {
    url = new URL(returnTo);
  } catch {
    throw new Error('Billing return URL must be an absolute HTTP(S) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Billing return URL must be an absolute HTTP(S) URL.');
  }
  url.searchParams.set('billing', outcome);
  return url.href;
}

function stripeApiUrl(endpoint: string, path: string): URL {
  let base: URL;
  try {
    base = new URL(endpoint);
  } catch {
    throw new Error('Stripe API endpoint must be an absolute HTTP(S) URL.');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error('Stripe API endpoint must be an absolute HTTP(S) URL.');
  }
  base.pathname = `${base.pathname.replace(/\/+$/u, '')}/${path.replace(/^\/+/, '')}`;
  base.search = '';
  base.hash = '';
  return base;
}

function stripeSignatureHeader(
  headers: Readonly<Record<string, string>>,
): string {
  const value = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === 'stripe-signature',
  )?.[1];
  if (!value) {
    throw new StripeWebhookAuthenticationError(
      'Missing stripe-signature header.',
    );
  }
  return value;
}

function stripeFirstSubscriptionItem(subscription: object): object | undefined {
  const items = Reflect.get(subscription, 'items');
  if (!items || typeof items !== 'object') return undefined;
  const data = Reflect.get(items, 'data');
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const first: unknown = data[0];
  return first && typeof first === 'object' ? first : undefined;
}

function stripeSubscriptionPeriodEnd(subscription: StripeSubscriptionResponse): number | undefined {
  if (typeof subscription.current_period_end === 'number' && Number.isSafeInteger(subscription.current_period_end)) {
    return subscription.current_period_end;
  }
  const first = stripeFirstSubscriptionItem(subscription);
  const itemEnd = first ? Reflect.get(first, 'current_period_end') : undefined;
  return typeof itemEnd === 'number' && Number.isSafeInteger(itemEnd) ? itemEnd : undefined;
}

function stripeHasManagedPaymentsEnabled(subscription: object): boolean {
  const settings = Reflect.get(subscription, 'managed_payments');
  return Boolean(settings && typeof settings === 'object' && Reflect.get(settings, 'enabled') === true);
}

function stripeHasCatalogItemMetadata(subscription: object): boolean {
  const items = Reflect.get(subscription, 'items');
  if (!items || typeof items !== 'object') return false;
  const records = Reflect.get(items, 'data');
  if (!Array.isArray(records) || records.length === 0) return false;
  return records.some((item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const price = Reflect.get(item, 'price');
    const metadata = price && typeof price === 'object' ? Reflect.get(price, 'metadata') : undefined;
    if (!metadata || typeof metadata !== 'object') return false;
    return Reflect.get(metadata, 'archimancy_price_component') !== undefined
      || Reflect.get(metadata, 'archimancy_plan_id') !== undefined
      || Reflect.get(metadata, 'archimancy_catalog') !== undefined;
  });
}

function stripeEvent(value: unknown, provider: string, sandbox: boolean): PaymentProviderEvent {
  if (!value || typeof value !== 'object') {
    throw new StripeWebhookPayloadError(
      'Stripe webhook payload must be an object.',
    );
  }
  const expectedLivemode = !sandbox;
  if (Reflect.get(value, 'livemode') !== expectedLivemode) {
    throw new StripeWebhookAuthenticationError(
      sandbox ? 'Stripe webhook is outside the sandbox.' : 'Stripe webhook is not a live-mode event.',
    );
  }
  const id = requiredString(value, 'id');
  const type = requiredString(value, 'type');
  if (
    type !== 'customer.subscription.created'
    && type !== 'customer.subscription.updated'
    && type !== 'customer.subscription.deleted'
    && type !== 'customer.subscription.paused'
    && type !== 'customer.subscription.resumed'
  ) {
    throw new StripeWebhookUnsupportedEventError(type);
  }
  const created = requiredNumber(value, 'created');
  const data = Reflect.get(value, 'data');
  const object = data && typeof data === 'object'
    ? Reflect.get(data, 'object')
    : undefined;
  if (!object || typeof object !== 'object') {
    throw new StripeWebhookPayloadError(
      'Stripe webhook data.object is required.',
    );
  }
  if (Reflect.get(object, 'livemode') !== expectedLivemode) {
    throw new StripeWebhookAuthenticationError(
      sandbox ? 'Stripe webhook object is outside the sandbox.' : 'Stripe webhook object is not in live mode.',
    );
  }
  const metadata = Reflect.get(object, 'metadata');
  const managed = sandbox
    ? stripeManagedSubscriptionItem(object, true)
    : stripeHasManagedPaymentsEnabled(object) && stripeHasCatalogItemMetadata(object)
      ? stripeManagedSubscriptionItem(object, false)
      : undefined;
  // Stripe API versions >= 2025-03-31.basil moved current_period_start/end off
  // the top-level Subscription object onto subscription.items.data[*].
  const periodSource = managed?.item ?? object;
  const fallbackPeriodSource = managed ? object : stripeFirstSubscriptionItem(object);
  const currentPeriodStart = Reflect.get(periodSource, 'current_period_start')
    ?? (fallbackPeriodSource ? Reflect.get(fallbackPeriodSource, 'current_period_start') : undefined);
  const currentPeriodEnd = Reflect.get(periodSource, 'current_period_end')
    ?? (fallbackPeriodSource ? Reflect.get(fallbackPeriodSource, 'current_period_end') : undefined);
  const status = requiredString(object, 'status');
  return {
    provider,
    id,
    customerId: requiredString(object, 'customer'),
    subscriptionId: requiredString(object, 'id'),
    principalScope: requiredString(metadata, 'principalScope'),
    plan: managed?.planId ?? requiredString(metadata, 'plan'),
    status: sandbox && status === 'unpaid' ? 'cancelled' : stripeSubscriptionStatus(status),
    occurredAt: new Date(created * 1000).toISOString(),
    periodStart: new Date(requiredUnixSeconds(currentPeriodStart) * 1000).toISOString(),
    periodEnd: new Date(requiredUnixSeconds(currentPeriodEnd) * 1000).toISOString(),
    rawType: type,
    ...(managed ? { catalog: managed.catalog } : {}),
    cancelAtPeriodEnd: Reflect.get(object, 'cancel_at_period_end') === true,
  };
}

function stripeSubscriptionStatus(
  status: string,
): PaymentProviderEvent['status'] {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'past_due' || status === 'unpaid') return 'pastDue';
  return 'cancelled';
}

function requiredString(value: unknown, key: string): string {
  const field = value && typeof value === 'object'
    ? Reflect.get(value, key)
    : undefined;
  if (typeof field !== 'string' || field.length === 0) {
    throw new StripeWebhookPayloadError(
      `Stripe webhook ${key} must be a non-empty string.`,
    );
  }
  return field;
}

function requiredNumber(value: unknown, key: string): number {
  const field = value && typeof value === 'object'
    ? Reflect.get(value, key)
    : undefined;
  if (typeof field !== 'number' || !Number.isSafeInteger(field)) {
    throw new StripeWebhookPayloadError(
      `Stripe webhook ${key} must be an integer.`,
    );
  }
  return field;
}

function requiredUnixSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new StripeWebhookPayloadError(
      'Stripe subscription period must be an integer timestamp.',
    );
  }
  return value;
}

interface StripeCatalogProduct {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly tax_code: string | null;
  readonly statement_descriptor?: string | null;
  readonly livemode: boolean;
  readonly metadata: Readonly<Record<string, string>>;
}
interface StripeCatalogPrice {
  readonly id: string;
  readonly product: string;
  readonly currency: string;
  readonly unit_amount: number;
  readonly recurring: { readonly interval: string; readonly interval_count: number };
  readonly active: boolean;
  readonly livemode: boolean;
  readonly metadata: Readonly<Record<string, string>>;
}

interface StripeCatalogCoupon {
  readonly id: string;
  readonly livemode: boolean;
  readonly valid: boolean;
  readonly name?: string | null;
  readonly duration: string;
  readonly duration_in_months?: number | null;
  readonly percent_off?: number | null;
  readonly amount_off?: number | null;
  readonly currency?: string | null;
  readonly max_redemptions?: number | null;
  readonly times_redeemed?: number | null;
  readonly redeem_by?: number | null;
  readonly applies_to?: { readonly products: readonly string[] };
  readonly metadata?: Readonly<Record<string, string>>;
}

interface StripeCatalogPromotion {
  readonly id: string;
  readonly livemode: boolean;
  readonly active: boolean;
  readonly code: string;
  readonly expires_at?: number | null;
  readonly max_redemptions?: number | null;
  readonly times_redeemed?: number | null;
  readonly promotion?: { readonly type?: string; readonly coupon?: string | { readonly id?: string } | null };
  readonly coupon?: string | { readonly id?: string } | null;
  readonly restrictions?: {
    readonly first_time_transaction?: boolean;
    readonly minimum_amount?: number | null;
    readonly minimum_amount_currency?: string | null;
  };
  readonly metadata?: Readonly<Record<string, string>>;
}

function stripePromotionCouponId(promotion: StripeCatalogPromotion): string | undefined {
  const nested = promotion.promotion?.type === undefined || promotion.promotion.type === 'coupon'
    ? promotion.promotion?.coupon
    : undefined;
  const candidate = nested ?? promotion.coupon;
  if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  if (candidate && typeof candidate === 'object' && typeof candidate.id === 'string' && candidate.id.length > 0) {
    return candidate.id;
  }
  return undefined;
}

function normalizeStripeMetadata(
  value: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function stripeMetadataForm(
  metadata: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  if (!metadata) return {};
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => [`metadata[${key}]`, value]),
  );
}

function parseIsoUnixSeconds(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Stripe ${field} must be a valid ISO-8601 timestamp.`);
  }
  return Math.floor(parsed / 1000);
}

function normalizeCurrencyCode(value: string, field: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z]{3}$/u.test(normalized)) {
    throw new Error(`Stripe ${field} must be a 3-letter ISO currency code.`);
  }
  return normalized;
}

function normalizeStripeCoupon(
  coupon: StripeCatalogCoupon,
  providerId: string,
  expectedLivemode: boolean,
): BillingCoupon {
  assertStripeLivemode('coupon', coupon.livemode, expectedLivemode);
  if (coupon.duration !== 'once' && coupon.duration !== 'repeating' && coupon.duration !== 'forever') {
    throw new Error(`Stripe coupon returned unsupported duration ${JSON.stringify(coupon.duration)}.`);
  }
  return {
    provider: providerId,
    id: coupon.id,
    ...(typeof coupon.name === 'string' && coupon.name.length > 0 ? { name: coupon.name } : {}),
    duration: coupon.duration,
    ...(typeof coupon.duration_in_months === 'number' ? { durationInMonths: coupon.duration_in_months } : {}),
    ...(typeof coupon.percent_off === 'number' ? { percentOff: coupon.percent_off } : {}),
    ...(typeof coupon.amount_off === 'number' ? { amountOff: coupon.amount_off } : {}),
    ...(typeof coupon.currency === 'string' && coupon.currency.length > 0 ? { currency: coupon.currency } : {}),
    ...(typeof coupon.max_redemptions === 'number' ? { maxRedemptions: coupon.max_redemptions } : {}),
    timesRedeemed: typeof coupon.times_redeemed === 'number' ? coupon.times_redeemed : 0,
    ...(typeof coupon.redeem_by === 'number' ? { redeemBy: new Date(coupon.redeem_by * 1000).toISOString() } : {}),
    valid: coupon.valid === true,
    livemode: coupon.livemode,
    metadata: normalizeStripeMetadata(coupon.metadata),
  };
}

function normalizeStripePromotionCode(
  promotion: StripeCatalogPromotion,
  providerId: string,
  expectedLivemode: boolean,
): BillingPromotionCode {
  assertStripeLivemode('promotion code', promotion.livemode, expectedLivemode);
  const couponId = stripePromotionCouponId(promotion);
  if (!couponId) {
    throw new Error('Stripe promotion code response did not include a coupon identifier.');
  }
  return {
    provider: providerId,
    id: promotion.id,
    code: promotion.code,
    couponId,
    active: promotion.active === true,
    timesRedeemed: typeof promotion.times_redeemed === 'number' ? promotion.times_redeemed : 0,
    ...(typeof promotion.max_redemptions === 'number' ? { maxRedemptions: promotion.max_redemptions } : {}),
    ...(typeof promotion.expires_at === 'number' ? { expiresAt: new Date(promotion.expires_at * 1000).toISOString() } : {}),
    ...(typeof promotion.restrictions?.first_time_transaction === 'boolean'
      ? { firstTimeTransaction: promotion.restrictions.first_time_transaction }
      : {}),
    ...(typeof promotion.restrictions?.minimum_amount === 'number'
      ? { minimumAmount: promotion.restrictions.minimum_amount }
      : {}),
    ...(typeof promotion.restrictions?.minimum_amount_currency === 'string'
      && promotion.restrictions.minimum_amount_currency.length > 0
      ? { minimumAmountCurrency: promotion.restrictions.minimum_amount_currency }
      : {}),
    livemode: promotion.livemode,
    metadata: normalizeStripeMetadata(promotion.metadata),
  };
}

function validateStripePromotionCodeId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[/?#\s]|\.\./u.test(trimmed)) {
    throw new Error('Stripe promotionCodeId must be a non-empty identifier without /, ?, #, whitespace, or "..".');
  }
  return trimmed;
}

function stripeDeterministicIdempotencyKey(
  prefix: string,
  sandbox: boolean,
  form: Readonly<Record<string, string>>,
  extra?: string,
): string {
  const sortedEntries = Object.entries(form).sort(([a], [b]) => a.localeCompare(b));
  const payload = extra === undefined ? [sandbox, sortedEntries] : [sandbox, extra, sortedEntries];
  return `${prefix}_${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32)}`;
}

async function createStripeCoupon(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  input: BillingCouponCreateInput,
  providerId: string,
  sandbox: boolean,
): Promise<BillingCoupon> {
  if (input.duration !== 'once' && input.duration !== 'repeating' && input.duration !== 'forever') {
    throw new Error('Stripe coupon duration must be once, repeating, or forever.');
  }
  if (input.duration === 'repeating') {
    if (!Number.isSafeInteger(input.durationInMonths) || (input.durationInMonths ?? 0) < 1) {
      throw new Error('Stripe repeating coupons require a positive integer durationInMonths.');
    }
  } else if (input.durationInMonths !== undefined) {
    throw new Error('Stripe durationInMonths is only valid when duration is repeating.');
  }
  const hasPercent = input.percentOff !== undefined;
  const hasAmount = input.amountOff !== undefined;
  if (hasPercent === hasAmount) {
    throw new Error('Stripe coupons require exactly one of percentOff or amountOff.');
  }
  if (hasPercent && (typeof input.percentOff !== 'number' || !Number.isFinite(input.percentOff) || input.percentOff <= 0 || input.percentOff > 100)) {
    throw new Error('Stripe coupon percentOff must be greater than 0 and at most 100.');
  }
  if (hasAmount) {
    if (!Number.isSafeInteger(input.amountOff) || (input.amountOff ?? 0) < 1) {
      throw new Error('Stripe coupon amountOff must be a positive integer.');
    }
    if (!input.currency) {
      throw new Error('Stripe coupon currency is required when amountOff is set.');
    }
  }
  const currency = hasAmount && input.currency ? normalizeCurrencyCode(input.currency, 'coupon currency') : undefined;
  if (input.maxRedemptions !== undefined && (!Number.isSafeInteger(input.maxRedemptions) || input.maxRedemptions < 1)) {
    throw new Error('Stripe coupon maxRedemptions must be a positive integer.');
  }
  if (input.id !== undefined && !input.id.trim()) {
    throw new Error('Stripe coupon id must be non-empty when provided.');
  }
  const redeemBy = input.redeemBy !== undefined ? parseIsoUnixSeconds(input.redeemBy, 'coupon redeemBy') : undefined;
  const form: Record<string, string> = {
    duration: input.duration,
    ...(input.id !== undefined ? { id: input.id.trim() } : {}),
    ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    ...(input.durationInMonths !== undefined ? { duration_in_months: String(input.durationInMonths) } : {}),
    ...(hasPercent ? { percent_off: String(input.percentOff) } : {}),
    ...(hasAmount ? { amount_off: String(input.amountOff) } : {}),
    ...(currency ? { currency } : {}),
    ...(input.maxRedemptions !== undefined ? { max_redemptions: String(input.maxRedemptions) } : {}),
    ...(redeemBy !== undefined ? { redeem_by: String(redeemBy) } : {}),
    ...stripeMetadataForm(input.metadata),
  };
  if (input.appliesToProducts) {
    input.appliesToProducts.forEach((productId, index) => {
      if (!productId.trim()) throw new Error('Stripe coupon appliesToProducts entries must be non-empty.');
      form[`applies_to[products][${index}]`] = productId.trim();
    });
  }
  const idempotencyKey = input.idempotencyKey?.trim()
    || stripeDeterministicIdempotencyKey('archimancy_coupon', sandbox, form);
  const coupon = await stripeForm<StripeCatalogCoupon>(request, endpoint, '/coupons', apiKey, idempotencyKey, form);
  return normalizeStripeCoupon(coupon, providerId, !sandbox);
}

async function createStripePromotionCode(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  input: BillingPromotionCodeCreateInput,
  providerId: string,
  sandbox: boolean,
): Promise<BillingPromotionCode> {
  const couponId = input.couponId.trim();
  const code = input.code.trim();
  if (!couponId) throw new Error('Stripe promotion code couponId must be non-empty.');
  if (!code) throw new Error('Stripe promotion code must be non-empty.');
  if (input.maxRedemptions !== undefined && (!Number.isSafeInteger(input.maxRedemptions) || input.maxRedemptions < 1)) {
    throw new Error('Stripe promotion code maxRedemptions must be a positive integer.');
  }
  const expiresAt = input.expiresAt !== undefined ? parseIsoUnixSeconds(input.expiresAt, 'promotion code expiresAt') : undefined;
  const hasMinAmount = input.minimumAmount !== undefined;
  const hasMinCurrency = input.minimumAmountCurrency !== undefined;
  if (hasMinAmount !== hasMinCurrency) {
    throw new Error('Stripe promotion code minimumAmount and minimumAmountCurrency must be provided together.');
  }
  if (hasMinAmount && (!Number.isSafeInteger(input.minimumAmount) || (input.minimumAmount ?? 0) < 1)) {
    throw new Error('Stripe promotion code minimumAmount must be a positive integer.');
  }
  const minCurrency = hasMinCurrency && input.minimumAmountCurrency
    ? normalizeCurrencyCode(input.minimumAmountCurrency, 'promotion code minimumAmountCurrency')
    : undefined;
  const form: Record<string, string> = {
    'promotion[type]': 'coupon',
    'promotion[coupon]': couponId,
    code,
    ...(input.active !== undefined ? { active: input.active ? 'true' : 'false' } : {}),
    ...(input.maxRedemptions !== undefined ? { max_redemptions: String(input.maxRedemptions) } : {}),
    ...(expiresAt !== undefined ? { expires_at: String(expiresAt) } : {}),
    ...(input.firstTimeTransaction !== undefined
      ? { 'restrictions[first_time_transaction]': input.firstTimeTransaction ? 'true' : 'false' }
      : {}),
    ...(hasMinAmount ? { 'restrictions[minimum_amount]': String(input.minimumAmount) } : {}),
    ...(minCurrency ? { 'restrictions[minimum_amount_currency]': minCurrency } : {}),
    ...stripeMetadataForm(input.metadata),
  };
  const idempotencyKey = input.idempotencyKey?.trim()
    || stripeDeterministicIdempotencyKey('archimancy_promo', sandbox, form);
  const promotion = await stripeForm<StripeCatalogPromotion>(
    request, endpoint, '/promotion_codes', apiKey, idempotencyKey, form,
  );
  return normalizeStripePromotionCode(promotion, providerId, !sandbox);
}

async function updateStripePromotionCode(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  input: BillingPromotionCodeUpdateInput,
  providerId: string,
  sandbox: boolean,
): Promise<BillingPromotionCode> {
  const promotionCodeId = validateStripePromotionCodeId(input.promotionCodeId);
  if (input.active === undefined && input.metadata === undefined) {
    throw new Error('Stripe promotion code update requires active or metadata.');
  }
  const form: Record<string, string> = {
    ...(input.active !== undefined ? { active: input.active ? 'true' : 'false' } : {}),
    ...stripeMetadataForm(input.metadata),
  };
  // Updates are mutable: a fresh key lets a later toggle restore a prior state
  // unless the caller supplies an explicit idempotency key for one retryable request.
  const idempotencyKey = input.idempotencyKey?.trim() || randomUUID();
  const promotion = await stripeForm<StripeCatalogPromotion>(
    request,
    endpoint,
    `/promotion_codes/${encodeURIComponent(promotionCodeId)}`,
    apiKey,
    idempotencyKey,
    form,
  );
  return normalizeStripePromotionCode(promotion, providerId, !sandbox);
}

async function listStripePromotionCodes(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  input: BillingPromotionCodeListInput | undefined,
  providerId: string,
  sandbox: boolean,
): Promise<readonly BillingPromotionCode[]> {
  const limit = input?.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Stripe promotion code list limit must be an integer between 1 and 100.');
  }
  if (input?.code !== undefined && !input.code.trim()) {
    throw new Error('Stripe promotion code filter must be non-empty when provided.');
  }
  if (input?.couponId !== undefined && !input.couponId.trim()) {
    throw new Error('Stripe promotion code couponId filter must be non-empty when provided.');
  }
  const search: Record<string, string> = {
    limit: String(limit),
    ...(input?.code !== undefined ? { code: input.code.trim() } : {}),
    ...(input?.couponId !== undefined ? { coupon: input.couponId.trim() } : {}),
    ...(input?.active !== undefined ? { active: input.active ? 'true' : 'false' } : {}),
  };
  const response = await stripeGet<{ readonly data?: readonly StripeCatalogPromotion[] }>(
    request, endpoint, '/promotion_codes', apiKey, search,
  );
  if (!Array.isArray(response.data)) {
    throw new Error('Stripe did not return a promotion code list.');
  }
  return response.data.map((promotion) => normalizeStripePromotionCode(promotion, providerId, !sandbox));
}

const stripeProductIdentity = (key: string, sandbox: boolean) =>
  `${sandbox ? 'archimancy_test' : 'archimancy'}_${key}`;

type BillingDiscount = Exclude<BillingPlanPromotion['benefit'], { kind: 'trial' }>;

function stripeCatalogDiscount(
  promotion: BillingCheckoutPromotion,
  benefit: BillingDiscount,
  sandbox: boolean,
) {
  const { catalog, planId, name, interval, currency, window, eligibility } = promotion;
  const { duration } = benefit;
  // Stripe counts calendar months. An annual billing period occupies twelve of them.
  const months = duration.kind === 'periods' ? duration.periods * (interval === 'year' ? 12 : 1) : null;
  const terms = {
    name, duration: duration.kind === 'periods' ? 'repeating' : duration.kind,
    duration_in_months: months,
    percent_off: benefit.kind === 'percent' ? benefit.percentOff : null,
    amount_off: benefit.kind === 'fixed' ? benefit.amountOff : null,
    currency: benefit.kind === 'fixed' ? currency : null,
    redeem_by: Date.parse(window.endsAt) / 1000,
  };
  const digest = createHash('sha256')
    .update(JSON.stringify([catalog, planId, interval, window.startsAt, eligibility, terms])).digest('hex');
  return {
    couponId: `${sandbox ? 'archimancy_test_launch' : 'archimancy_launch'}_${digest.slice(0, 32)}`,
    code: `LAUNCH-${digest.slice(0, 20).toUpperCase()}`,
    productId: stripeProductIdentity(`${catalog}_${planId}_base`, sandbox),
    terms,
    metadata: { archimancy_catalog: catalog, archimancy_plan_id: planId, archimancy_promotion_key: digest },
  };
}

type StripeCatalogDiscount = ReturnType<typeof stripeCatalogDiscount>;

function assertStripeLivemode(
  kind: string,
  actual: boolean | undefined,
  expectedLivemode: boolean,
): void {
  if (actual !== expectedLivemode) {
    throw new Error(
      `Stripe ${kind} livemode (${String(actual)}) does not match expected ${expectedLivemode ? 'live' : 'test'} mode.`,
    );
  }
}

function belongsToStripeCatalogDiscount(
  value: StripeCatalogCoupon | StripeCatalogPromotion,
  discount: StripeCatalogDiscount,
  expectedLivemode: boolean,
) {
  return value.livemode === expectedLivemode
    && Object.entries(discount.metadata).every(([key, expected]) => value.metadata?.[key] === expected);
}

async function readStripeCatalogCoupon(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  discount: StripeCatalogDiscount,
  expectedLivemode: boolean,
) {
  let coupon: StripeCatalogCoupon;
  try {
    coupon = await stripeGet<StripeCatalogCoupon>(request, endpoint, `/coupons/${discount.couponId}`, apiKey, { 'expand[]': 'applies_to' });
  } catch (error) {
    if (error instanceof StripeGetError && error.status === 404) return undefined;
    throw error;
  }
  assertStripeLivemode('coupon', coupon.livemode, expectedLivemode);
  if (!belongsToStripeCatalogDiscount(coupon, discount, expectedLivemode) || coupon.id !== discount.couponId || coupon.valid !== true
    || !Object.entries(discount.terms).every(([key, expected]) => (Reflect.get(coupon, key) ?? null) === expected)
    || coupon.applies_to?.products.length !== 1 || coupon.applies_to.products[0] !== discount.productId) {
    throw new Error('The Stripe coupon differs from the requested catalog promotion.');
  }
  return coupon;
}

async function readStripeCatalogPromotion(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  discount: StripeCatalogDiscount,
  expectedLivemode: boolean,
) {
  const { data } = await stripeGet<{ readonly data: readonly StripeCatalogPromotion[] }>(request, endpoint, '/promotion_codes', apiKey, { code: discount.code, active: 'true', limit: '2' });
  const promotion = data[0];
  if (promotion) {
    assertStripeLivemode('promotion code', promotion.livemode, expectedLivemode);
    if (data.length !== 1 || !belongsToStripeCatalogDiscount(promotion, discount, expectedLivemode) || promotion.active !== true
      || promotion.code.toUpperCase() !== discount.code || promotion.expires_at !== discount.terms.redeem_by
      || (promotion.promotion?.type !== undefined && promotion.promotion.type !== 'coupon')
      || stripePromotionCouponId(promotion) !== discount.couponId
      || promotion.restrictions?.first_time_transaction !== true) {
      throw new Error('The Stripe promotion code differs from the requested catalog promotion.');
    }
  }
  return promotion;
}

async function stripeHasPriorSubscription(request: StripeFetch, endpoint: string, apiKey: string, customer?: string) {
  if (!customer) return false;
  // Includes cancelled subscriptions and free trials, even while the webhook projection catches up.
  const history = await stripeGet<{ readonly data: readonly object[] }>(
    request, endpoint, '/subscriptions', apiKey, { customer, status: 'all', limit: '1' },
  );
  if (!Array.isArray(history.data)) throw new Error('Stripe did not return subscription history.');
  return history.data.length > 0;
}

async function stripeCheckoutPromotionFields(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  offer: BillingCheckoutPromotion,
  sandbox: boolean,
): Promise<Readonly<Record<string, string>>> {
  const { benefit } = offer;
  if (benefit.kind === 'trial') return { 'subscription_data[trial_period_days]': String(benefit.days) };
  const expectedLivemode = !sandbox;
  const discount = stripeCatalogDiscount(offer, benefit, sandbox);
  const coupon = await readStripeCatalogCoupon(request, endpoint, apiKey, discount, expectedLivemode);
  const promotion = await readStripeCatalogPromotion(request, endpoint, apiKey, discount, expectedLivemode);
  if (!coupon || !promotion) throw new Error('Sync the Stripe catalog promotion before starting Checkout.');
  return { 'discounts[0][promotion_code]': promotion.id };
}

async function syncStripeCatalog(
  request: StripeFetch,
  endpoint: string,
  apiKey: string,
  catalog: BillingPlanCatalog,
  operation: 'plan' | 'apply',
  at: Date,
  sandbox: boolean,
): Promise<readonly BillingCatalogSyncAction[]> {
  const expectedLivemode = !sandbox;
  const desired = billingCatalogRecurringPrices(defineBillingPlanCatalog(catalog));
  const products = new Map<string, typeof desired[number]>();
  for (const price of desired) products.set(price.productKey, price);
  const changes: { readonly action: BillingCatalogSyncAction; readonly apply: () => Promise<unknown> }[] = [];
  function binding(planId: string, component: string) {
    return {
      'metadata[archimancy_catalog]': catalog.namespace,
      'metadata[archimancy_plan_id]': planId,
      'metadata[archimancy_price_component]': component,
    };
  }
  function owned(value: StripeCatalogProduct | StripeCatalogPrice, planId: string, component: string) {
    return value.livemode === expectedLivemode && value.metadata.archimancy_catalog === catalog.namespace
      && value.metadata.archimancy_plan_id === planId && value.metadata.archimancy_price_component === component;
  }
  for (const [key, { planId, component, productName, taxCode, statementDescriptor }] of products) {
    if (!taxCode) throw new Error('Managed Payments catalog products require a tax code.');
    const id = stripeProductIdentity(key, sandbox);
    const { data } = await stripeGet<{ readonly data: readonly StripeCatalogProduct[] }>(
      request, endpoint, '/products', apiKey, { 'ids[]': id, limit: '2' },
    );
    const product = data[0];
    if (product) assertStripeLivemode('product', product.livemode, expectedLivemode);
    if (product && (data.length > 1 || product.id !== id || !owned(product, planId, component)))
      throw new Error('The Stripe product identifier belongs to a different catalog.');
    if (product?.active && product.name === productName && product.tax_code === taxCode
      && (statementDescriptor === undefined || product.statement_descriptor === statementDescriptor)) continue;
    const target = product ? `/products/${encodeURIComponent(id)}` : '/products';
    changes.push({
      action: { operation: product ? 'update-product' : 'create-product', planId, key,
        ...(statementDescriptor ? { statementDescriptor } : {}) },
      // Updating only sets fields on an existing ID. A new request key lets
      // a later catalog revision restore a descriptor used earlier.
      apply: async () => {
        const result = await stripeForm<StripeCatalogProduct>(request, endpoint, target, apiKey,
          product ? randomUUID() : createHash('sha256').update(JSON.stringify([id, productName, taxCode, statementDescriptor])).digest('hex'), {
            ...(!product ? { id } : {}), name: productName, tax_code: taxCode, active: 'true', ...binding(planId, component),
            ...(statementDescriptor ? { statement_descriptor: statementDescriptor } : {}),
          });
        assertStripeLivemode('product', result.livemode, expectedLivemode);
        return result;
      },
    });
  }
  for (const { productKey, component, lookupKey, planId, interval, currency, unitAmount } of desired) {
    const productId = stripeProductIdentity(productKey, sandbox);
    const { data } = await stripeGet<{ readonly data: readonly StripeCatalogPrice[] }>(
      request, endpoint, '/prices', apiKey, { 'lookup_keys[]': lookupKey, limit: '2' },
    );
    const price = data[0];
    if (price) {
      assertStripeLivemode('price', price.livemode, expectedLivemode);
      if (data.length > 1 || !owned(price, planId, component) || price.product !== productId || !price.active
        || price.currency !== currency || price.unit_amount !== unitAmount
        || price.recurring?.interval !== interval || price.recurring.interval_count !== 1)
        throw new Error('The Stripe lookup key differs from the requested catalog price.');
      continue;
    }
    changes.push({
      action: { operation: 'create-price', planId, key: lookupKey, amount: unitAmount, currency },
      apply: async () => {
        const result = await stripeForm<StripeCatalogPrice>(request, endpoint, '/prices', apiKey, lookupKey, {
          product: productId, unit_amount: String(unitAmount), currency,
          'recurring[interval]': interval, tax_behavior: 'exclusive', lookup_key: lookupKey, ...binding(planId, component),
        });
        assertStripeLivemode('price', result.livemode, expectedLivemode);
        return result;
      },
    });
  }
  for (const offer of billingCatalogPromotions(catalog)) {
    const { planId, interval, window, benefit } = offer;
    if (benefit.kind === 'trial' || Date.parse(window.endsAt) <= at.valueOf()) continue;
    const discount = stripeCatalogDiscount(offer, benefit, sandbox);
    const coupon = await readStripeCatalogCoupon(request, endpoint, apiKey, discount, expectedLivemode);
    const promotion = await readStripeCatalogPromotion(request, endpoint, apiKey, discount, expectedLivemode);
    const metadata = Object.fromEntries(Object.entries(discount.metadata).map(([key, value]) => [`metadata[${key}]`, value]));
    const terms = Object.fromEntries(Object.entries(discount.terms)
      .flatMap(([key, value]) => value === null ? [] : [[key, String(value)]]));
    const offerFields = { planId, interval, ...window };
    if (!coupon) changes.push({
      action: {
        operation: 'create-coupon', key: discount.couponId, ...offerFields, duration: benefit.duration.kind,
        ...(benefit.duration.kind === 'periods' ? { periods: benefit.duration.periods } : {}),
        ...(benefit.kind === 'percent' ? { percentOff: benefit.percentOff } : { amount: benefit.amountOff, currency: offer.currency }),
      },
      apply: async () => {
        const result = await stripeForm<StripeCatalogCoupon>(request, endpoint, '/coupons', apiKey, discount.couponId, {
          id: discount.couponId, ...terms, 'applies_to[products][0]': discount.productId, ...metadata,
        });
        assertStripeLivemode('coupon', result.livemode, expectedLivemode);
        return result;
      },
    });
    if (!promotion) changes.push({
      action: { operation: 'create-promotion-code', key: discount.code, ...offerFields },
      apply: async () => {
        const result = await stripeForm<StripeCatalogPromotion>(request, endpoint, '/promotion_codes', apiKey, discount.code, {
          code: discount.code, 'promotion[type]': 'coupon', 'promotion[coupon]': discount.couponId,
          'restrictions[first_time_transaction]': 'true', expires_at: String(discount.terms.redeem_by), ...metadata,
        });
        assertStripeLivemode('promotion code', result.livemode, expectedLivemode);
        return result;
      },
    });
  }
  if (operation === 'apply') for (const change of changes) await change.apply();
  return changes.map(change => change.action);
}

function stripeManagedSubscriptionItem(
  subscription: object,
  sandbox: boolean,
): { readonly item: object; readonly planId: string; readonly catalog: string } {
  const settings = Reflect.get(subscription, 'managed_payments');
  const items = Reflect.get(subscription, 'items');
  if (!settings || typeof settings !== 'object' || Reflect.get(settings, 'enabled') !== true
    || !items || typeof items !== 'object' || Reflect.get(items, 'has_more') === true)
    throw new StripeWebhookPayloadError('Stripe webhook needs a complete Managed Payments subscription.');
  const records = Reflect.get(items, 'data');
  if (!Array.isArray(records) || records.length < 1 || records.length > 2)
    throw new StripeWebhookPayloadError('Stripe subscription needs one base price and an optional seat price.');
  const selection: { item: object; planId: string; component: string; catalog: string }[] = [];
  for (const item of records) {
    if (!item || typeof item !== 'object') throw new StripeWebhookPayloadError('Stripe subscription item is invalid.');
    const price = Reflect.get(item, 'price');
    const metadata = price && typeof price === 'object' ? Reflect.get(price, 'metadata') : undefined;
    const component = requiredString(metadata, 'archimancy_price_component');
    const planId = requiredString(metadata, 'archimancy_plan_id');
    const catalog = requiredString(metadata, 'archimancy_catalog');
    if (Reflect.get(price, 'livemode') !== !sandbox || (component !== 'base' && component !== 'seat'))
      throw new StripeWebhookPayloadError(
        sandbox
          ? 'Stripe subscription item does not belong to a sandbox plan.'
          : 'Stripe subscription item does not belong to a live plan.',
      );
    selection.push({ item, planId, component, catalog });
  }
  const base = selection.find(entry => entry.component === 'base');
  if (!base || Reflect.get(base.item, 'quantity') !== 1 || selection.some(entry => entry.planId !== base.planId
    || entry.catalog !== base.catalog || (entry !== base && entry.component !== 'seat')))
    throw new StripeWebhookPayloadError('Stripe subscription base and seat prices must belong to the same plan.');
  return base;
}
