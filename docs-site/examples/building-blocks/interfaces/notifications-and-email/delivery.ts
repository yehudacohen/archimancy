// The Local transport, wrapped as a capability implementation so a profile can select it.
import { defineApplicationCapabilityImplementation } from '@archimancy/archimancy';
import { LocalNotificationDelivery, NotificationDelivery } from '@archimancy/notifications';

export const localDelivery = defineApplicationCapabilityImplementation(NotificationDelivery, {
  provider: { package: '@archimancy/notifications', export: 'LocalNotificationDelivery.inspectable', version: '0.1.0' },
  runtimeAdapter: '@archimancy/notifications/runtime',
  readiness: 'archimancy.notifications.local.readiness/v1alpha1',
  migration: 'archimancy.notifications.local.migration/v1alpha1',
  lifecycle: 'application',
  maturity: 'stable',
  configuration: { provider: 'local', kind: 'local-inspectable', mode: 'inspectable' },
  value: LocalNotificationDelivery.inspectable(),
});
