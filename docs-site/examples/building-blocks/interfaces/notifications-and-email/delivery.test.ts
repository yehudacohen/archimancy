import { LocalNotificationDelivery } from '@archimancy/notifications';
import { expect, it } from 'vitest';

it('captures one email per idempotency key', async () => {
  const delivery = LocalNotificationDelivery.inspectable({ clock: () => new Date('2026-12-10T09:00:00.000Z') });
  const email = {
    id: 'ticket-received:t-1',
    idempotencyKey: 'ticket-received:t-1',
    recipient: { email: ' Ana@Example.com ' },
    content: { subject: 'We received your request', text: 'Your ticket number is t-1.' },
  };
  const first = await delivery.deliver(email);
  await expect(delivery.deliver(email)).resolves.toEqual(first);
  expect(first).toMatchObject({ provider: 'local', state: 'queued' });
  expect(delivery.inspect()).toHaveLength(1);
  expect(delivery.inspect()[0]?.input.recipient).toEqual({ email: 'ana@example.com' });
  // The same key with different content is refused, never sent twice.
  await expect(delivery.deliver({ ...email, content: { ...email.content, text: 'Changed.' } })).rejects.toThrow();
});
