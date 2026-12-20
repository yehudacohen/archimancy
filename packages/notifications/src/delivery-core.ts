import { createHash } from 'node:crypto';
import type {
  ApplicationNotificationAddress,
  ApplicationNotificationDeliveryGate,
  ApplicationNotificationDeliveryInput,
  ApplicationNotificationDeliveryReceipt,
  ApplicationNotificationRateLimits,
  ApplicationNotificationThread,
} from './index.js';

// Runtime-only validation and delivery gate, shared with authoring hydration.
export function normalizeApplicationNotification(
  input: ApplicationNotificationDeliveryInput,
): ApplicationNotificationDeliveryInput {
  const id = boundedHeader(input.id, 'notification id', 200);
  const idempotencyKey = boundedHeader(
    input.idempotencyKey,
    'notification idempotency key',
    300,
  );
  const recipient = normalizeAddress(input.recipient, 'recipient');
  const sender = input.sender ? normalizeAddress(input.sender, 'sender') : undefined;
  const replyTo = input.replyTo
    ? normalizeAddress(input.replyTo, 'reply-to')
    : undefined;
  const subject = boundedHeader(input.content.subject, 'notification subject', 998);
  const text = boundedBody(input.content.text, 'notification text', 1_000_000);
  const html = input.content.html === undefined
    ? undefined
    : boundedBody(input.content.html, 'notification HTML', 2_000_000);
  const tags = input.tags
    ? Object.freeze(
        Object.fromEntries(
          Object.entries(input.tags)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, value]) => [
              boundedHeader(key, 'notification tag name', 100),
              boundedHeader(value, `notification tag ${key}`, 500),
            ]),
        ),
      )
    : undefined;
  if (tags && Object.keys(tags).length > 32) {
    throw new Error('Application notifications support at most 32 tags.');
  }
  return Object.freeze({
    id,
    idempotencyKey,
    recipient,
    ...(sender ? { sender } : {}),
    ...(replyTo ? { replyTo } : {}),
    content: Object.freeze({ subject, text, ...(html ? { html } : {}) }),
    ...(input.thread === undefined ? {} : { thread: normalizeApplicationNotificationThread(input.thread) }),
    ...(input.template
      ? {
          template: Object.freeze({
            id: boundedHeader(input.template.id, 'notification template id', 200),
            version: boundedHeader(
              input.template.version,
              'notification template version',
              100,
            ),
          }),
        }
      : {}),
    ...(tags ? { tags } : {}),
  });
}

const threadMessageId = /^<[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.]+@[A-Za-z0-9.-]+>$/u;

export function normalizeApplicationNotificationThread(thread: unknown): ApplicationNotificationThread {
  if (!thread || typeof thread !== 'object') throw new Error('Notification reply thread must be an object.');
  const inReplyTo = Reflect.get(thread, 'inReplyTo');
  const references = Reflect.get(thread, 'references');
  const validId = (id: unknown): id is string => typeof id === 'string' && id.length <= 254 && threadMessageId.test(id);
  if (!validId(inReplyTo) || !Array.isArray(references) || references.length === 0 || references.length > 20
    || !references.every(validId) || references.at(-1) !== inReplyTo || references.join(' ').length > 870) {
    throw new Error('Notification reply thread requires valid message IDs and References ending in In-Reply-To.');
  }
  return Object.freeze({ inReplyTo, references: Object.freeze([...references]) });
}

/**
 * Adds bounded process-local admission and concurrent idempotency to a
 * delivery adapter. Durable request identity remains owned by the promoted
 * NotificationRequest model; this gate prevents one worker from multiplying a
 * provider effect while a request or retry is in flight.
 */
export function createApplicationNotificationDeliveryGate(options: {
  readonly clock?: () => Date;
  readonly rateLimits?: ApplicationNotificationRateLimits;
} = {}): ApplicationNotificationDeliveryGate {
  const clock = options.clock ?? (() => new Date());
  const limits = options.rateLimits
    ? normalizeApplicationNotificationRateLimits(options.rateLimits)
    : undefined;
  const attempts: number[] = [];
  const recipientAttempts = new Map<string, number[]>();
  const accepted = new Map<string, {
    readonly digest: string;
    readonly receipt: ApplicationNotificationDeliveryReceipt;
  }>();
  const pending = new Map<string, {
    readonly digest: string;
    readonly promise: Promise<ApplicationNotificationDeliveryReceipt>;
  }>();
  const gate: ApplicationNotificationDeliveryGate = {
    async deliver(
      input: ApplicationNotificationDeliveryInput,
      send: (
        normalized: ApplicationNotificationDeliveryInput,
      ) => Promise<ApplicationNotificationDeliveryReceipt>,
    ) {
      const normalized = normalizeApplicationNotification(input);
      const digest = notificationDigest(normalized);
      const previous = accepted.get(normalized.idempotencyKey);
      if (previous) {
        assertSameNotificationDigest(normalized.idempotencyKey, previous.digest, digest);
        return previous.receipt;
      }
      const inFlight = pending.get(normalized.idempotencyKey);
      if (inFlight) {
        assertSameNotificationDigest(normalized.idempotencyKey, inFlight.digest, digest);
        return inFlight.promise;
      }
      if (limits) {
        admitApplicationNotificationRate(
          normalized.recipient.email,
          clock().getTime(),
          limits,
          attempts,
          recipientAttempts,
        );
      }
      const promise = Promise.resolve(send(normalized)).then((receipt) => {
        if (
          receipt.idempotencyKey !== normalized.idempotencyKey
          || !receipt.provider.trim()
          || !receipt.messageId.trim()
          || !Number.isFinite(Date.parse(receipt.observedAt))
        ) {
          throw new Error('Notification provider returned an invalid delivery receipt.');
        }
        accepted.set(normalized.idempotencyKey, { digest, receipt });
        return receipt;
      }).finally(() => {
        pending.delete(normalized.idempotencyKey);
      });
      pending.set(normalized.idempotencyKey, { digest, promise });
      return promise;
    },
  };
  return Object.freeze(gate);
}

function assertSameNotificationDigest(
  idempotencyKey: string,
  previous: string,
  next: string,
): void {
  if (previous !== next) {
    throw new Error(
      `Notification idempotency key ${idempotencyKey} was reused with different content.`,
    );
  }
}

function normalizeApplicationNotificationRateLimits(
  input: ApplicationNotificationRateLimits,
): ApplicationNotificationRateLimits {
  if (!Number.isSafeInteger(input.windowMs) || input.windowMs < 1_000 || input.windowMs > 86_400_000) {
    throw new Error('Notification rate-limit windowMs must be an integer between 1000 and 86400000.');
  }
  if (!Number.isSafeInteger(input.maxDeliveries) || input.maxDeliveries < 1 || input.maxDeliveries > 1_000_000) {
    throw new Error('Notification rate-limit maxDeliveries must be an integer between 1 and 1000000.');
  }
  if (!Number.isSafeInteger(input.maxPerRecipient) || input.maxPerRecipient < 1 || input.maxPerRecipient > input.maxDeliveries) {
    throw new Error('Notification rate-limit maxPerRecipient must be an integer between 1 and maxDeliveries.');
  }
  return Object.freeze({ ...input });
}

function admitApplicationNotificationRate(
  recipient: string,
  now: number,
  limits: ApplicationNotificationRateLimits,
  attempts: number[],
  recipientAttempts: Map<string, number[]>,
): void {
  const cutoff = now - limits.windowMs;
  pruneApplicationNotificationAttempts(attempts, cutoff);
  const forRecipient = recipientAttempts.get(recipient) ?? [];
  pruneApplicationNotificationAttempts(forRecipient, cutoff);
  if (attempts.length >= limits.maxDeliveries) {
    throw new Error('Notification provider rate limit exceeded for this delivery window.');
  }
  if (forRecipient.length >= limits.maxPerRecipient) {
    throw new Error(`Notification recipient ${recipient} exceeded the delivery rate limit.`);
  }
  attempts.push(now);
  forRecipient.push(now);
  recipientAttempts.set(recipient, forRecipient);
}

function pruneApplicationNotificationAttempts(
  attempts: number[],
  cutoff: number,
): void {
  let retained = 0;
  while (retained < attempts.length) {
    const timestamp = attempts[retained];
    if (timestamp === undefined || timestamp > cutoff) break;
    retained += 1;
  }
  if (retained > 0) attempts.splice(0, retained);
}

function normalizeAddress(
  address: ApplicationNotificationAddress,
  label: string,
): ApplicationNotificationAddress {
  const email = boundedHeader(address.email, `${label} email`, 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Application notification ${label} email is invalid.`);
  }
  return Object.freeze({
    email,
    ...(address.name
      ? { name: boundedHeader(address.name, `${label} name`, 200) }
      : {}),
  });
}

export function boundedHeader(value: string, label: string, maximum: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /[\r\n\0]/.test(normalized)) {
    throw new Error(`${label} must be non-empty, header-safe, and at most ${maximum} characters.`);
  }
  return normalized;
}

function boundedBody(value: string, label: string, maximumBytes: number): string {
  if (!value.trim() || Buffer.byteLength(value) > maximumBytes || value.includes('\0')) {
    throw new Error(`${label} must be non-empty, NUL-free, and at most ${maximumBytes} bytes.`);
  }
  return value;
}

export function notificationDigest(input: ApplicationNotificationDeliveryInput): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
