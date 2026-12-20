import { Readable } from 'node:stream';
import { DeleteObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';

/** Private test cleanup authority captured from the public successful PUT response. */
export interface QualifiedOwnedObject {
  readonly etag: string;
  readonly version?: string;
}

export async function removeQualifiedOwnedObject(client: S3Client, bucket: string, key: string, owned: QualifiedOwnedObject): Promise<void> {
  if (!owned.etag.trim() || owned.etag === '*' || (owned.version !== undefined && !owned.version.trim())) {
    throw new Error('Object cleanup requires the recorded upload identity.');
  }
  // Never select the latest version during cleanup. For an unversioned object,
  // conditional deletion refuses different content; unsupported conditions fail.
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key,
    IfMatch: owned.etag, ...(owned.version !== undefined ? { VersionId: owned.version } : {}),
  }), { abortSignal: AbortSignal.timeout(10_000) });
  await expectQualifiedObjectAbsent(client, bucket, key, owned.version);
}

export async function expectQualifiedObjectAbsent(client: S3Client, bucket: string, key: string, version?: string): Promise<void> {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key,
      ...(version !== undefined ? { VersionId: version } : {}),
    }), { abortSignal: AbortSignal.timeout(10_000) });
  } catch (error) {
    if (typeof error === 'object' && error !== null && '$metadata' in error
      && typeof error.$metadata === 'object' && error.$metadata !== null
      && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 404) return;
    throw error;
  }
  throw new Error('Refused or journey-owned object remains in the selected provider.');
}

/** SDK send cancellation ends at headers; separately bound and destroy its Node body. */
export async function readQualifiedObjectBody(body: unknown, timeoutMs = 10_000): Promise<string> {
  if (!(body instanceof Readable)) throw new Error('Expected the selected Node SDK response body.');
  const timer = setTimeout(() => body.destroy(new Error('Object response body timed out.')), timeoutMs);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk)
        : chunk instanceof Uint8Array ? Buffer.from(chunk) : undefined;
      if (!bytes) throw new Error('Unexpected object response body chunk.');
      size += bytes.length;
      if (size > 1024) throw new Error('Object response exceeds the declared fixture bound.');
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    clearTimeout(timer);
    body.destroy();
  }
}
