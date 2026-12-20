import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { verifyHmacSha256 } from './signature.js';

const body = new TextEncoder().encode(JSON.stringify({ messageId: 'm-1', from: 'ana@example.com', subject: 'Hi', text: 'Help' }));
const sign = (secret: string) => createHmac('sha256', secret).update(body).digest('hex');

it('accepts a delivery signed with the shared secret and refuses any other', () => {
  expect(verifyHmacSha256('s3cret', { body, headers: { 'x-mail-signature': sign('s3cret') } }, 'x-mail-signature'))
    .toMatchObject({ messageId: 'm-1' });
  expect(() => verifyHmacSha256('s3cret', { body, headers: { 'x-mail-signature': sign('other') } }, 'x-mail-signature'))
    .toThrow(expect.objectContaining({ code: 'ARCHIMANCY_WEBHOOK_AUTHENTICATION_FAILED' }));
});
