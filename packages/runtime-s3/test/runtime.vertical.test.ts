// typecast-file-boundary: the injected AWS client is a deliberately minimal
// protocol double used to prove retry-safe immutable object semantics.
import { createHash } from 'node:crypto';
import { createApplicationFetchGateway } from '@archimancy/archimancy';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';
import { createS3ApplicationObjectStorageRuntime, createS3DecisionModelObjectStore } from '../src/index.js';

describe('S3 application object storage runtime', () => {
  it('reads exact published bytes in one request and cancels a body outside the grant', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const expected = {
      key: 'proof.bin', size: bytes.length, contentType: 'application/octet-stream',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const fixture = integrityFixture(bytes);
    await expect(fixture.runtime.readVerified?.(expected)).resolves.toEqual(bytes);
    expect(fixture.commands).toEqual(['GetObjectCommand']);
    const wrongType = integrityFixture(bytes, { getContentType: 'text/html' });
    await expect(wrongType.runtime.readVerified?.(expected)).rejects.toThrow(/media type/);
    expect(wrongType.cancelled()).toBe(true);
    const overrun = integrityFixture(bytes, { getSize: 1 });
    await expect(overrun.runtime.readVerified?.({ ...expected, size: 1 })).rejects.toThrow(/exceeds/);
    expect(overrun.cancelled()).toBe(true);
    const forged = integrityFixture(new Uint8Array([4, 3, 2, 1]), { digest: expected.sha256 });
    await expect(forged.runtime.readVerified?.(expected)).rejects.toThrow(/digest/);
  });
  it('rejects forged matching digest metadata when the existing bytes differ', async () => {
    const expected = new Uint8Array([1, 2, 3, 4]);
    const forged = new Uint8Array([4, 3, 2, 1]);
    const sha256 = createHash('sha256').update(expected).digest('hex');
    const runtime = createS3ApplicationObjectStorageRuntime({
      store: 'artifacts', provider: { kind: 's3', bucket: 'objects', region: 'us-east-1' },
      client: {
        async send(command: object) {
          if (command.constructor.name === 'PutObjectCommand') {
            throw Object.assign(new Error('precondition failed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
          }
          return {
            ContentLength: forged.byteLength, ContentType: 'application/octet-stream',
            Metadata: { 'archimancy-sha256': sha256 }, ETag: '"stable-etag"',
            Body: { transformToWebStream: () => new ReadableStream<Uint8Array>({
              start(controller) { controller.enqueue(forged); controller.close(); },
            }) },
          };
        },
      } as never,
    });
    await expect(runtime.put({ key: 'proof.bin', body: expected, contentType: 'application/octet-stream', ifAbsent: true }))
      .rejects.toThrow();
  });

  it('adopts an identical immutable object after a retry-safe conditional PUT conflict', async () => {
    const body = 'durable result';
    const sha256 = createHash('sha256').update(body).digest('hex');
    const commands: string[] = [];
    const runtime = createS3ApplicationObjectStorageRuntime({
      store: 'artifacts',
      provider: {
        kind: 's3',
        bucket: 'objects',
        region: 'us-east-1',
      },
      client: {
        async send(command: object) {
          commands.push(command.constructor.name);
          if (command.constructor.name === 'PutObjectCommand') {
            throw Object.assign(new Error('precondition failed'), {
              name: 'PreconditionFailed',
              $metadata: { httpStatusCode: 412 },
            });
          }
          return {
            ContentLength: new TextEncoder().encode(body).byteLength,
            ContentType: 'application/json',
            Metadata: { 'archimancy-sha256': sha256 },
            ETag: '"stable-etag"',
            Body: { transformToWebStream: () => new ReadableStream<Uint8Array>({
              start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); },
            }) },
          };
        },
      } as never,
    });

    await expect(
      runtime.put({
        key: 'reviews/decision.json',
        body,
        contentType: 'application/json',
        ifAbsent: true,
      }),
    ).resolves.toMatchObject({
      key: 'reviews/decision.json',
      sha256,
      etag: 'stable-etag',
    });
    expect(commands).toEqual(['PutObjectCommand', 'HeadObjectCommand', 'GetObjectCommand']);
  });

  it('fails closed when an immutable retry encounters different existing content', async () => {
    const runtime = createS3ApplicationObjectStorageRuntime({
      store: 'artifacts',
      provider: {
        kind: 's3',
        bucket: 'objects',
        region: 'us-east-1',
      },
      client: {
        async send(command: object) {
          if (command.constructor.name === 'PutObjectCommand') {
            throw Object.assign(new Error('precondition failed'), {
              name: 'PreconditionFailed',
              $metadata: { httpStatusCode: 412 },
            });
          }
          return {
            ContentLength: 9,
            ContentType: 'application/json',
            Metadata: { 'archimancy-sha256': '0'.repeat(64) },
            ETag: '"stable-etag"',
          };
        },
      } as never,
    });

    await expect(
      runtime.put({
        key: 'reviews/decision.json',
        body: 'durable result',
        contentType: 'application/json',
        ifAbsent: true,
      }),
    ).rejects.toThrow(
      'already exists with different content or unverifiable metadata',
    );
  });

  it('does not treat caller-supplied HEAD digest metadata as upload-completion proof', async () => {
    const claimed = new Uint8Array([1, 2, 3, 4]);
    const stored = new Uint8Array([4, 3, 2, 1]);
    const fixture = integrityFixture(stored, { digest: createHash('sha256').update(claimed).digest('hex') });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow(/digest|integrity/i);
    expect(fixture.commands).toEqual(['HeadObjectCommand', 'GetObjectCommand']);
  });

  it('does not issue an application completion receipt for forged S3 digest metadata', async () => {
    const sha256 = createHash('sha256').update(new Uint8Array([1, 2, 3, 4])).digest('hex');
    const fixture = integrityFixture(new Uint8Array([4, 3, 2, 1]), { digest: sha256 });
    const gateway = createApplicationFetchGateway({
      identity: { kind: 'identity-provider', authenticate: () => testApplicationAdmission('alice') },
      cursorSecret: 'object-integrity-test-key-at-least-thirty-two-bytes',
      objects: [{ name: 'artifacts', mode: 'immutable', maxObjectBytes: 4, contentTypes: ['application/octet-stream'],
        browser: { upload: 'signed', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 }, runtime: fixture.runtime }],
    });
    const request = (operation: string, input: unknown) => new Request(`https://example.test/__archimancy/v1/runtime/objectStore.artifacts.${operation}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }),
    });
    try {
      const intent = await gateway.handle(request('createUpload', { contentType: 'application/octet-stream', size: 4, sha256 }));
      expect(intent.status).toBe(200);
      const payload = await intent.json();
      const key = payload.result.object.key;
      expect(typeof key).toBe('string');
      const completion = await gateway.handle(request('completeUpload', { key, contentType: 'application/octet-stream', size: 4, sha256 }));
      expect(completion.status).toBe(503);
      expect(await completion.json()).toEqual({ error: 'object_storage_unavailable', store: 'artifacts' });
      expect(fixture.commands).toEqual(['HeadObjectCommand', 'GetObjectCommand']);
    } finally { await gateway.close(); }
  });

  it('returns byte-verified metadata and pins the read to the observed ETag', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fixture = integrityFixture(bytes);
    await expect(fixture.runtime.head('proof.bin')).resolves.toMatchObject({
      size: 4, sha256: createHash('sha256').update(bytes).digest('hex'), etag: 'stable-etag',
    });
    expect(fixture.getInputs).toEqual([{ Bucket: 'objects', Key: 'artifacts/proof.bin', IfMatch: '"stable-etag"' }]);
  });

  it.each([
    ['missing ETag', { etag: undefined }],
    ['missing digest', { digest: undefined }],
    ['malformed digest', { digest: 'not-a-digest' }],
    ['missing size', { size: undefined }],
    ['negative size', { size: -1 }],
    ['fractional size', { size: 1.5 }],
  ])('fails closed before reading an object with %s', async (_label, overrides) => {
    const fixture = integrityFixture(new Uint8Array([1, 2, 3, 4]), overrides);
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow();
    expect(fixture.commands).toEqual(['HeadObjectCommand']);
  });

  it('propagates missing read authority rather than adopting an immutable collision', async () => {
    const denied = Object.assign(new Error('read denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fixture = integrityFixture(bytes, { putConflict: true, getError: denied });
    await expect(fixture.runtime.put({ key: 'proof.bin', body: bytes, contentType: 'application/octet-stream', ifAbsent: true }))
      .rejects.toThrow('read denied');
    expect(fixture.commands).toEqual(['PutObjectCommand', 'HeadObjectCommand', 'GetObjectCommand']);
  });

  it('rejects an obviously different collision without reading its body', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fixture = integrityFixture(bytes, { putConflict: true, size: 3 });
    await expect(fixture.runtime.put({ key: 'proof.bin', body: bytes, contentType: 'application/octet-stream', ifAbsent: true }))
      .rejects.toThrow('already exists with different content or unverifiable metadata');
    expect(fixture.commands).toEqual(['PutObjectCommand', 'HeadObjectCommand']);
  });

  it('does not widen retry adoption to unrelated conflict responses', async () => {
    const conflict = Object.assign(new Error('conditional request conflict'), { name: 'ConditionalRequestConflict', $metadata: { httpStatusCode: 409 } });
    const fixture = integrityFixture(new Uint8Array([1]), { putError: conflict });
    await expect(fixture.runtime.put({ key: 'proof.bin', body: new Uint8Array([1]), contentType: 'application/octet-stream', ifAbsent: true }))
      .rejects.toThrow('conditional request conflict');
    expect(fixture.commands).toEqual(['PutObjectCommand']);
  });

  it.each([
    ['changed ETag', { getEtag: '"changed"' }],
    ['changed version', { version: 'one', getVersion: 'two' }],
    ['changed size header', { getSize: 5 }],
    ['changed content type', { getContentType: 'text/plain' }],
    ['changed digest header', { getDigest: '0'.repeat(64) }],
  ])('rejects a conditional read with %s', async (_label, overrides) => {
    const fixture = integrityFixture(new Uint8Array([1, 2, 3, 4]), overrides);
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow();
    expect(fixture.cancelled()).toBe(true);
  });

  it('rejects a body longer than the observed size and cancels the remaining stream', async () => {
    const fixture = integrityFixture(new Uint8Array([1, 2, 3, 4]), { size: 3, getSize: 3 });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow(/size|length/i);
    expect(fixture.cancelled()).toBe(true);
  });

  it.each([
    ['NoSuchKey', Object.assign(new Error('missing key'), { name: 'NoSuchKey' })],
    ['NotFound', Object.assign(new Error('not found'), { name: 'NotFound' })],
    ['HTTP 404 metadata', Object.assign(new Error('missing'), { name: 'UnknownError', $metadata: { httpStatusCode: 404 } })],
  ])('readVerified returns undefined for %s', async (_label, getError) => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const fixture = integrityFixture(bytes, { getError });
    await expect(
      fixture.runtime.readVerified?.({ key: 'missing.bin', contentType: 'application/octet-stream', size: bytes.byteLength, sha256 }),
    ).resolves.toBeUndefined();
  });

  it('readVerified rethrows transient storage errors instead of returning undefined', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const outage = Object.assign(new Error('service unavailable'), {
      name: 'ServiceUnavailable',
      $metadata: { httpStatusCode: 503 },
    });
    const fixture = integrityFixture(bytes, { getError: outage });
    await expect(
      fixture.runtime.readVerified?.({ key: 'unavailable.bin', contentType: 'application/octet-stream', size: bytes.byteLength, sha256 }),
    ).rejects.toThrow('service unavailable');
  });

  it.each(['pending', 'rejecting'])('preserves a known integrity failure with %s cancellation', async cancellation => {
    let releaseCancellation: (() => void) | undefined;
    const cancelWait = new Promise<void>(resolve => { releaseCancellation = resolve; });
    const fixture = integrityFixture(new Uint8Array([1, 2, 3, 4]), {
      size: 3, getSize: 3, cancelWait,
      ...(cancellation === 'rejecting' ? { cancelError: new Error('cleanup failed') } : {}),
    });
    let state = 'pending';
    let failure: unknown;
    const outcome = fixture.runtime.head('proof.bin').then(
      () => { state = 'resolved'; },
      error => { state = 'rejected'; failure = error; },
    );
    try {
      // SDK/stream operations here are inert, already resolved promises. This
      // tests ordering of an established failure, not a network/read deadline.
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      expect(fixture.cancelled()).toBe(true);
      expect(state).toBe('rejected');
      expect(failure).toMatchObject({ message: expect.stringContaining('observed size') });
      expect(fixture.streamLocked()).toBe(false);
    } finally {
      releaseCancellation?.();
      await outcome;
    }
  });

  it('rejects a truncated body', async () => {
    const fixture = integrityFixture(new Uint8Array([1, 2, 3]), { size: 4, getSize: 4 });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow(/size|length/i);
  });

  it('preserves stream failure rather than returning verified metadata', async () => {
    const fixture = integrityFixture(new Uint8Array([1]), { bodyError: new Error('read interrupted') });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow('read interrupted');
  });

  it('requires a body even when the metadata declares an empty object', async () => {
    const fixture = integrityFixture(new Uint8Array(), { missingBody: true });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow(/body/i);
  });

  it('verifies an empty object without treating the empty digest as missing', async () => {
    const fixture = integrityFixture(new Uint8Array());
    await expect(fixture.runtime.head('proof.bin')).resolves.toMatchObject({ size: 0, sha256: createHash('sha256').digest('hex') });
  });

  it.each([['PreconditionFailed', 412], ['NoSuchKey', 404]])('does not treat a subsequent %s as verified absence', async (name, httpStatusCode) => {
    const changed = Object.assign(new Error('object changed'), { name, $metadata: { httpStatusCode } });
    const fixture = integrityFixture(new Uint8Array([1]), { getError: changed });
    await expect(fixture.runtime.head('proof.bin')).rejects.toThrow('object changed');
  });

  it('returns absence only when the initial HEAD establishes absence', async () => {
    const absent = Object.assign(new Error('absent'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
    const fixture = integrityFixture(new Uint8Array([1]), { headError: absent });
    await expect(fixture.runtime.head('proof.bin')).resolves.toBeUndefined();
    expect(fixture.commands).toEqual(['HeadObjectCommand']);
  });

  it('snapshots mutable PUT bytes before hashing and handing them to the SDK', async () => {
    const body = new Uint8Array([1, 2, 3, 4]);
    const expected = createHash('sha256').update(body).digest('hex');
    const runtime = createS3ApplicationObjectStorageRuntime({
      store: 'artifacts', provider: { kind: 's3', bucket: 'objects', region: 'us-east-1' },
      client: {
        async send(command: unknown) {
          if (!(command instanceof PutObjectCommand)) throw new Error('Unexpected fixture command.');
          body.fill(9);
          expect(command.input.Body).toEqual(new Uint8Array([1, 2, 3, 4]));
          expect(command.input.Metadata?.['archimancy-sha256']).toBe(expected);
          return { ETag: '"written"' };
        },
      } as never,
    });
    await expect(runtime.put({ key: 'proof.bin', body, contentType: 'application/octet-stream' }))
      .resolves.toMatchObject({ sha256: expected, size: 4, etag: 'written' });
  });

  it('transparently ZSTD-compresses objects on put, verifies logical integrity, and seamlessly reads legacy uncompressed objects', async () => {
    interface StoredEntry {
      body: Uint8Array;
      contentType: string;
      contentEncoding?: string;
      metadata: Record<string, string>;
      etag: string;
    }
    const objects = new Map<string, StoredEntry>();
    let seq = 0;
    const fakeClient = {
      async send(command: unknown) {
        if (command instanceof PutObjectCommand) {
          const key = String(command.input.Key);
          if (command.input.IfNoneMatch === '*' && objects.has(key)) {
            throw Object.assign(new Error('precondition failed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
          }
          const rawBody = command.input.Body instanceof Uint8Array
            ? new Uint8Array(command.input.Body)
            : new TextEncoder().encode(String(command.input.Body ?? ''));
          seq += 1;
          const etag = `"etag-${seq}"`;
          objects.set(key, {
            body: rawBody,
            contentType: String(command.input.ContentType ?? 'application/octet-stream'),
            ...(command.input.ContentEncoding ? { contentEncoding: command.input.ContentEncoding } : {}),
            metadata: { ...(command.input.Metadata ?? {}) },
            etag,
          });
          return { ETag: etag };
        }
        if (command instanceof HeadObjectCommand) {
          const entry = objects.get(String(command.input.Key));
          if (!entry) throw Object.assign(new Error('not found'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
          return {
            ContentLength: entry.body.byteLength,
            ContentType: entry.contentType,
            ...(entry.contentEncoding ? { ContentEncoding: entry.contentEncoding } : {}),
            Metadata: entry.metadata,
            ETag: entry.etag,
          };
        }
        if (command instanceof GetObjectCommand) {
          const entry = objects.get(String(command.input.Key));
          if (!entry) throw Object.assign(new Error('not found'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
          if (command.input.IfMatch && command.input.IfMatch !== entry.etag) {
            throw Object.assign(new Error('precondition failed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
          }
          return {
            ContentLength: entry.body.byteLength,
            ContentType: entry.contentType,
            ...(entry.contentEncoding ? { ContentEncoding: entry.contentEncoding } : {}),
            Metadata: entry.metadata,
            ETag: entry.etag,
            Body: {
              transformToByteArray: async () => new Uint8Array(entry.body),
              transformToWebStream: () => new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(entry.body);
                  controller.close();
                },
              }),
            },
          };
        }
        throw new Error(`Unexpected command ${String(command)}`);
      },
    };

    const uncompressedRuntime = createS3ApplicationObjectStorageRuntime({
      store: 'snapshots',
      provider: { kind: 's3', bucket: 'objects', region: 'us-east-1', prefix: 'staging' },
      client: fakeClient as never,
    });
    const zstdRuntime = createS3ApplicationObjectStorageRuntime({
      store: 'snapshots',
      provider: { kind: 's3', bucket: 'objects', region: 'us-east-1', prefix: 'staging' },
      compression: 'zstd',
      client: fakeClient as never,
    });

    // Highly compressible payload proves wire compression while keeping logical size & SHA-256 intact.
    const logicalText = JSON.stringify({ entries: Array.from({ length: 120 }, (_, i) => ({ index: i, status: 'verified', label: 'repeatable-payload-block' })) });
    const logicalBytes = new TextEncoder().encode(logicalText);
    const logicalSha256 = createHash('sha256').update(logicalBytes).digest('hex');

    const written = await zstdRuntime.put({
      key: 'batch/payload.json',
      body: logicalBytes,
      contentType: 'application/json',
      ifAbsent: true,
    });
    const stored = objects.get('staging/snapshots/batch/payload.json');
    expect(stored).toBeDefined();
    expect(stored!.body.byteLength).toBeLessThan(logicalBytes.byteLength / 3);
    expect(stored!.contentEncoding).toBe('zstd');
    expect(stored!.metadata['archimancy-compression']).toBe('zstd');
    expect(stored!.metadata['archimancy-logical-size']).toBe(String(logicalBytes.byteLength));
    expect(stored!.metadata['archimancy-sha256']).toBe(logicalSha256);

    expect(written).toMatchObject({
      store: 'snapshots',
      key: 'batch/payload.json',
      size: logicalBytes.byteLength,
      storedSize: stored!.body.byteLength,
      compression: 'zstd',
      sha256: logicalSha256,
    });

    // Idempotent retry on identical content succeeds cleanly.
    const retry = await zstdRuntime.put({
      key: 'batch/payload.json',
      body: logicalBytes,
      contentType: 'application/json',
      ifAbsent: true,
    });
    expect(retry.sha256).toBe(logicalSha256);
    expect(retry.size).toBe(logicalBytes.byteLength);

    // head(), get(), and readVerified() transparently decompress and report logical metadata.
    const headed = await zstdRuntime.head('batch/payload.json');
    expect(headed).toMatchObject({
      size: logicalBytes.byteLength,
      storedSize: stored!.body.byteLength,
      compression: 'zstd',
      sha256: logicalSha256,
    });
    const fetched = await zstdRuntime.get('batch/payload.json');
    expect(fetched).toEqual(logicalBytes);
    const verified = await zstdRuntime.readVerified!({
      key: 'batch/payload.json',
      size: logicalBytes.byteLength,
      sha256: logicalSha256,
      contentType: 'application/json',
    });
    expect(verified).toEqual(logicalBytes);

    // Pre-existing uncompressed legacy object is seamlessly readable by the zstd runtime.
    const legacyBytes = new TextEncoder().encode('legacy-uncompressed-document');
    const legacySha256 = createHash('sha256').update(legacyBytes).digest('hex');
    await uncompressedRuntime.put({
      key: 'legacy/doc.txt',
      body: legacyBytes,
      contentType: 'text/plain',
    });
    expect(await zstdRuntime.get('legacy/doc.txt')).toEqual(legacyBytes);
    expect(await zstdRuntime.head('legacy/doc.txt')).toMatchObject({
      size: legacyBytes.byteLength,
      sha256: legacySha256,
    });
    const legacyVerified = await zstdRuntime.readVerified!({
      key: 'legacy/doc.txt',
      size: legacyBytes.byteLength,
      sha256: legacySha256,
      contentType: 'text/plain',
    });
    expect(legacyVerified).toEqual(legacyBytes);

    // Tampered metadata digest fails closed on compressed reads.
    stored!.metadata['archimancy-sha256'] = '0'.repeat(64);
    await expect(zstdRuntime.head('batch/payload.json')).rejects.toThrow(/digest does not match/u);
  });
});

interface IntegrityFixtureOptions {
  readonly digest?: string | undefined;
  readonly etag?: string | undefined;
  readonly size?: number | undefined;
  readonly version?: string;
  readonly getEtag?: string;
  readonly getVersion?: string;
  readonly getSize?: number;
  readonly getContentType?: string;
  readonly getDigest?: string;
  readonly missingBody?: boolean;
  readonly putConflict?: boolean;
  readonly putError?: Error;
  readonly headError?: Error;
  readonly getError?: Error;
  readonly bodyError?: Error;
  readonly cancelWait?: Promise<void>;
  readonly cancelError?: Error;
}

function integrityFixture(bytes: Uint8Array, options: IntegrityFixtureOptions = {}) {
  const digest = Object.hasOwn(options, 'digest') ? options.digest : createHash('sha256').update(bytes).digest('hex');
  const etag = Object.hasOwn(options, 'etag') ? options.etag : '"stable-etag"';
  const size = Object.hasOwn(options, 'size') ? options.size : bytes.byteLength;
  const commands: string[] = [];
  const getInputs: unknown[] = [];
  let cancelled = false;
  let stream: ReadableStream<Uint8Array> | undefined;
  const runtime = createS3ApplicationObjectStorageRuntime({
    store: 'artifacts', provider: { kind: 's3', bucket: 'objects', region: 'us-east-1' },
    client: {
      async send(command: unknown) {
        if (!(command instanceof HeadObjectCommand || command instanceof GetObjectCommand || command instanceof PutObjectCommand)) {
          throw new Error('Unexpected fixture command.');
        }
        commands.push(command.constructor.name);
        if (command instanceof PutObjectCommand) {
          if (options.putError) throw options.putError;
          if (options.putConflict) throw Object.assign(new Error('precondition failed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
          return { ETag: etag };
        }
        if (command instanceof HeadObjectCommand && options.headError) throw options.headError;
        if (command instanceof GetObjectCommand) {
          getInputs.push(command.input);
          if (options.getError) throw options.getError;
          let emitted = false;
          return {
            ContentLength: options.getSize ?? size,
            ContentType: options.getContentType ?? 'application/octet-stream',
            Metadata: { 'archimancy-sha256': options.getDigest ?? digest },
            ETag: options.getEtag ?? etag, VersionId: options.getVersion ?? options.version,
            ...(!options.missingBody ? { Body: { transformToWebStream: () => {
              stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (options.bodyError) { controller.error(options.bodyError); return; }
                if (emitted) controller.close();
                else { emitted = true; controller.enqueue(bytes); }
              },
              cancel() {
                cancelled = true;
                return options.cancelError ? Promise.reject(options.cancelError) : options.cancelWait;
              },
              }, { highWaterMark: 0 });
              return stream;
            } } } : {}),
          };
        }
        return { ContentLength: size, ContentType: 'application/octet-stream', Metadata: { 'archimancy-sha256': digest }, ETag: etag, VersionId: options.version };
      },
    } as never,
  });
  return { runtime, commands, getInputs, cancelled: () => cancelled, streamLocked: () => stream?.locked };
}

describe('S3 decision model object store', () => {
  it('lists every page under a prefix and streams an object', async () => {
    const pages = [
      { Contents: [{ Key: 'm/config.json', Size: 2, ETag: '"abc"' }], IsTruncated: true, NextContinuationToken: 'next' },
      { Contents: [{ Key: 'm/model.safetensors', Size: 4 }], IsTruncated: false },
    ];
    const seen: unknown[] = [];
    const client = { async send(command: { constructor: { name: string }; input: Record<string, unknown> }) {
      seen.push([command.constructor.name, command.input.ContinuationToken, command.input.Prefix]);
      if (command.constructor.name === 'ListObjectsV2Command') return pages[command.input.ContinuationToken ? 1 : 0];
      return { Body: { transformToWebStream: () => new Response('data').body } };
    } };
    const store = createS3DecisionModelObjectStore({ bucket: 'weights', client: client as never });
    expect(await store.list('m/')).toEqual([{ key: 'm/config.json', sizeBytes: 2, etag: 'abc' }, { key: 'm/model.safetensors', sizeBytes: 4 }]);
    expect(await new Response(await store.open('m/config.json')).text()).toBe('data');
    expect(seen[0]).toEqual(['ListObjectsV2Command', undefined, 'm/']);
  });
});
