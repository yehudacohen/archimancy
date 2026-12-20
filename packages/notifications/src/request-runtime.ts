// The notification runtime a generated worker loads: the request callable, the delivery error and the stored-row
// reader. Kept free of the authoring module (`index.ts` declares the module, its provider and its models), so a
// worker or provider adapter importing these does not bundle the application builder.
import type { DrizzleApplicationModelFacet } from '@archimancy/archimancy';
import { normalizeApplicationNotification, normalizeApplicationNotificationThread, notificationDigest } from './delivery-core.js';
import type { ApplicationNotificationDeliveryInput } from './index.js';
import type { applicationNotificationRequests } from './schema.js';
export { createApplicationNotificationDeliveryGate, normalizeApplicationNotification } from './delivery-core.js';

export class ApplicationNotificationDeliveryError extends Error {
  readonly outcome: 'failed' | 'unknown';

  constructor(
    outcome: 'failed' | 'unknown',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ApplicationNotificationDeliveryError';
    this.outcome = outcome;
  }
}

export interface ApplicationNotificationRequestInput
  extends Omit<ApplicationNotificationDeliveryInput, 'deliveryAttempt'> {}

/** @internal */
export type ApplicationNotificationRequestApi =
  DrizzleApplicationModelFacet<typeof applicationNotificationRequests>['api'];

interface ApplicationNotificationRequestBindings {
  readonly NotificationRequest: {
    readonly find: (
      ...args: Parameters<ApplicationNotificationRequestApi['find']>
    ) => ReturnType<ApplicationNotificationRequestApi['find']>;
    readonly create: (
      ...args: Parameters<ApplicationNotificationRequestApi['create']>
    ) => ReturnType<ApplicationNotificationRequestApi['create']>;
  };
}

/** @internal Managed-worker hydration for the framework-owned request callable. */
export function createApplicationNotificationRequestCallable(
  bindings: ApplicationNotificationRequestBindings,
) {
  return async function request(input: ApplicationNotificationRequestInput) {
    const normalized = normalizeApplicationNotification(input);
    const existing = await bindings.NotificationRequest.find({
      where: { idempotencyKey: normalized.idempotencyKey },
      limit: 2,
    });
    if (existing.length > 1) {
      throw new Error(
        `Notification idempotency key ${normalized.idempotencyKey} is ambiguous.`,
      );
    }
    if (existing[0]) {
      const stored = deliveryInputFromRequest(existing[0].value);
      if (notificationDigest(stored) !== notificationDigest(normalized)) {
        throw new Error(
          `Notification idempotency key ${normalized.idempotencyKey} was reused with different content.`,
        );
      }
      return existing[0];
    }
    return bindings.NotificationRequest.create({
      id: normalized.id,
      idempotencyKey: normalized.idempotencyKey,
      recipientEmail: normalized.recipient.email,
      ...(normalized.recipient.name
        ? { recipientName: normalized.recipient.name }
        : {}),
      ...(normalized.sender
        ? {
            senderEmail: normalized.sender.email,
            ...(normalized.sender.name
              ? { senderName: normalized.sender.name }
              : {}),
          }
        : {}),
      ...(normalized.replyTo
        ? {
            replyToEmail: normalized.replyTo.email,
            ...(normalized.replyTo.name
              ? { replyToName: normalized.replyTo.name }
              : {}),
          }
        : {}),
      subject: normalized.content.subject,
      text: normalized.content.text,
      ...(normalized.content.html ? { html: normalized.content.html } : {}),
      ...(normalized.thread ? { thread: normalized.thread } : {}),
      ...(normalized.template
        ? {
            templateId: normalized.template.id,
            templateVersion: normalized.template.version,
          }
        : {}),
      tags: normalized.tags ?? {},
      state: 'pending',
      attempts: 0,
    });
  };
}

/** The delivery input stored in one notification request row. */
export function deliveryInputFromRequest(
  value: Record<string, unknown>,
): ApplicationNotificationDeliveryInput {
  const optional = (key: string): string | undefined => {
    const candidate = value[key];
    return typeof candidate === 'string' && candidate.length > 0
      ? candidate
      : undefined;
  };
  const required = (key: string): string => {
    const candidate = optional(key);
    if (!candidate) throw new Error(`Notification request ${key} is missing.`);
    return candidate;
  };
  const recipientName = optional('recipientName');
  const senderEmail = optional('senderEmail');
  const senderName = optional('senderName');
  const replyToEmail = optional('replyToEmail');
  const replyToName = optional('replyToName');
  const html = optional('html');
  const templateId = optional('templateId');
  const templateVersion = optional('templateVersion');
  const tags = value.tags;
  return normalizeApplicationNotification({
    id: required('id'),
    idempotencyKey: required('idempotencyKey'),
    recipient: {
      email: required('recipientEmail'),
      ...(recipientName ? { name: recipientName } : {}),
    },
    ...(senderEmail
      ? { sender: { email: senderEmail, ...(senderName ? { name: senderName } : {}) } }
      : {}),
    ...(replyToEmail
      ? { replyTo: { email: replyToEmail, ...(replyToName ? { name: replyToName } : {}) } }
      : {}),
    content: {
      subject: required('subject'),
      text: required('text'),
      ...(html ? { html } : {}),
    },
    ...(value.thread === null || value.thread === undefined
      ? {}
      : { thread: normalizeApplicationNotificationThread(value.thread) }),
    ...(templateId && templateVersion
      ? { template: { id: templateId, version: templateVersion } }
      : {}),
    ...(tags
      && typeof tags === 'object'
      && !Array.isArray(tags)
      && Object.keys(tags).length > 0
      ? {
        // typecast: normalizeApplicationNotification validates every tag key and value at this untrusted row boundary.
        tags: tags as Readonly<Record<string, string>>,
      }
      : {}),
  });
}
