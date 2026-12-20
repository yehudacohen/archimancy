import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { type DefaultTreeAdapterMap, parseFragment } from 'parse5';
import PostalMime, { addressParser } from 'postal-mime';

export type SesInboxVerdict = 'PASS' | 'FAIL' | 'GRAY' | 'PROCESSING_FAILED' | 'UNKNOWN';

export interface SesInboxOptions {
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly queueUrl: string;
  readonly recipients: readonly string[];
}

export interface SesInboxReceipt {
  readonly id: string;
  readonly key: string;
  readonly recipients: readonly string[];
  readonly receivedAt: string;
  readonly spam: SesInboxVerdict;
  readonly virus: SesInboxVerdict;
}

export interface SesInboxAttachment {
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

export type SesInboxMessage = SesInboxReceipt & (
  | { readonly state: 'quarantined' | 'unreadable' }
  | {
      readonly state: 'received';
      readonly from: string | null;
      readonly subject: string;
      readonly text: string;
      readonly messageId: string | null;
      readonly inReplyTo: string | null;
      readonly references: readonly string[];
      readonly attachments: readonly SesInboxAttachment[];
      readonly automatic: boolean;
    }
);

export interface SesInboxDelivery {
  readonly receiptHandle: string;
  readonly message: SesInboxMessage;
}

export interface SesInboxSource {
  receive(signal?: AbortSignal): Promise<SesInboxDelivery | undefined>;
  acknowledge(receiptHandle: string, signal?: AbortSignal): Promise<void>;
}

/** One raw RFC 5322 mail object stored under an SES S3-action bucket prefix. */
export interface SesInboxObjectMetadata {
  readonly key: string;
  readonly size: number;
  readonly lastModified: string;
}

/** Read-only source over an SES S3 bucket prefix (lists oldest first and reads bounded bytes). */
export interface SesInboxObjectSource {
  list(signal?: AbortSignal): Promise<readonly SesInboxObjectMetadata[]>;
  read(key: string, maximumBytes: number, signal?: AbortSignal): Promise<Uint8Array | undefined>;
}

export interface SesInboxPrefixSourceOptions {
  readonly region?: string;
  readonly bucket: string;
  readonly prefix: string;
}

export interface SesInboxHeaderVerdicts {
  readonly spam: SesInboxVerdict;
  readonly virus: SesInboxVerdict;
}

/** Current SES S3 action limit. Enforce it again before buffering or MIME parsing. */
const maxMessageBytes = 40 * 1024 * 1024;
const maxTextCharacters = 32_000;
const messageIdPattern = /<[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.]+@[A-Za-z0-9.-]+>/gu;
const mailbox = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;

/** Only accepts raw SES S3-action notifications from the inbox's dedicated queue.
 * The product plan grants queue publish only to the SES action's SNS topic.
 * MIME headers are never used for the envelope or verdict. */
export function readSesInboxReceipt(
  body: string,
  options: Pick<SesInboxOptions, 'bucket' | 'prefix' | 'recipients'>,
): SesInboxReceipt {
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    throw new Error('Invalid SES inbox receipt envelope.');
  }
  const root = record(event);
  const receipt = record(root.receipt);
  const action = record(receipt.action);
  const mail = record(root.mail);
  const id = mail.messageId;
  const timestamp = receipt.timestamp;
  const deliveredTo = receipt.recipients;
  const recipients = Array.isArray(deliveredTo)
    ? options.recipients.filter(address => deliveredTo.includes(address))
    : [];
  if (root.notificationType !== 'Received' || action.type !== 'S3' || action.bucketName !== options.bucket
    || typeof id !== 'string' || !/^[a-z0-9-]{1,128}$/iu.test(id)
    || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))
    || recipients.length === 0) {
    throw new Error('Invalid SES inbox receipt envelope.');
  }
  const key = `${options.prefix}${id}`;
  if (action.objectKey !== id && action.objectKey !== key) throw new Error('SES inbox receipt names an unexpected object.');
  return { id, key, receivedAt: new Date(timestamp).toISOString(), recipients,
    spam: verdict(receipt.spamVerdict), virus: verdict(receipt.virusVerdict) };
}

/** Parses a receipt's bytes into plain text and separate attachments. The
 * application never receives markup, links as links, or inline attachment data. */
export async function decodeSesInboxMessage(receipt: SesInboxReceipt, raw: Uint8Array): Promise<SesInboxMessage> {
  if (receipt.spam !== 'PASS' || receipt.virus !== 'PASS') return { ...receipt, state: 'quarantined' };
  if (raw.byteLength === 0 || raw.byteLength > maxMessageBytes) return { ...receipt, state: 'unreadable' };
  try {
    const mail = await PostalMime.parse(raw, {
      maxNestingDepth: 32, maxHeadersSize: 128 * 1024, maxPartCount: 128, forceRfc822Attachments: true,
    });
    const fromHeaders = mail.headers.filter(header => header.key.trim() === 'from');
    const fromAddresses = fromHeaders.length === 1 ? addressParser(fromHeaders[0]?.value ?? '', { flatten: true }) : [];
    const from = fromAddresses.length === 1 ? fromAddresses[0]?.address : undefined;
    const uniqueHeader = (name: string) => mail.headers.filter(header => header.key.trim() === name).length === 1;
    const references = validMessageIds(mail.references);
    const attachments = mail.attachments.map(({ filename, content }, index) => {
      if (typeof content === 'string') throw new Error('MIME attachment is not byte content.');
      return {
        fileName: displayName(filename, index),
        bytes: content instanceof Uint8Array ? content : new Uint8Array(content),
      };
    });
    return {
      ...receipt, state: 'received',
      from: from && from.length <= 254 && mailbox.test(from) ? from : null,
      subject: mail.subject?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 200) || '(no subject)',
      text: (mail.text || htmlText(mail.html)).replace(/\0/gu, '').slice(0, maxTextCharacters),
      messageId: uniqueHeader('message-id') ? validMessageIds(mail.messageId)[0] ?? null : null,
      inReplyTo: uniqueHeader('in-reply-to') ? validMessageIds(mail.inReplyTo).at(-1) ?? null : null,
      references: uniqueHeader('references') ? references : [],
      attachments,
      automatic: mail.headers.some(header => header.key === 'auto-submitted' && header.value.toLowerCase() !== 'no'),
    };
  } catch {
    return { ...receipt, state: 'unreadable' };
  }
}

export function createSesInboxSource(
  options: SesInboxOptions,
  clients?: { readonly queue: Pick<SQSClient, 'send'>; readonly storage: Pick<S3Client, 'send'> },
): SesInboxSource {
  // EKS Pod Identity supplies credentials to the AWS SDK. No secret enters the provider contract.
  const queue = clients?.queue ?? new SQSClient({ region: options.region });
  const storage = clients?.storage ?? new S3Client({ region: options.region });
  const request = { QueueUrl: options.queueUrl };
  const abortable = (signal: AbortSignal | undefined) => (signal ? { abortSignal: signal } : {});
  return {
    async receive(signal) {
      const { Messages } = await queue.send(new ReceiveMessageCommand({ ...request, MaxNumberOfMessages: 1 }), abortable(signal));
      const delivery = Messages?.[0];
      if (!delivery) return undefined;
      if (!delivery.Body || !delivery.ReceiptHandle) throw new Error('SES inbox queue delivery is incomplete.');
      const receipt = readSesInboxReceipt(delivery.Body, options);
      let message: SesInboxMessage;
      if (receipt.spam === 'PASS' && receipt.virus === 'PASS') {
        const object = await storage.send(new GetObjectCommand({ Bucket: options.bucket, Key: receipt.key }), abortable(signal));
        const bytes = object.Body ? await readBody(object.Body.transformToWebStream(), object.ContentLength) : undefined;
        message = bytes ? await decodeSesInboxMessage(receipt, bytes) : { ...receipt, state: 'unreadable' };
      } else {
        message = { ...receipt, state: 'quarantined' };
      }
      return { message, receiptHandle: delivery.ReceiptHandle };
    },
    async acknowledge(receiptHandle, signal) {
      await queue.send(new DeleteMessageCommand({ ...request, ReceiptHandle: receiptHandle }), abortable(signal));
    },
  };
}

/** Returns true for SES's S3 bucket setup probe object (`AMAZON_SES_SETUP_NOTIFICATION`). */
export function isSesSetupNotificationObjectKey(key: string): boolean {
  return key.endsWith('AMAZON_SES_SETUP_NOTIFICATION');
}

/** Derives the SES message identity from the object key's final path segment. */
export function sesInboxMessageIdFromObjectKey(key: string): string {
  return key.slice(key.lastIndexOf('/') + 1);
}

const maxVerdictHeaderBlockBytes = 256 * 1024;

/**
 * Extracts `X-SES-Spam-Verdict` and `X-SES-Virus-Verdict` from the top RFC 5322
 * header block of a raw SES-stored message. SES prepends these headers above any
 * sender-supplied headers, so only the first occurrence in the header block is
 * honored; missing or unrecognized verdicts fail closed as `'UNKNOWN'`.
 */
export function extractSesInboxHeaderVerdicts(raw: Uint8Array): SesInboxHeaderVerdicts {
  const end = findHeaderBlockEnd(raw);
  const block = new TextDecoder('utf-8', { fatal: false })
    .decode(raw.subarray(0, end))
    .replace(/\r?\n[ \t]+/gu, ' ');
  const lines = block.split(/\r?\n/u);
  const firstVerdict = (headerName: string): SesInboxVerdict => {
    const prefix = `${headerName}:`;
    const line = lines.find((candidate) => candidate.toLowerCase().startsWith(prefix));
    if (!line) return 'UNKNOWN';
    const value = line.slice(prefix.length).trim().toUpperCase();
    return value === 'PASS' || value === 'FAIL' || value === 'GRAY' || value === 'PROCESSING_FAILED' ? value : 'UNKNOWN';
  };
  return {
    spam: firstVerdict('x-ses-spam-verdict'),
    virus: firstVerdict('x-ses-virus-verdict'),
  };
}

/**
 * Decodes a raw SES S3-stored mail object by extracting top-block SES verdicts
 * and delegating to {@link decodeSesInboxMessage}.
 */
export function decodeStoredSesInboxMessage(
  input: {
    readonly key: string;
    readonly receivedAt: string;
    readonly recipients: readonly string[];
    readonly id?: string;
  },
  raw: Uint8Array,
): Promise<SesInboxMessage> {
  const { spam, virus } = extractSesInboxHeaderVerdicts(raw);
  return decodeSesInboxMessage(
    {
      id: input.id ?? sesInboxMessageIdFromObjectKey(input.key),
      key: input.key,
      receivedAt: input.receivedAt,
      recipients: input.recipients,
      spam,
      virus,
    },
    raw,
  );
}

/** Deterministic in-memory SES object source for local proofs and tests. */
export function createMemorySesInboxObjectSource(
  messages: Readonly<Record<string, { readonly raw: string | Uint8Array; readonly lastModified: string }>>,
): SesInboxObjectSource {
  const toBytes = (raw: string | Uint8Array) => (typeof raw === 'string' ? new TextEncoder().encode(raw) : raw);
  return {
    async list() {
      return sortSesInboxObjects(
        Object.entries(messages).map(([key, value]) => ({
          key,
          size: toBytes(value.raw).byteLength,
          lastModified: value.lastModified,
        })),
      );
    },
    async read(key, maximumBytes) {
      if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) return undefined;
      const message = messages[key];
      if (!message) return undefined;
      const bytes = toBytes(message.raw);
      return bytes.byteLength <= maximumBytes ? new Uint8Array(bytes) : undefined;
    },
  };
}

/**
 * Lists and reads raw SES-stored messages under one S3 bucket prefix using the
 * workload's IAM identity (no static secrets enter the contract). Keys outside
 * `options.prefix` and objects exceeding `maximumBytes` are refused.
 */
export function createS3PrefixSesInboxObjectSource(
  options: SesInboxPrefixSourceOptions,
  client?: Pick<S3Client, 'send'>,
): SesInboxObjectSource {
  const storage = client ?? new S3Client(options.region ? { region: options.region } : {});
  const abortable = (signal?: AbortSignal) => (signal ? { abortSignal: signal } : {});
  return {
    async list(signal) {
      const found: SesInboxObjectMetadata[] = [];
      let continuationToken: string | undefined;
      do {
        const page = await storage.send(
          new ListObjectsV2Command({
            Bucket: options.bucket,
            Prefix: options.prefix,
            ...(continuationToken !== undefined ? { ContinuationToken: continuationToken } : {}),
          }),
          abortable(signal),
        );
        for (const object of page.Contents ?? []) {
          if (object.Key && object.Key !== options.prefix && object.LastModified !== undefined) {
            found.push({
              key: object.Key,
              size: object.Size ?? 0,
              lastModified: object.LastModified.toISOString(),
            });
          }
        }
        continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (continuationToken);
      return sortSesInboxObjects(found);
    },
    async read(key, maximumBytes, signal) {
      const limit = Math.min(maximumBytes, maxMessageBytes);
      if (!Number.isSafeInteger(limit) || limit < 1 || !key.startsWith(options.prefix) || key.includes('\0')) {
        return undefined;
      }
      const object = await storage.send(
        new GetObjectCommand({ Bucket: options.bucket, Key: key }),
        abortable(signal),
      ).catch(() => undefined);
      if (!object?.Body || object.ContentLength === undefined || !Number.isSafeInteger(object.ContentLength)
        || object.ContentLength < 1 || object.ContentLength > limit) {
        await object?.Body?.transformToWebStream?.().cancel().catch(() => undefined);
        return undefined;
      }
      if (typeof object.Body.transformToWebStream === 'function') {
        return readBody(object.Body.transformToWebStream(), object.ContentLength, limit);
      }
      const bytes = await object.Body.transformToByteArray();
      return bytes.byteLength <= limit ? bytes : undefined;
    },
  };
}

function sortSesInboxObjects(objects: readonly SesInboxObjectMetadata[]): readonly SesInboxObjectMetadata[] {
  return [...objects].sort((left, right) =>
    left.lastModified < right.lastModified ? -1
      : left.lastModified > right.lastModified ? 1
        : left.key < right.key ? -1
          : left.key > right.key ? 1
            : 0,
  );
}

function findHeaderBlockEnd(raw: Uint8Array): number {
  const limit = Math.min(raw.length, maxVerdictHeaderBlockBytes);
  for (let index = 0; index + 1 < limit; index += 1) {
    if (raw[index] === 10 && raw[index + 1] === 10) return index;
    if (index + 3 < limit && raw[index] === 13 && raw[index + 1] === 10 && raw[index + 2] === 13 && raw[index + 3] === 10) {
      return index;
    }
  }
  return limit;
}

async function readBody(
  stream: ReadableStream<Uint8Array>,
  length: number | undefined,
  maximumBytes: number = maxMessageBytes,
): Promise<Uint8Array | undefined> {
  if (length === undefined || !Number.isSafeInteger(length) || length < 1 || length > maximumBytes) {
    await stream.cancel();
    return undefined;
  }
  const body = new Uint8Array(length);
  const reader = stream.getReader();
  let size = 0;
  let done = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        done = true;
        if (size !== length) throw new Error('SES inbox object stream was incomplete.');
        return body;
      }
      if (chunk.value.byteLength > length - size) throw new Error('SES inbox object exceeded its declared size.');
      body.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
  } finally {
    if (!done) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  // typecast: callers validate each field of the JSON object before it enters the receipt.
  return value as Record<string, unknown>;
}

function verdict(value: unknown): SesInboxVerdict {
  const status = record(value).status;
  return status === 'PASS' || status === 'FAIL' || status === 'GRAY' || status === 'PROCESSING_FAILED' ? status : 'UNKNOWN';
}

function validMessageIds(value: string | undefined): string[] {
  return [...new Set((value ?? '').match(messageIdPattern)?.filter(id => id.length <= 254) ?? [])].slice(-20);
}

function displayName(value: string | null, index: number): string {
  return value?.replace(/[\/\\\p{Cc}\p{Cf}]/gu, '_').trim().slice(0, 180) || `attachment-${index + 1}`;
}

const invisibleHtmlElements = new Set(['script', 'style', 'template', 'iframe', 'object', 'svg', 'math']);
const blockHtmlElements = new Set(['article', 'br', 'div', 'li', 'p', 'section', 'td', 'tr']);

function htmlText(html: string | undefined): string {
  if (!html) return '';
  const nodes: DefaultTreeAdapterMap['childNode'][] = parseFragment(html.slice(0, 128_000)).childNodes.reverse();
  const parts: string[] = [];
  while (nodes.length > 0) {
    const node = nodes.pop();
    if (!node) break;
    if ('value' in node) parts.push(node.value);
    if (!('tagName' in node) || invisibleHtmlElements.has(node.tagName)) continue;
    if (blockHtmlElements.has(node.tagName)) parts.push('\n');
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i];
      if (child) nodes.push(child);
    }
  }
  return parts.join('').trim();
}
