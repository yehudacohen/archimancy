import type {
  ApplicationNotificationDeliveryInput,
  ApplicationNotificationDeliveryProvider,
  ApplicationNotificationDeliveryReceipt,
} from './index.js';
import { notificationsUnavailable } from './disabled.js';
import { LocalNotificationDelivery } from './local-delivery.js';

let localDelivery: ReturnType<typeof LocalNotificationDelivery.inspectable>
  | undefined;
let smtpDelivery: ApplicationNotificationDeliveryProvider | undefined;
let smtpDeliveryConfiguration: string | undefined;
const sesDeliveries = new WeakMap<Readonly<Record<string, string | undefined>>, {
  readonly configuration: string;
  readonly provider: ApplicationNotificationDeliveryProvider;
}>();

/** @internal Managed-worker lowering for the selected notification provider. */
export async function deliverApplicationNotification(
  input: ApplicationNotificationDeliveryInput,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<ApplicationNotificationDeliveryReceipt> {
  const kind = environment.ARCHIMANCY_NOTIFICATION_DELIVERY_KIND;
  if (!kind?.trim()) {
    throw new Error(
      'archimancy-notification-delivery-binding-required: Managed notification delivery requires ARCHIMANCY_NOTIFICATION_DELIVERY_KIND from its selected binding.',
    );
  }
  if (kind === 'disabled') throw notificationsUnavailable();
  if (kind === 'local') {
    localDelivery ??= LocalNotificationDelivery.inspectable();
    return localDelivery.deliver(input);
  }
  if (kind === 'ses') {
    // static-import-exception: the AWS transport loads only for the selected SES binding.
    const { createSesNotificationDelivery } = await import('./ses.js');
    const options = {
      sender: requiredEnvironment(environment, 'ARCHIMANCY_NOTIFICATION_SENDER_EMAIL'),
      region: requiredEnvironment(environment, 'ARCHIMANCY_NOTIFICATION_SES_REGION'),
      configurationSet: requiredEnvironment(environment, 'ARCHIMANCY_NOTIFICATION_SES_CONFIGURATION_SET'),
    };
    const key = JSON.stringify(options);
    const selected = sesDeliveries.get(environment);
    if (selected?.configuration === key) return selected.provider.deliver(input);
    const provider = createSesNotificationDelivery(options);
    sesDeliveries.set(environment, { configuration: key, provider });
    return provider.deliver(input);
  }
  if (kind !== 'smtp') {
    throw new Error(
      `Managed notification delivery kind ${JSON.stringify(kind)} is unsupported.`,
    );
  }
  // static-import-exception: SMTP is an optional provider package and must not load for the dependency-free local profile.
  const { SmtpNotificationDelivery } = await import(
    '@archimancy/notifications-smtp'
  );
  const secure = environment.ARCHIMANCY_NOTIFICATION_SMTP_SECURE === 'true';
  const host = requiredEnvironment(environment, 'ARCHIMANCY_NOTIFICATION_SMTP_HOST');
  const port = requiredIntegerEnvironment(
    environment,
    'ARCHIMANCY_NOTIFICATION_SMTP_PORT',
    1,
    65_535,
  );
  const senderEmail = requiredEnvironment(
    environment,
    'ARCHIMANCY_NOTIFICATION_SENDER_EMAIL',
  );
  const senderName = environment.ARCHIMANCY_NOTIFICATION_SENDER_NAME;
  const configuration = JSON.stringify({ host, port, secure, senderEmail, senderName });
  const createProvider = () => SmtpNotificationDelivery.fromSecret({
    host,
    port,
    secure,
    username: { name: 'managed-environment', key: 'username' },
    password: { name: 'managed-environment', key: 'password' },
    sender: {
      email: senderEmail,
      ...(senderName ? { name: senderName } : {}),
    },
    async resolveSecret(reference) {
      return requiredEnvironment(
        environment,
        reference.key === 'username'
          ? 'ARCHIMANCY_NOTIFICATION_SMTP_USERNAME'
          : 'ARCHIMANCY_NOTIFICATION_SMTP_PASSWORD',
      );
    },
  });
  let provider: ApplicationNotificationDeliveryProvider;
  if (environment === process.env) {
    if (smtpDeliveryConfiguration !== configuration || !smtpDelivery) {
      smtpDeliveryConfiguration = configuration;
      smtpDelivery = createProvider();
    }
    provider = smtpDelivery;
  } else {
    provider = createProvider();
  }
  return provider.deliver(input);
}

function requiredEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}.`);
  return value;
}

function requiredIntegerEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const value = Number(requiredEnvironment(environment, name));
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
  return value;
}
