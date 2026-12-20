import { SESv2Client } from '@aws-sdk/client-sesv2';
import { describe, expect, it, vi } from 'vitest';
import { deliverApplicationNotification } from '../src/runtime.js';
import { applySesNotificationFeedback, createSesNotificationDelivery } from '../src/ses.js';

describe('SES notification delivery', () => {
  it('sends one admitted message with the environment’s identity and configuration set', async () => {
    const send = vi.fn(async () => ({ MessageId: 'neutral-ses-id' }));
    const delivery = createSesNotificationDelivery({ sender: 'notices@staging.example.test',
      region: 'us-east-1', configurationSet: 'neutral-staging', send });
    const input = { id: 'notice', idempotencyKey: 'notice:v1', recipient: { email: 'reader@example.test' },
      content: { subject: 'A notice', text: 'Text only' },
      thread: { inReplyTo: '<parent@example.test>', references: ['<root@example.test>', '<parent@example.test>'] } };
    const receipts = await Promise.all([delivery.deliver(input), delivery.deliver(input)]);
    expect(receipts[0]).toMatchObject({ provider: 'ses', messageId: 'neutral-ses-id', state: 'queued' });
    expect(receipts[1]).toEqual(receipts[0]);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ConfigurationSetName: 'neutral-staging', FromEmailAddress: 'notices@staging.example.test',
      Destination: { ToAddresses: ['reader@example.test'] },
      Content: { Simple: expect.objectContaining({ Headers: [
        { Name: 'In-Reply-To', Value: '<parent@example.test>' },
        { Name: 'References', Value: '<root@example.test> <parent@example.test>' },
      ] }) },
    }));
    await expect(delivery.deliver({ ...input, sender: { email: 'foreign@example.test' } })).rejects.toThrow(/configured sender/u);
    await expect(delivery.deliver({ ...input, deliveryAttempt: 'recovering' })).rejects.toMatchObject({ outcome: 'unknown' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('retains one idempotency gate for a selected managed SES binding', async () => {
    const send = vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async () => ({ MessageId: 'managed-ses-id', $metadata: {} }));
    try {
      const environment = {
        ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'ses',
        ARCHIMANCY_NOTIFICATION_SENDER_EMAIL: 'notices@staging.example.test',
        ARCHIMANCY_NOTIFICATION_SES_REGION: 'us-east-1',
        ARCHIMANCY_NOTIFICATION_SES_CONFIGURATION_SET: 'neutral-staging',
      };
      const input = { id: 'managed', idempotencyKey: 'managed:v1', recipient: { email: 'reader@example.test' },
        content: { subject: 'Managed notice', text: 'Neutral content' } };
      const [first, repeated] = await Promise.all([
        deliverApplicationNotification(input, environment), deliverApplicationNotification(input, environment),
      ]);
      expect(repeated).toEqual(first);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  it('applies a permanent bounce or complaint only to reported recipients in this environment', async () => {
    const suppress = vi.fn(async () => {});
    const options = { account: '123456789012', region: 'us-east-1', configurationSet: 'neutral-staging', suppress };
    const emailAddress = 'reader@example.test';
    const mail = { destination: [emailAddress, 'another@example.test'], tags: { 'ses:configuration-set': ['neutral-staging'] } };
    const envelope = { source: 'aws.ses', account: options.account, region: options.region };
    const bounce = { ...envelope, 'detail-type': 'Email Bounced', detail: {
      mail, bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress }, { emailAddress }] },
    } };
    await expect(applySesNotificationFeedback(bounce, options)).resolves.toBe(1);
    expect(suppress).toHaveBeenCalledExactlyOnceWith({ email: emailAddress, reason: 'BOUNCE' });
    await expect(applySesNotificationFeedback({ ...bounce, detail: {
      mail, bounce: { bounceType: 'Transient', bouncedRecipients: [{ emailAddress }] },
    } }, options)).resolves.toBe(0);
    await expect(applySesNotificationFeedback({ ...bounce, account: '999999999999' }, options)).rejects.toThrow(/configuration set/u);
    expect(suppress).toHaveBeenCalledTimes(1);
    await expect(applySesNotificationFeedback({ ...envelope, 'detail-type': 'Email Complaint Received',
      detail: { mail, complaint: { complainedRecipients: [{ emailAddress }] } } }, options)).resolves.toBe(1);
    expect(suppress).toHaveBeenLastCalledWith({ email: emailAddress, reason: 'COMPLAINT' });
  });
});
