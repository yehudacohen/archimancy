import { type ApplicationNotificationRequestApi, createApplicationNotificationRequestCallable, deliveryInputFromRequest } from './request-runtime.js';
export { createApplicationNotificationDeliveryGate, normalizeApplicationNotification } from './delivery-core.js';
export { ApplicationNotificationDeliveryError, type ApplicationNotificationRequestInput, createApplicationNotificationRequestCallable } from './request-runtime.js';
import type {
  ApplicationRelationalModel,
  KubernetesApplicationBuilder,
} from '@archimancy/archimancy';
import {
  defineApplicationProvider,
  module,
} from '@archimancy/archimancy';
import {
  bindApplicationCallableDependencies,
} from '@archimancy/archimancy/provider-extension-runtime';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import {
  applicationNotificationRequests,
  applicationNotificationSchema,
} from './schema.js';

import { createApplicationNotificationStatusCallable } from './status-runtime.js';
import { applicationNotificationDeliveryRuntime } from './runtime-contract.js';

export * from './schema.js';
export { createApplicationNotificationStatusCallable } from './status-runtime.js';
export type { ApplicationNotificationRequestStatus } from './status-runtime.js';

export interface ApplicationNotificationAddress {
  readonly email: string;
  readonly name?: string;
}

export interface ApplicationNotificationContent {
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

/** RFC 5322 message IDs, including angle brackets, for a reply to an incoming message. */
export interface ApplicationNotificationThread {
  readonly inReplyTo: string;
  readonly references: readonly string[];
}

export interface ApplicationNotificationTemplateReference {
  readonly id: string;
  readonly version: string;
}

/**
 * Fully rendered server-side delivery intent. Templates and recipient policy
 * remain application-owned; adapters receive no browser/session authority.
 */
export interface ApplicationNotificationDeliveryInput {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly recipient: ApplicationNotificationAddress;
  readonly sender?: ApplicationNotificationAddress;
  readonly replyTo?: ApplicationNotificationAddress;
  readonly content: ApplicationNotificationContent;
  readonly thread?: ApplicationNotificationThread;
  readonly template?: ApplicationNotificationTemplateReference;
  readonly tags?: Readonly<Record<string, string>>;
  /** Runtime-only recovery hint. Excluded from stored intent and idempotency digests. */
  readonly deliveryAttempt?: 'recovering';
}

export interface ApplicationNotificationDeliveryReceipt {
  readonly provider: string;
  readonly messageId: string;
  readonly idempotencyKey: string;
  /** Provider observation, not proof that a human read the notification. */
  readonly state: 'queued' | 'delivered' | 'failed' | 'unknown';
  readonly observedAt: string;
}

export interface ApplicationNotificationRateLimits {
  /** Sliding observation window. */
  readonly windowMs: number;
  /** Maximum new provider attempts in the window for this provider process. */
  readonly maxDeliveries: number;
  /** Maximum new provider attempts for one normalized recipient in the window. */
  readonly maxPerRecipient: number;
}

export interface ApplicationNotificationDeliveryGate {
  deliver(
    input: ApplicationNotificationDeliveryInput,
    send: (
      normalized: ApplicationNotificationDeliveryInput,
    ) => Promise<ApplicationNotificationDeliveryReceipt>,
  ): Promise<ApplicationNotificationDeliveryReceipt>;
}

export interface ApplicationNotificationDeliveryProvider {
  readonly provider: string;
  readonly kind: string;
  readonly mode: 'inspectable' | 'live';
  deliver(
    input: ApplicationNotificationDeliveryInput,
  ): Promise<ApplicationNotificationDeliveryReceipt>;
}

export const NotificationDelivery =
  defineApplicationProvider<ApplicationNotificationDeliveryProvider>({
    interface: 'NotificationDelivery',
    version: 'v1alpha1',
    description:
      'Provider-neutral server-side delivery for rendered application notifications.',
    requirements: [
      'delivery is idempotent for one idempotency key',
      'recipient and rendered content are admitted only at a trusted server boundary',
      'adapters fail closed on malformed addresses, headers, and oversized content',
    ],
    guarantees: [
      'provider credentials never enter browser contracts',
      'provider receipts retain the application idempotency key',
      'identity-provider courier flows remain independently owned',
    ],
    runtime: {
      operations: {
        deliver: {
          module: '@archimancy/notifications/runtime',
          export: 'deliverApplicationNotification',
          access: {
            kind: 'provider',
            operations: ['connection.use', 'network.connect'],
          },
        },
      },
      // An adapter that selects its managed-worker transport by environment
      // attaches it with bindApplicationNotificationDeliveryRuntime.
      bind: implementation => applicationNotificationDeliveryRuntime(implementation) ?? {},
    },
    accepts(value): value is ApplicationNotificationDeliveryProvider {
      return Boolean(
        value
          && typeof value === 'object'
          && typeof Reflect.get(value, 'provider') === 'string'
          && typeof Reflect.get(value, 'kind') === 'string'
          && (Reflect.get(value, 'mode') === 'inspectable'
            || Reflect.get(value, 'mode') === 'live')
          && typeof Reflect.get(value, 'deliver') === 'function',
      );
    },
  });

export interface CapturedApplicationNotification {
  readonly input: ApplicationNotificationDeliveryInput;
  readonly receipt: ApplicationNotificationDeliveryReceipt;
}

export interface InspectableApplicationNotificationDeliveryProvider
  extends ApplicationNotificationDeliveryProvider {
  readonly mode: 'inspectable';
  inspect(): readonly CapturedApplicationNotification[];
  clear(): void;
}

export { LocalNotificationDelivery, type LocalNotificationDeliveryOptions } from './local-delivery.js';
export { disabledNotificationDelivery } from './disabled.js';
export { type ApplicationNotificationDeliveryRuntimeBinding, bindApplicationNotificationDeliveryRuntime } from './runtime-contract.js';

const notificationRequests = promotedNotificationModel(
  applicationNotificationRequests,
);

interface ApplicationNotificationDeliveryBindings {
  readonly NotificationRequest: {
    readonly require: (
      ...args: Parameters<ApplicationNotificationRequestApi['require']>
    ) => ReturnType<ApplicationNotificationRequestApi['require']>;
    readonly update: (
      ...args: Parameters<ApplicationNotificationRequestApi['update']>
    ) => ReturnType<ApplicationNotificationRequestApi['update']>;
  };
  readonly delivery: ApplicationNotificationDeliveryProvider;
}

/** @internal Maintained delivery/recovery handler used by the generated worker. */
export function createApplicationNotificationDeliveryHandler(
  bindings: ApplicationNotificationDeliveryBindings,
) {
  const requests = bindings.NotificationRequest;
  const delivery = bindings.delivery;
  return async function deliverRequestedNotification(created: {
    readonly value: Record<string, unknown>;
  }): Promise<void> {
    const requiredString = (
      value: Record<string, unknown>,
      key: string,
    ): string => {
      const candidate = value[key];
      if (typeof candidate !== 'string' || !candidate.trim()) {
        throw new Error(`Notification request ${key} is missing.`);
      }
      return candidate;
    };
    const requestState = (value: Record<string, unknown>) => {
      const candidate = value.state;
      if (
        candidate === 'pending'
        || candidate === 'delivering'
        || candidate === 'queued'
        || candidate === 'delivered'
        || candidate === 'failed'
        || candidate === 'unknown'
      ) return candidate;
      throw new Error('Notification request state is invalid.');
    };
    const attempts = (value: Record<string, unknown>): number => {
      const candidate = value.attempts;
      return typeof candidate === 'number' && Number.isSafeInteger(candidate)
        ? candidate
        : 0;
    };
    const boundedError = (error: unknown): string => {
      const message = error instanceof Error ? error.message : String(error);
      return message.replace(/[\r\n\0]+/g, ' ').slice(0, 2_000);
    };
    const typedOutcome = (error: unknown): 'failed' | 'unknown' | undefined => {
      if (!error || typeof error !== 'object') return undefined;
      const outcome = Reflect.get(error, 'outcome');
      return Reflect.get(error, 'name') === 'ApplicationNotificationDeliveryError'
        && (outcome === 'failed' || outcome === 'unknown')
        ? outcome
        : undefined;
    };
    const unknownDeliveryError = (
      message: string,
      cause?: unknown,
    ): Error & { readonly outcome: 'unknown' } => {
      const deliveryOutcome: { outcome: 'unknown' } = { outcome: 'unknown' };
      const error = Object.assign(
        new Error(message, ...(cause === undefined ? [] : [{ cause }])),
        deliveryOutcome,
      );
      error.name = 'ApplicationNotificationDeliveryError';
      return error;
    };

    const createdRequest = deliveryInputFromRequest(created.value);
    const current = await requests.require(createdRequest.id);
    const request = deliveryInputFromRequest(current.value);
    if (
      JSON.stringify(createdRequest) !== JSON.stringify(request)
      || requiredString(created.value, 'principalScope')
        !== requiredString(current.value, 'principalScope')
    ) {
      throw new Error(
        `Notification request ${request.id} changed after its delivery intent was committed.`,
      );
    }
    const state = requestState(current.value);
    if (state === 'queued' || state === 'delivered' || state === 'failed') return;

    const currentAttempts = attempts(current.value);
    const recovering = state === 'delivering' || state === 'unknown';
    await requests.update({
      identity: request.id,
      patch: {
        state: recovering ? 'unknown' : 'delivering',
        attempts: currentAttempts + 1,
        lastError: recovering
          ? 'Recovering a notification delivery whose provider outcome was not durably retained.'
          : null,
      },
    });

    let receipt: ApplicationNotificationDeliveryReceipt;
    try {
      receipt = await delivery.deliver(recovering ? { ...request, deliveryAttempt: 'recovering' } : request);
    } catch (error) {
      const outcome = typedOutcome(error) ?? 'unknown';
      await requests.update({
        identity: request.id,
        patch: {
          state: outcome,
          lastError: boundedError(error),
        },
      });
      if (outcome === 'failed') return;
      throw typedOutcome(error)
        ? error
        : unknownDeliveryError(
            'Notification provider outcome is unknown and requires recovery.',
            error,
          );
    }

    try {
      await requests.update({
        identity: request.id,
        patch: {
          state: receipt.state,
          provider: receipt.provider,
          providerMessageId: receipt.messageId,
          acceptedAt: receipt.observedAt,
          lastError: receipt.state === 'unknown'
            ? 'Notification provider returned an unknown delivery outcome.'
            : null,
        },
      });
    } catch (error) {
      try {
        await requests.update({
          identity: request.id,
          patch: {
            state: 'unknown',
            lastError: boundedError(error),
          },
        });
      } catch {
        // The preceding durable `delivering`/`unknown` state is the recovery
        // fence when even the receipt-failure update cannot commit.
      }
      throw unknownDeliveryError(
        'Notification provider receipt could not be durably retained.',
        error,
      );
    }

    if (receipt.state === 'unknown') {
      throw unknownDeliveryError(
        'Notification provider returned an unknown delivery outcome.',
      );
    }
  };
}

function installNotifications(
  application: Pick<KubernetesApplicationBuilder, 'inject'>,
) {
  const delivery = application.inject(
    NotificationDelivery.named('transactional'),
  );
  const requests = notificationRequests;
  const deliverRequestedNotification = createApplicationNotificationDeliveryHandler({
    NotificationRequest: requests,
    delivery,
  });
  // The table gains its promoted operation methods during module
  // installation. Attach maintained-callable metadata only after promotion so
  // the dependency points at the real, callable update operation.
  bindApplicationCallableDependencies(deliverRequestedNotification, [
    {
      identifier: 'requests.require',
      value: requests.require,
      awaited: true,
    },
    {
      identifier: 'requests.update',
      value: requests.update,
      awaited: true,
    },
    {
      identifier: 'delivery.deliver',
      value: delivery.deliver,
      awaited: true,
    },
  ]);

  const request = createApplicationNotificationRequestCallable({
    NotificationRequest: requests,
  });
  bindApplicationCallableDependencies(request, [
    { identifier: 'NotificationRequest.find', value: requests.find },
    { identifier: 'NotificationRequest.create', value: requests.create },
  ], { id: 'notifications.request.v1' });

  const status = createApplicationNotificationStatusCallable({
    NotificationRequest: requests,
  });
  bindApplicationCallableDependencies(status, [
    { identifier: 'NotificationRequest.find', value: requests.find },
  ], { id: 'notifications.status.v1' });

  const Delivery = requests.on.create(
    {
      processor: { replicas: 1, concurrency: 8 },
      retry: {
        maxAttempts: 8,
        initialDelayMs: 500,
        maxDelayMs: 30_000,
        deadLetter: true,
      },
      budgets: { timeoutMs: 30_000, maxInputBytes: 2_500_000 },
    },
    deliverRequestedNotification,
  );

  return Object.freeze({
    request,
    status,
    Delivery,
    delivery,
  });
}

export const notifications = module(
  'notifications',
  { schema: applicationNotificationSchema },
  installNotifications,
);

function promotedNotificationModel<TTable extends AnyPgTable>(
  table: TTable,
): ApplicationRelationalModel<TTable> {
  // typecast: install() promotes this Drizzle table through app.model before returning the module surface.
  return table as ApplicationRelationalModel<TTable>;
}
