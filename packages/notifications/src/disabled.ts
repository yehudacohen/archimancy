import { ApplicationRequestError } from '@archimancy/core';
import type { ApplicationNotificationDeliveryProvider } from './index.js';
import { bindApplicationNotificationDeliveryRuntime } from './runtime-contract.js';

/** @internal The declared refusal shared by the disabled provider and its managed runtime. */
export function notificationsUnavailable(): ApplicationRequestError {
  return new ApplicationRequestError(409, 'notifications_unavailable');
}

/**
 * A deployment that provisions no notification transport can serve its other
 * features. Every delivery is refused with 409 `notifications_unavailable`; it
 * needs no network, credential or deployment resource.
 */
export const disabledNotificationDelivery: ApplicationNotificationDeliveryProvider = Object.freeze(
  bindApplicationNotificationDeliveryRuntime<ApplicationNotificationDeliveryProvider>({
    provider: 'disabled',
    kind: 'disabled',
    mode: 'live',
    async deliver() {
      throw notificationsUnavailable();
    },
  }, { env: { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'disabled' } }),
);
