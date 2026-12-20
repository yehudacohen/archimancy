// typecast-file-boundary: signed S3 response fields are checked for presence and shape before conversion to the provider-neutral object contract.
import { createHash } from 'node:crypto';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import type {
  ApplicationObjectCompression,
  ApplicationObjectMetadata,
  ApplicationObjectReference,
  ApplicationObjectStorageRuntime,
  ApplicationS3ObjectStorageProvider,
  ApplicationSignedObjectIntent,
  ApplicationVerifiedObjectRead,
} from '@archimancy/archimancy';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface S3ApplicationObjectStorageRuntimeOptions {
  readonly store: string;
  readonly provider: ApplicationS3ObjectStorageProvider;
  /** Optional transparent storage compression (`'zstd'` compresses on put and decompresses seamlessly on read while preserving logical size & SHA-256). */
  readonly compression?: ApplicationObjectCompression;
  readonly client?: S3Client;
  readonly clientConfig?: Omit<S3ClientConfig, 'region' | 'endpoint' | 'forcePathStyle'>;
  readonly now?: () => Date;
}

const ZSTD_MAGIC = Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd]);

function hasZstdMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === ZSTD_MAGIC[0]
    && bytes[1] === ZSTD_MAGIC[1]
    && bytes[2] === ZSTD_MAGIC[2]
    && bytes[3] === ZSTD_MAGIC[3];
}

function isZstdStoredObject(
  metadata: Readonly<Record<string, string>> | undefined,
  contentEncoding: string | undefined,
  bytes?: Uint8Array,
  storeCompression?: ApplicationObjectCompression,
): boolean {
  if (metadata?.['archimancy-compression']?.toLowerCase() === 'zstd') return true;
  if (contentEncoding?.toLowerCase() === 'zstd') return true;
  return storeCompression === 'zstd' && Boolean(bytes && hasZstdMagic(bytes));
}

function parseLogicalSize(metadata: Readonly<Record<string, string>> | undefined): number | undefined {
  const raw = metadata?.['archimancy-logical-size']?.trim();
  if (!raw || !/^\d+$/u.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Concrete S3-compatible runtime used for Rook RGW, AWS S3, MinIO, and compatible services. */
export function createS3ApplicationObjectStorageRuntime(options: S3ApplicationObjectStorageRuntimeOptions): ApplicationObjectStorageRuntime {
  const client = options.client ?? new S3Client({
    ...options.clientConfig,
    region: options.provider.region,
    ...(options.provider.endpoint ? { endpoint: options.provider.endpoint } : {}),
    forcePathStyle: options.provider.forcePathStyle ?? Boolean(options.provider.endpoint),
  });
  const now = options.now ?? (() => new Date());
  const bucket = options.provider.bucket;
  const compression: ApplicationObjectCompression = options.compression ?? 'none';
  const keyFor = (key: string) => [options.provider.prefix?.replace(/^\/+|\/+$/g, ''), options.store, key].filter(Boolean).join('/');
  const expiresAt = (ttlSeconds: number) => new Date(now().getTime() + ttlSeconds * 1_000).toISOString();
  const reference = (
    key: string,
    size: number,
    contentType: string,
    sha256: string,
    response: { ETag?: string | undefined; VersionId?: string | undefined },
    storage?: { readonly compression?: ApplicationObjectCompression; readonly storedSize?: number },
  ): ApplicationObjectReference => ({
    store: options.store,
    key,
    size,
    contentType,
    sha256,
    ...(response.ETag ? { etag: response.ETag.replace(/^"|"$/g, '') } : {}),
    ...(response.VersionId ? { version: response.VersionId } : {}),
    ...(storage?.compression && storage.compression !== 'none' ? { compression: storage.compression } : {}),
    ...(storage?.storedSize !== undefined ? { storedSize: storage.storedSize } : {}),
  });
  const observe = async (key: string) => {
    try {
      const response = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: keyFor(key) }));
      const sha256 = objectDigest(response.Metadata?.['archimancy-sha256']);
      const wireSize = response.ContentLength;
      if (!sha256) throw new Error(`Object ${key} is missing valid archimancy-sha256 metadata.`);
      if (wireSize === undefined || !Number.isSafeInteger(wireSize) || wireSize < 0) throw new Error(`Object ${key} has an unverifiable size.`);
      if (!response.ETag) throw new Error(`Object ${key} has no ETag for a conditional integrity read.`);
      const storedZstd = isZstdStoredObject(response.Metadata, response.ContentEncoding);
      const logicalSize = storedZstd ? parseLogicalSize(response.Metadata) : wireSize;
      if (storedZstd && logicalSize === undefined) {
        throw new Error(`Compressed object ${key} is missing valid archimancy-logical-size metadata.`);
      }
      return {
        response,
        sha256,
        size: logicalSize ?? wireSize,
        wireSize,
        storedZstd,
        contentType: response.ContentType ?? 'application/octet-stream',
      };
    } catch (error) {
      if (isS3NotFound(error)) return undefined;
      throw error;
    }
  };
  const verify = async (key: string, observed: NonNullable<Awaited<ReturnType<typeof observe>>>): Promise<ApplicationObjectMetadata> => {
    // Signed/user metadata is a claim, not evidence about the object's bytes.
    // Pin the read to the observation and hash incrementally, never buffering
    // beyond the observed wire size.
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: keyFor(key), IfMatch: observed.response.ETag }));
    if (!response.Body) throw new Error(`Object ${key} has no body for integrity verification.`);
    const reader = response.Body.transformToWebStream().getReader();
    let complete = false;
    try {
      if (
        response.ETag !== observed.response.ETag
        || response.VersionId !== observed.response.VersionId
        || response.ContentLength !== observed.wireSize
        || (response.ContentType ?? 'application/octet-stream').toLowerCase() !== observed.contentType.toLowerCase()
        || objectDigest(response.Metadata?.['archimancy-sha256']) !== observed.sha256
      ) throw new Error(`Object ${key} changed during its conditional integrity read.`);
      if (observed.storedZstd) {
        const compressed = await readExactWireBytes(reader, key, observed.wireSize);
        const decompressed = new Uint8Array(zstdDecompressSync(compressed));
        if (decompressed.byteLength !== observed.size) {
          throw new Error(`Object ${key} decompressed body length does not match its observed logical size.`);
        }
        const actualDigest = createHash('sha256').update(decompressed).digest('hex');
        if (actualDigest !== observed.sha256) {
          throw new Error(`Object ${key} digest does not match its stored bytes.`);
        }
      } else {
        await verifyBody(reader, { key, size: observed.size, sha256: observed.sha256, contentType: observed.contentType });
      }
      complete = true;
      return {
        ...reference(
          key,
          observed.size,
          observed.contentType,
          observed.sha256,
          response,
          observed.storedZstd ? { compression: 'zstd', storedSize: observed.wireSize } : undefined,
        ),
        ...(response.LastModified ? { updatedAt: response.LastModified.toISOString() } : {}),
        ...(response.Metadata ? { custom: response.Metadata } : {}),
      };
    } finally {
      try {
        // Cancellation is best-effort: neither its rejection nor indefinitely
        // pending cleanup may suppress an already established integrity error.
        if (!complete) void reader.cancel().catch(() => undefined);
      } finally { reader.releaseLock(); }
    }
  };
  const head = async (key: string): Promise<ApplicationObjectMetadata | undefined> => {
    const observed = await observe(key);
    return observed ? verify(key, observed) : undefined;
  };
  return {
    async put(request) {
      const { key, contentType, ifAbsent } = request;
      const logicalBody = typeof request.body === 'string' ? new TextEncoder().encode(request.body) : new Uint8Array(request.body);
      const sha256 = createHash('sha256').update(logicalBody).digest('hex');
      if (request.sha256 && request.sha256.replace(/^sha256:/, '').toLowerCase() !== sha256) throw new Error(`Object ${request.key} SHA-256 does not match its declared digest.`);
      const useZstd = compression === 'zstd';
      const storedBody = useZstd ? new Uint8Array(zstdCompressSync(logicalBody)) : logicalBody;
      try {
        const response = await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key: keyFor(key),
          Body: storedBody,
          ContentLength: storedBody.byteLength,
          ContentType: contentType,
          ...(useZstd ? { ContentEncoding: 'zstd' } : {}),
          Metadata: {
            ...request.metadata,
            'archimancy-store': options.store,
            'archimancy-sha256': sha256,
            ...(useZstd
              ? { 'archimancy-compression': 'zstd', 'archimancy-logical-size': String(logicalBody.byteLength) }
              : {}),
          },
          ...(ifAbsent ? { IfNoneMatch: '*' } : {}),
        }));
        return reference(
          key,
          logicalBody.byteLength,
          contentType,
          sha256,
          response,
          useZstd ? { compression: 'zstd', storedSize: storedBody.byteLength } : undefined,
        );
      } catch (error) {
        if (!ifAbsent || !isS3PreconditionFailed(error)) throw error;
        const existing = await observe(key);
        if (
          existing
          && existing.size === logicalBody.byteLength
          && existing.contentType.toLowerCase() === contentType.toLowerCase()
          && existing.sha256 === sha256
        ) {
          return verify(key, existing);
        }
        throw new Error(
          `Immutable object ${key} already exists with different content or unverifiable metadata.`,
          { cause: error },
        );
      }
    },
    async get(key) {
      try {
        const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: keyFor(key) }));
        const rawBytes = response.Body ? new Uint8Array(await response.Body.transformToByteArray()) : new Uint8Array();
        if (rawBytes.byteLength === 0) return rawBytes;
        if (isZstdStoredObject(response.Metadata, response.ContentEncoding, rawBytes, compression)) {
          return new Uint8Array(zstdDecompressSync(rawBytes));
        }
        return rawBytes;
      } catch (error) {
        if (isS3NotFound(error)) return undefined;
        throw error;
      }
    },
    async readVerified(expected, signal) {
      const { key, size, sha256, contentType } = expected;
      if (!Number.isSafeInteger(size) || size < 1 || objectDigest(sha256) !== sha256) {
        throw new Error('Verified object read requires an exact size and SHA-256.');
      }
      try {
        const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: keyFor(key) }), signal ? { abortSignal: signal } : undefined);
        if (!response.Body) throw new Error(`Object ${key} has no body for integrity verification.`);
        const reader = response.Body.transformToWebStream().getReader();
        let complete = false;
        try {
          const storedZstd = isZstdStoredObject(response.Metadata, response.ContentEncoding);
          if (storedZstd) {
            if (response.ContentType !== contentType) {
              throw new Error(`Object ${key} does not match the expected size and media type.`);
            }
            const wireLength = response.ContentLength;
            const maxWireSize = Math.max(size * 2 + 1_024, 65_536);
            if (wireLength === undefined || !Number.isSafeInteger(wireLength) || wireLength < 4 || wireLength > maxWireSize) {
              throw new Error(`Object ${key} compressed size is out of bounds for the expected logical size.`);
            }
            const compressed = await readExactWireBytes(reader, key, wireLength, signal);
            const decompressed = new Uint8Array(zstdDecompressSync(compressed));
            if (decompressed.byteLength !== size) {
              throw new Error(`Object ${key} does not match the expected size and media type.`);
            }
            if (createHash('sha256').update(decompressed).digest('hex') !== sha256) {
              throw new Error(`Object ${key} digest does not match its stored bytes.`);
            }
            complete = true;
            return decompressed;
          }
          if (response.ContentLength !== size || response.ContentType !== contentType) {
            throw new Error(`Object ${key} does not match the expected size and media type.`);
          }
          const body = new Uint8Array(size);
          await verifyBody(reader, { key, size, sha256, contentType }, body, signal);
          complete = true;
          return body;
        } finally {
          if (!complete) void reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } catch (error) {
        if (isS3NotFound(error)) return undefined;
        throw error;
      }
    },
    head,
    async delete(key, deleteOptions) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: keyFor(key), ...(deleteOptions?.ifVersion ? { VersionId: deleteOptions.ifVersion } : {}) }));
    },
    async signUpload(request) {
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: keyFor(request.key),
        ContentType: request.contentType,
        // A signed PUT cannot safely trust a browser-declared size. The logical
        // store bounds the intent and completion verifies ContentLength from
        // the runtime's byte-verified metadata. Signing digest metadata binds a
        // declaration only; it does not prove that the uploaded bytes match it.
        Metadata: { 'archimancy-sha256': request.sha256 },
      });
      const intent: ApplicationSignedObjectIntent = {
        method: 'PUT',
        // typecast-boundary: aligned AWS SDK packages duplicate the private Smithy Client declaration under Bun; the public S3 client/command pair is runtime-compatible.
        url: await getSignedUrl(client as never, command, { expiresIn: request.ttlSeconds }),
        expiresAt: expiresAt(request.ttlSeconds),
        headers: { 'content-type': request.contentType, 'x-amz-meta-archimancy-sha256': request.sha256 },
        object: { store: options.store, key: request.key },
      };
      return intent;
    },
    async signDownload(request) {
      const command = new GetObjectCommand({ Bucket: bucket, Key: keyFor(request.key) });
      return {
        method: 'GET',
        // typecast-boundary: see signed upload; only the SDK's duplicated private handler member prevents structural assignment.
        url: await getSignedUrl(client as never, command, { expiresIn: request.ttlSeconds }),
        expiresAt: expiresAt(request.ttlSeconds),
        headers: {},
        object: { store: options.store, key: request.key },
      };
    },
  };
}

async function readExactWireBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  key: string,
  expectedSize: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const out = new Uint8Array(expectedSize);
  let size = 0;
  for (;;) {
    signal?.throwIfAborted();
    const chunk = await reader.read();
    if (chunk.done) break;
    if (!(chunk.value instanceof Uint8Array)) throw new Error(`Object ${key} returned a non-byte body.`);
    if (chunk.value.byteLength > expectedSize - size) throw new Error(`Object ${key} body exceeds its observed size.`);
    out.set(chunk.value, size);
    size += chunk.value.byteLength;
  }
  if (size !== expectedSize) throw new Error(`Object ${key} body length does not match its observed size.`);
  return out;
}

async function verifyBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  expected: ApplicationVerifiedObjectRead,
  body?: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  const hash = createHash('sha256');
  let size = 0;
  for (;;) {
    signal?.throwIfAborted();
    const chunk = await reader.read();
    if (chunk.done) break;
    if (!(chunk.value instanceof Uint8Array)) throw new Error(`Object ${expected.key} returned a non-byte body.`);
    if (chunk.value.byteLength > expected.size - size) throw new Error(`Object ${expected.key} body exceeds its observed size.`);
    body?.set(chunk.value, size);
    size += chunk.value.byteLength;
    hash.update(chunk.value);
  }
  if (size !== expected.size) throw new Error(`Object ${expected.key} body length does not match its observed size.`);
  if (hash.digest('hex') !== expected.sha256) throw new Error(`Object ${expected.key} digest does not match its stored bytes.`);
}

function objectDigest(value: string | undefined): string | undefined {
  return value && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

function isS3NotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = Reflect.get(error, 'name');
  const metadata = Reflect.get(error, '$metadata');
  return name === 'NoSuchKey' || name === 'NotFound' || Boolean(metadata && typeof metadata === 'object' && Reflect.get(metadata, 'httpStatusCode') === 404);
}

function isS3PreconditionFailed(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = Reflect.get(error, 'name');
  const metadata = Reflect.get(error, '$metadata');
  return name === 'PreconditionFailed'
    || Boolean(
      metadata
      && typeof metadata === 'object'
      && Reflect.get(metadata, 'httpStatusCode') === 412,
    );
}

/**
 * Read access to model weights under a bucket prefix, shaped for
 * `objectStoreDecisionModel` in `@archimancy/ml/decision-model` (structurally; this
 * package does not depend on it). Objects stream; nothing is buffered whole.
 * The ETag names each object's revision; the weights' digest is computed from the bytes.
 */
export function createS3DecisionModelObjectStore(options: { readonly bucket: string; readonly client: S3Client }): {
  list(prefix: string, signal?: AbortSignal): Promise<{ readonly key: string; readonly sizeBytes: number; readonly etag?: string }[]>;
  open(key: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
} {
  return {
    async list(prefix, signal) {
      const objects: { key: string; sizeBytes: number; etag?: string }[] = [];
      let token: string | undefined;
      do {
        const page = await options.client.send(new ListObjectsV2Command({ Bucket: options.bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }), signal ? { abortSignal: signal } : undefined);
        for (const object of page.Contents ?? []) {
          if (object.Key === undefined || object.Size === undefined) continue;
          objects.push({ key: object.Key, sizeBytes: object.Size, ...(object.ETag ? { etag: object.ETag.replace(/^"|"$/g, '') } : {}) });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return objects;
    },
    async open(key, signal) {
      const response = await options.client.send(new GetObjectCommand({ Bucket: options.bucket, Key: key }), signal ? { abortSignal: signal } : undefined);
      if (!response.Body) throw new Error(`Object ${key} has no body.`);
      return response.Body.transformToWebStream();
    },
  };
}
