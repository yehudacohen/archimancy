import type {
  ApplicationPaymentProvider, BillingProviderDispatchResult, BillingUsageReport, BillingUsageReportInput,
  PaymentCheckout, PaymentCheckoutInput, PaymentPortal, PaymentPortalInput,
  SubscriptionCancellationInput, SubscriptionCancellationResult, SubscriptionChangeInput,
  SubscriptionChangePreview, SubscriptionChangeResult, SubscriptionEffectProviderObservation,
} from './index.js';
import { bindApplicationPaymentProviderRuntime } from './runtime-contract.js';

// Runtime-only simulated adapter. Authoring re-exports this exact object; no
// provider constructor, schema/module registration or authoring barrel executes.
export interface LocalPaymentProviderOptions {
  readonly origin?: string;
  readonly clock?: () => Date;
}

export const LocalPayments = Object.freeze({
  simulated(
    options: LocalPaymentProviderOptions = {},
  ): ApplicationPaymentProvider {
    const origin = options.origin ?? 'http://127.0.0.1:3000';
    const clock = options.clock ?? (() => new Date());
    const localSubscriptionEffects = new Set<string>();
    const provider: ApplicationPaymentProvider = {
      provider: 'local',
      kind: 'local-simulated',
      mode: 'simulated',
      capabilities: {
        checkout: true,
        portal: true,
        subscriptionChanges: true,
        scheduledChanges: true,
        meteredUsage: true,
      },
      async startCheckout(
        input: PaymentCheckoutInput,
      ): Promise<PaymentCheckout> {
        const key = stableLocalPaymentId(
          input.principalScope,
          input.plan,
          input.idempotencyKey,
        );
        return {
          provider: 'local',
          providerCustomerId: `local_customer_${stableLocalPaymentId(input.principalScope)}`,
          providerCheckoutId: `local_checkout_${key}`,
          url: `${origin}/billing/simulated/checkout/${key}`,
          mode: 'simulated',
          expiresAt: new Date(clock().getTime() + 15 * 60_000).toISOString(),
        };
      },
      async openPortal(input: PaymentPortalInput): Promise<PaymentPortal> {
        return {
          provider: 'local',
          url: `${origin}/billing/simulated/portal/${stableLocalPaymentId(
            input.principalScope,
            input.idempotencyKey,
          )}`,
          mode: 'simulated',
        };
      },
      async previewSubscriptionChange(
        input: SubscriptionChangeInput,
      ): Promise<SubscriptionChangePreview> {
        const effectiveAt = input.timing === 'immediate'
          ? clock().toISOString()
          : new Date(clock().getTime() + 30 * 86_400_000).toISOString();
        return {
          provider: 'local',
          currency: 'usd',
          amountDueMicrounits: 0,
          totalMicrounits: 0,
          effectiveAt,
          lines: input.items.map((item) => ({
            description: `Simulated change to ${item.price}`,
            amountMicrounits: 0,
          })),
        };
      },
      async changeSubscription(
        input: SubscriptionChangeInput,
      ): Promise<SubscriptionChangeResult> {
        return {
          provider: 'local',
          providerSubscriptionId: input.providerSubscriptionId,
          state: input.timing === 'immediate' ? 'applied' : 'scheduled',
          effectiveAt: input.timing === 'immediate'
            ? clock().toISOString()
            : new Date(clock().getTime() + 30 * 86_400_000).toISOString(),
        };
      },
      async cancelSubscription(
        input: SubscriptionCancellationInput,
      ): Promise<SubscriptionCancellationResult> {
        return {
          provider: 'local',
          providerSubscriptionId: input.providerSubscriptionId,
          cancelled: true,
          effectiveAt: input.timing === 'immediate'
            ? clock().toISOString()
            : new Date(clock().getTime() + 30 * 86_400_000).toISOString(),
        };
      },
      async dispatchSubscriptionChange(input): Promise<BillingProviderDispatchResult<SubscriptionChangeResult>> {
        try {
          const result = await provider.changeSubscription?.(input);
          if (!result) return { providerCallEntered: false, error: 'Local change method is unavailable.' };
          localSubscriptionEffects.add(input.idempotencyKey);
          return { providerCallEntered: true, outcome: 'applied', result };
        } catch (error) {
          return { providerCallEntered: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      async dispatchSubscriptionCancellation(input): Promise<BillingProviderDispatchResult<SubscriptionCancellationResult>> {
        try {
          const result = await provider.cancelSubscription?.(input);
          if (!result) return { providerCallEntered: false, error: 'Local cancellation method is unavailable.' };
          localSubscriptionEffects.add(input.idempotencyKey);
          return { providerCallEntered: true, outcome: 'applied', result };
        } catch (error) {
          return { providerCallEntered: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      async observeSubscriptionChange(input): Promise<SubscriptionEffectProviderObservation> {
        return localSubscriptionEffects.has(input.idempotencyKey)
          ? { state: 'applied', providerReference: input.providerSubscriptionId, effectiveAt: clock().toISOString() }
          : { state: 'not_found' };
      },
      async observeSubscriptionCancellation(input): Promise<SubscriptionEffectProviderObservation> {
        return localSubscriptionEffects.has(input.idempotencyKey)
          ? { state: 'applied', providerReference: input.providerSubscriptionId, effectiveAt: clock().toISOString() }
          : { state: 'not_found' };
      },
      async resumeSubscription(
        input: Omit<SubscriptionCancellationInput, 'timing'>,
      ): Promise<SubscriptionCancellationResult> {
        return {
          provider: 'local',
          providerSubscriptionId: input.providerSubscriptionId,
          cancelled: false,
          effectiveAt: clock().toISOString(),
        };
      },
      async reportUsage(
        input: BillingUsageReportInput,
      ): Promise<BillingUsageReport> {
        return {
          provider: 'local',
          providerEventId: `local_usage_${stableLocalPaymentId(
            input.principalScope,
            input.meter,
            input.idempotencyKey,
          )}`,
          idempotencyKey: input.idempotencyKey,
          acceptedAt: clock().toISOString(),
        };
      },
    };
    if (options.clock) return Object.freeze(provider);
    return Object.freeze(bindApplicationPaymentProviderRuntime(provider, {
      env: {
        ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'local',
        ARCHIMANCY_PAYMENT_ORIGIN: origin,
      },
    }));
  },
});

function stableLocalPaymentId(...parts: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const character of parts.join('\0')) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

