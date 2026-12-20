import { SendEmailCommand, type SendEmailCommandInput, SESv2Client } from '@aws-sdk/client-sesv2';
import { createApplicationNotificationDeliveryGate, normalizeApplicationNotification } from './delivery-core.js';
import type { ApplicationNotificationDeliveryInput, ApplicationNotificationDeliveryProvider, ApplicationNotificationRateLimits } from './index.js';
import { ApplicationNotificationDeliveryError } from './request-runtime.js';

export interface SesNotificationDeliveryOptions {
  readonly region: string;
  readonly sender: string;
  readonly configurationSet: string;
  readonly clock?: () => Date;
  readonly rateLimits?: ApplicationNotificationRateLimits;
  /** Allows an application runtime to reuse its existing SES client. */
  readonly send?: (input: SendEmailCommandInput) => Promise<{ readonly MessageId?: string }>;
}

/** SES transport for the maintained NotificationDelivery capability. */
export function createSesNotificationDelivery(options: SesNotificationDeliveryOptions): ApplicationNotificationDeliveryProvider {
  const sender = normalizedAddress(options.sender);
  if (!/^[a-z0-9-]+$/u.test(options.region) || !/^[a-zA-Z0-9_-]{1,64}$/u.test(options.configurationSet)) {
    throw new Error('SES delivery requires a region and a configuration set.');
  }
  const clock = options.clock ?? (() => new Date());
  const gate = createApplicationNotificationDeliveryGate({ clock, rateLimits: options.rateLimits ?? {
    windowMs: 60_000, maxDeliveries: 100, maxPerRecipient: 10,
  } });
  let client: SESv2Client | undefined;
  const send = options.send ?? ((input: SendEmailCommandInput) => {
    // An ambiguous timeout cannot prove SES rejected the first request.
    client ??= new SESv2Client({ region: options.region, maxAttempts: 1 });
    return client.send(new SendEmailCommand(input), { abortSignal: AbortSignal.timeout(30_000) });
  });
  return {
    kind: 'ses', provider: 'ses', mode: 'live',
    async deliver(input) {
      if (input.deliveryAttempt === 'recovering') {
        throw new ApplicationNotificationDeliveryError('unknown', 'SES cannot re-send a notification with an unconfirmed previous acceptance.');
      }
      if (input.sender && (normalizedAddress(input.sender.email) !== sender || input.sender.name !== undefined)) {
        throw new Error('SES notification sender must match the configured sender.');
      }
      return gate.deliver({ ...input, sender: { email: sender } }, async notification => {
        let messageId: string | undefined;
        try {
          const { MessageId } = await send({
            ConfigurationSetName: options.configurationSet,
            FromEmailAddress: sender,
            Destination: { ToAddresses: [notification.recipient.email] },
            ...(notification.replyTo ? { ReplyToAddresses: [notification.replyTo.email] } : {}),
            Content: { Simple: {
              Subject: { Data: notification.content.subject, Charset: 'UTF-8' },
              ...(notification.thread ? { Headers: [
                { Name: 'In-Reply-To', Value: notification.thread.inReplyTo },
                { Name: 'References', Value: notification.thread.references.join(' ') },
              ] } : {}),
              Body: { Text: { Data: notification.content.text, Charset: 'UTF-8' },
                ...(notification.content.html ? { Html: { Data: notification.content.html, Charset: 'UTF-8' } } : {}) },
            } },
          });
          messageId = MessageId;
        } catch {
          throw new ApplicationNotificationDeliveryError('unknown', 'SES did not confirm acceptance of this notification.');
        }
        if (!messageId || /[\r\n\0]/u.test(messageId)) {
          throw new ApplicationNotificationDeliveryError('unknown', 'SES accepted the request without a usable message identity.');
        }
        return { provider: 'ses', messageId, idempotencyKey: notification.idempotencyKey, state: 'queued', observedAt: clock().toISOString() };
      });
    },
  };
}

export type SesNotificationSuppression = { readonly email: string; readonly reason: 'BOUNCE' | 'COMPLAINT' };

/**
 * Interprets one AWS EventBridge feedback message after queue admission.
 * Transient failures do not suppress a recipient. The caller acknowledges the
 * message only after its idempotent suppression handler has completed.
 */
export async function applySesNotificationFeedback(value: unknown, options: {
  readonly account: string;
  readonly region: string;
  readonly configurationSet: string;
  readonly suppress: (entry: SesNotificationSuppression) => Promise<void>;
}): Promise<number> {
  const event = object(value);
  const type = event?.['detail-type'];
  const detail = object(event?.detail);
  const mail = object(detail?.mail);
  const tags = object(mail?.tags);
  const set = tags?.['ses:configuration-set'];
  if (event?.source !== 'aws.ses' || event?.account !== options.account || event?.region !== options.region
    || !Array.isArray(set) || set.length !== 1 || set[0] !== options.configurationSet) {
    throw new Error('SES feedback does not belong to the selected configuration set.');
  }
  const bounce = object(detail?.bounce);
  const complaint = object(detail?.complaint);
  const reason = type === 'Email Bounced' ? 'BOUNCE' : type === 'Email Complaint Received' ? 'COMPLAINT' : undefined;
  if (!reason) throw new Error('SES feedback has an unexpected event type.');
  if (reason === 'BOUNCE' && typeof bounce?.bounceType !== 'string') throw new Error('SES feedback has no bounce classification.');
  if (reason === 'BOUNCE' && bounce?.bounceType !== 'Permanent') return 0;
  const reported = reason === 'BOUNCE' ? bounce?.bouncedRecipients : complaint?.complainedRecipients;
  if (!Array.isArray(reported) || !Array.isArray(mail?.destination)) throw new Error('SES feedback has no recipient information.');
  const sent = new Set(mail.destination.map(feedbackAddress));
  const recipients = new Set(reported.map(recipient => feedbackAddress(object(recipient)?.emailAddress)));
  if ([...recipients].some(email => !sent.has(email))) throw new Error('SES feedback names a recipient outside the original delivery.');
  for (const email of recipients) await options.suppress({ email, reason });
  return recipients.size;
}

function normalizedAddress(email: string): string {
  const input: ApplicationNotificationDeliveryInput = {
    id: 'ses-address', idempotencyKey: 'ses-address', recipient: { email }, content: { subject: 'Validation', text: 'Validation' },
  };
  return normalizeApplicationNotification(input).recipient.email;
}

function feedbackAddress(value: unknown): string {
  if (typeof value !== 'string') throw new Error('SES feedback contains an invalid recipient.');
  return normalizedAddress(value);
}

function object(value: unknown): Record<string, unknown> | undefined {
  // typecast: only non-array objects are inspected as the remote event's record fields.
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
