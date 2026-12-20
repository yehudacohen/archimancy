import type {
  ApplicationNotificationDeliveryInput,
  ApplicationNotificationDeliveryReceipt,
  ApplicationNotificationRateLimits,
  CapturedApplicationNotification,
  InspectableApplicationNotificationDeliveryProvider,
} from './index.js';
import { createApplicationNotificationDeliveryGate, notificationDigest } from './delivery-core.js';

export interface LocalNotificationDeliveryOptions {
  readonly clock?: () => Date;
  readonly provider?: string;
  readonly rateLimits?: ApplicationNotificationRateLimits;
}

export const LocalNotificationDelivery = Object.freeze({
  inspectable(
    options: LocalNotificationDeliveryOptions = {},
  ): InspectableApplicationNotificationDeliveryProvider {
    const delivered = new Map<string, CapturedApplicationNotification>();
    const clock = options.clock ?? (() => new Date());
    const provider = options.provider ?? 'local';
    const gate = createApplicationNotificationDeliveryGate({
      clock,
      ...(options.rateLimits ? { rateLimits: options.rateLimits } : {}),
    });
    // typecast: literal discriminants preserve the provider's exact public mode and receipt states.
    return Object.freeze({
      provider,
      kind: 'local-inspectable',
      mode: 'inspectable',
      async deliver(input: ApplicationNotificationDeliveryInput) {
        return gate.deliver(input, async (normalized) => {
          const receipt: ApplicationNotificationDeliveryReceipt = Object.freeze({
            provider,
            messageId: `local_${notificationDigest(normalized).slice(0, 32)}`,
            idempotencyKey: normalized.idempotencyKey,
            state: 'queued',
            observedAt: clock().toISOString(),
          });
          delivered.set(
            normalized.idempotencyKey,
            Object.freeze({ input: normalized, receipt }),
          );
          return receipt;
        });
      },
      inspect() {
        return Object.freeze([...delivered.values()]);
      },
      clear() {
        delivered.clear();
      },
    });
  },
});

