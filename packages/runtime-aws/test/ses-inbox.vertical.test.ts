import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { DeleteMessageCommand, ReceiveMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { describe, expect, it, vi } from 'vitest';
import {
  createMemorySesInboxObjectSource,
  createS3PrefixSesInboxObjectSource,
  createSesInboxSource,
  decodeSesInboxMessage,
  decodeStoredSesInboxMessage,
  extractSesInboxHeaderVerdicts,
  isSesSetupNotificationObjectKey,
  readSesInboxReceipt,
  sesInboxMessageIdFromObjectKey,
} from '../src/ses-inbox.js';

const options = {
  region: 'us-east-1',
  bucket: 'example-receiving',
  prefix: 'products/guestbook/staging/',
  queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/guestbook',
  recipients: ['support@guestbook.example', 'hello@guestbook.example'],
};
const event = {
  notificationType: 'Received',
  mail: { messageId: 'example-id' },
  receipt: {
    timestamp: '2026-01-02T03:04:05.000Z', recipients: ['hello@guestbook.example'],
    action: { type: 'S3', bucketName: options.bucket, objectKey: 'example-id' },
    spamVerdict: { status: 'PASS' }, virusVerdict: { status: 'PASS' },
  },
};

describe('SES inbox adapter', () => {
  it('reads exact envelope addresses and both verdicts, and constrains the raw object key to its own prefix', () => {
    expect(readSesInboxReceipt(JSON.stringify(event), options)).toEqual({
      id: 'example-id', key: `${options.prefix}example-id`, recipients: ['hello@guestbook.example'],
      receivedAt: event.receipt.timestamp, spam: 'PASS', virus: 'PASS',
    });
    expect(() => readSesInboxReceipt(JSON.stringify({ ...event, receipt: {
      ...event.receipt, action: { ...event.receipt.action, objectKey: '../other/example-id' },
    } }), options)).toThrow(/unexpected object/u);
    expect(() => readSesInboxReceipt(JSON.stringify(event), { ...options, recipients: ['other@guestbook.example'] }))
      .toThrow(/invalid SES inbox receipt/iu);
  });

  it('returns HTML-only messages as inert text and keeps attachment data separate', async () => {
    const receipt = readSesInboxReceipt(JSON.stringify(event), options);
    const raw = [
      'From: User <user@example.org>',
      'To: forged@example.org',
      'Subject: Help with my receipt',
      'Message-ID: <new@example.org>',
      'In-Reply-To: <parent@example.org>',
      'References: <root@example.org> <parent@example.org>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="test"',
      '',
      '--test',
      'Content-Type: text/html',
      '',
      '<p>Receipt &amp; order</p><img src="https://example.org/tracker"><script>script content</script>',
      '--test',
      'Content-Type: text/html',
      'Content-Disposition: attachment; filename="../file.html"',
      '',
      '<meta http-equiv="refresh">',
      '--test--',
      '',
    ].join('\r\n');
    const result = await decodeSesInboxMessage(receipt, new TextEncoder().encode(raw));
    expect(result).toMatchObject({
      state: 'received', text: 'Receipt & order', from: 'user@example.org', recipients: ['hello@guestbook.example'],
      messageId: '<new@example.org>', inReplyTo: '<parent@example.org>',
      references: ['<root@example.org>', '<parent@example.org>'],
      attachments: [{ fileName: '.._file.html', bytes: new TextEncoder().encode('<meta http-equiv="refresh">') }],
    });
    expect(result).not.toHaveProperty('html');
  });

  it('keeps scanner outcomes from the receipt and does not fetch quarantined content before explicit acknowledgement', async () => {
    const body = JSON.stringify({ ...event, receipt: {
      ...event.receipt, spamVerdict: { status: 'GRAY' }, virusVerdict: { status: 'FAIL' },
    } });
    const send = vi.fn(async (command: unknown) => command instanceof ReceiveMessageCommand
      ? { Messages: [{ Body: body, ReceiptHandle: 'test-lease' }] } : {});
    const get = vi.fn();
    const source = createSesInboxSource(options, {
      // typecast: the adapter only uses the two command outputs emulated above.
      queue: { send: send as SQSClient['send'] },
      storage: { send: get },
    });
    const delivery = await source.receive();
    expect(delivery?.message).toMatchObject({ state: 'quarantined', spam: 'GRAY', virus: 'FAIL' });
    expect(get).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    if (!delivery) throw new Error('Missing fixture receipt.');
    await source.acknowledge(delivery.receiptHandle);
    expect(send.mock.calls[1]?.[0]).toBeInstanceOf(DeleteMessageCommand);
  });

  it('extracts top-block SES header verdicts fail-closed and ignores sender-forged lower headers', async () => {
    const rawWithForgedPass = [
      'X-SES-Spam-Verdict: FAIL',
      'X-SES-Virus-Verdict: PASS',
      'X-SES-Spam-Verdict: PASS',
      'From: Sender <sender@example.org>',
      'Subject: Forged verdict attempt',
      '',
      'X-SES-Spam-Verdict: PASS',
    ].join('\r\n');
    expect(extractSesInboxHeaderVerdicts(new TextEncoder().encode(rawWithForgedPass))).toEqual({
      spam: 'FAIL',
      virus: 'PASS',
    });

    // Missing verdict header fails closed as UNKNOWN and quarantines the decoded message.
    const rawMissingVirus = [
      'X-SES-Spam-Verdict: PASS',
      'From: Sender <sender@example.org>',
      'Subject: Missing virus verdict',
      '',
      'Body text.',
    ].join('\r\n');
    expect(extractSesInboxHeaderVerdicts(new TextEncoder().encode(rawMissingVirus))).toEqual({
      spam: 'PASS',
      virus: 'UNKNOWN',
    });
    const quarantined = await decodeStoredSesInboxMessage(
      { key: `${options.prefix}msg-missing`, receivedAt: '2026-11-30T12:00:00.000Z', recipients: ['support@guestbook.example'] },
      new TextEncoder().encode(rawMissingVirus),
    );
    expect(quarantined).toMatchObject({ id: 'msg-missing', state: 'quarantined', spam: 'PASS', virus: 'UNKNOWN' });

    const rawClean = [
      'X-SES-Spam-Verdict: PASS',
      'X-SES-Virus-Verdict: PASS',
      'From: Customer <customer@example.org>',
      'Subject: Order status',
      '',
      'Hello from customer.',
    ].join('\r\n');
    const received = await decodeStoredSesInboxMessage(
      { key: `${options.prefix}msg-clean`, receivedAt: '2026-11-30T12:01:00.000Z', recipients: ['support@guestbook.example'] },
      new TextEncoder().encode(rawClean),
    );
    expect(received).toMatchObject({
      id: 'msg-clean',
      state: 'received',
      from: 'customer@example.org',
      subject: 'Order status',
    });
    expect(received.state === 'received' ? received.text.trim() : '').toBe('Hello from customer.');
    expect(isSesSetupNotificationObjectKey(`${options.prefix}AMAZON_SES_SETUP_NOTIFICATION`)).toBe(true);
    expect(isSesSetupNotificationObjectKey(`${options.prefix}msg-clean`)).toBe(false);
    expect(sesInboxMessageIdFromObjectKey(`${options.prefix}msg-clean`)).toBe('msg-clean');
  });

  it('lists and reads bounded objects oldest-first through S3 prefix and memory sources while refusing out-of-prefix keys', async () => {
    const firstBytes = new TextEncoder().encode('first-message');
    const secondBytes = new TextEncoder().encode('second-message-longer');
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        if (!command.input.ContinuationToken) {
          return {
            IsTruncated: true,
            NextContinuationToken: 'page-2',
            Contents: [
              { Key: options.prefix, Size: 0, LastModified: new Date('2026-11-30T09:00:00.000Z') },
              { Key: `${options.prefix}msg-b`, Size: secondBytes.byteLength, LastModified: new Date('2026-11-30T10:05:00.000Z') },
            ],
          };
        }
        return {
          IsTruncated: false,
          Contents: [
            { Key: `${options.prefix}msg-a`, Size: firstBytes.byteLength, LastModified: new Date('2026-11-30T10:00:00.000Z') },
          ],
        };
      }
      if (command instanceof GetObjectCommand) {
        const bytes = command.input.Key === `${options.prefix}msg-a` ? firstBytes : secondBytes;
        return {
          ContentLength: bytes.byteLength,
          Body: {
            transformToWebStream: () => new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(bytes);
                controller.close();
              },
            }),
            transformToByteArray: async () => bytes,
          },
        };
      }
      throw new Error('Unexpected S3 command');
    });

    const s3Source = createS3PrefixSesInboxObjectSource(
      { bucket: options.bucket, prefix: options.prefix },
      // typecast: focused S3 double returning ListObjectsV2 and GetObject responses.
      { send: send as S3Client['send'] },
    );
    await expect(s3Source.list()).resolves.toEqual([
      { key: `${options.prefix}msg-a`, size: firstBytes.byteLength, lastModified: '2026-11-30T10:00:00.000Z' },
      { key: `${options.prefix}msg-b`, size: secondBytes.byteLength, lastModified: '2026-11-30T10:05:00.000Z' },
    ]);
    await expect(s3Source.read(`${options.prefix}msg-a`, 1024)).resolves.toEqual(firstBytes);
    // Exceeds maximumBytes -> refused as undefined.
    await expect(s3Source.read(`${options.prefix}msg-b`, 5)).resolves.toBeUndefined();
    // Outside configured prefix -> refused without calling S3.
    const callsBeforeRefusal = send.mock.calls.length;
    await expect(s3Source.read('other-prefix/secret', 1024)).resolves.toBeUndefined();
    expect(send.mock.calls.length).toBe(callsBeforeRefusal);

    const memorySource = createMemorySesInboxObjectSource({
      [`${options.prefix}msg-b`]: { raw: secondBytes, lastModified: '2026-11-30T10:05:00.000Z' },
      [`${options.prefix}msg-a`]: { raw: 'first-message', lastModified: '2026-11-30T10:00:00.000Z' },
    });
    await expect(memorySource.list()).resolves.toEqual([
      { key: `${options.prefix}msg-a`, size: firstBytes.byteLength, lastModified: '2026-11-30T10:00:00.000Z' },
      { key: `${options.prefix}msg-b`, size: secondBytes.byteLength, lastModified: '2026-11-30T10:05:00.000Z' },
    ]);
    await expect(memorySource.read(`${options.prefix}msg-a`, 1024)).resolves.toEqual(firstBytes);
    await expect(memorySource.read(`${options.prefix}msg-b`, 5)).resolves.toBeUndefined();
  });
});
