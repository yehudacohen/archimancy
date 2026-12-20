import type { ApplicationNotificationDeliveryProvider } from './index.js';

const notificationDeliveryRuntimeBindingSymbol = Symbol.for('archimancy.notificationDeliveryRuntimeBinding');

/** The credential-free environment a managed worker uses to select one delivery adapter. */
export interface ApplicationNotificationDeliveryRuntimeBinding {
  readonly env: Readonly<Record<string, string>>;
}

/** @internal Provider-package integration seam. */
export function bindApplicationNotificationDeliveryRuntime<TProvider extends ApplicationNotificationDeliveryProvider>(
  provider: TProvider,
  runtime: ApplicationNotificationDeliveryRuntimeBinding,
): TProvider {
  Object.defineProperty(provider, notificationDeliveryRuntimeBindingSymbol, {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({ env: Object.freeze({ ...runtime.env }) }),
  });
  return provider;
}

/** @internal Authoring-time graph hydration for NotificationDelivery.runtime.bind. */
export function applicationNotificationDeliveryRuntime(
  provider: ApplicationNotificationDeliveryProvider,
): ApplicationNotificationDeliveryRuntimeBinding | undefined {
  const runtime: unknown = Reflect.get(provider, notificationDeliveryRuntimeBindingSymbol);
  const env: unknown = runtime && typeof runtime === 'object' ? Reflect.get(runtime, 'env') : undefined;
  if (!env || typeof env !== 'object') return undefined;
  return { env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
}
