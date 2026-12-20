import { Readable } from 'node:stream';
import { DeleteObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../../compiler/src/application-fetch-gateway/index.js';
import { qualifiedObjectStorageApplication } from './fixtures/qualified-object-storage/app.js';
import { readQualifiedObjectBody, removeQualifiedOwnedObject } from './support/qualified-object-storage.js';

// Admission/compilation only: no process, listener, credential read or S3 call.
describe('selected external generated object-storage journey admission', () => {
  it('projects the declared installation and credentials into the generated host environment', () => {
    const { graph, environment } = qualifiedObjectStorageApplication({
      endpoint: 'http://127.0.0.1:19000', bucket: 'admitted-bucket', region: 'us-east-1', prefix: 'owned-test-scope/',
    });
    expect(environment).toEqual(expect.arrayContaining([
      { name: 'ARCHIMANCY_OBJECT_STORAGE_ENDPOINT', value: 'http://127.0.0.1:19000' },
      { name: 'ARCHIMANCY_OBJECT_STORAGE_BUCKET', value: 'admitted-bucket' },
      { name: 'ARCHIMANCY_OBJECT_STORAGE_REGION', value: 'us-east-1' },
      { name: 'ARCHIMANCY_OBJECT_STORAGE_PREFIX', value: 'owned-test-scope/' },
    ]));
    for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
      expect(environment.find(entry => entry.name === name)).toMatchObject({
        valueFrom: { secretKeyRef: { name: 'qualified-object-credentials', key: name } },
      });
    }
    const emitted = generatedApplicationFetchGatewayModules(graph);
    if (!emitted) throw new Error('Selected graph emitted no Fetch gateway.');
    expect(emitted.files['gateway.generated.ts']).toContain('createS3ApplicationObjectStorageRuntime');
    expect(emitted.files['gateway.generated.ts']).toContain('"documents"');
  });
});

// Inert SDK transport and Node streams only; no storage or generated host effect.
describe('qualified object cleanup and response bounds', () => {
  function inertClient() {
    return new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'inert', secretAccessKey: 'inert' } });
  }

  it('deletes and verifies only the recorded version, leaving a newer version outside its authority', async () => {
    const client = inertClient();
    const send = vi.spyOn(client, 'send').mockImplementation(async command => {
      if (command instanceof DeleteObjectCommand) return { $metadata: {} };
      if (command instanceof HeadObjectCommand && command.input.VersionId === 'journey-version') {
        throw Object.assign(new Error('Owned version absent; later version still exists'), { $metadata: { httpStatusCode: 404 } });
      }
      throw new Error('Attempted to read the latest competing object.');
    });
    try {
      await removeQualifiedOwnedObject(client, 'bucket', 'isolated/key', { etag: 'journey-etag', version: 'journey-version' });
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[0]?.[0]).toBeInstanceOf(DeleteObjectCommand);
      expect(send.mock.calls[0]?.[0].input).toMatchObject({ VersionId: 'journey-version', IfMatch: 'journey-etag' });
      expect(send.mock.calls[1]?.[0].input).toMatchObject({ VersionId: 'journey-version' });
      for (const [, options] of send.mock.calls) expect(options).toMatchObject({ abortSignal: expect.any(AbortSignal) });
    } finally { send.mockRestore(); client.destroy(); }
  });

  it('refuses a changed unversioned object without unconditional retry or latest-version adoption', async () => {
    const client = inertClient();
    const conflict = Object.assign(new Error('Changed object'), { $metadata: { httpStatusCode: 412 } });
    const send = vi.spyOn(client, 'send').mockRejectedValue(conflict);
    try {
      await expect(removeQualifiedOwnedObject(client, 'bucket', 'isolated/key', { etag: 'original-etag' })).rejects.toBe(conflict);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0].input).toMatchObject({ IfMatch: 'original-etag' });
      expect(send.mock.calls[0]?.[0].input).not.toHaveProperty('VersionId');
    } finally { send.mockRestore(); client.destroy(); }
  });

  it('refuses missing or wildcard cleanup identity before any SDK effect', async () => {
    const client = inertClient();
    const send = vi.spyOn(client, 'send').mockRejectedValue(new Error('Inert regression transport refuses every request.'));
    try {
      for (const etag of ['', '*']) await expect(removeQualifiedOwnedObject(client, 'bucket', 'isolated/key', { etag })).rejects.toThrow('recorded upload identity');
      expect(send).not.toHaveBeenCalled();
    } finally { send.mockRestore(); client.destroy(); }
  });

  it('destroys a stalled response body on timeout so the journey can enter cleanup', async () => {
    const body = new Readable({ read() {} });
    await expect(readQualifiedObjectBody(body, 10)).rejects.toThrow('timed out');
    expect(body.destroyed).toBe(true);
  });

  it('reads the bounded real Node body and refuses oversized or unsupported responses', async () => {
    expect(await readQualifiedObjectBody(Readable.from([Buffer.from('hello')]))).toBe('hello');
    const oversized = Readable.from([Buffer.alloc(1025)]);
    await expect(readQualifiedObjectBody(oversized)).rejects.toThrow('fixture bound');
    expect(oversized.destroyed).toBe(true);
    await expect(readQualifiedObjectBody(undefined)).rejects.toThrow('selected Node');
  });
});
