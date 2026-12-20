import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { expect, it } from 'vitest';
import { qualifiedObjectStorageApplication } from './fixtures/qualified-object-storage/app.js';
import { describeLive, sleep } from './live-e2e-helpers.js';
import { availableGeneratedProcessPort, emitGeneratedFetchGatewayProcess, type GeneratedProcessHandle, startGeneratedProcess, stopGeneratedProcess, waitForGeneratedHttp } from './support/generated-process.js';
import { expectQualifiedObjectAbsent, type QualifiedOwnedObject, readQualifiedObjectBody, removeQualifiedOwnedObject } from './support/qualified-object-storage.js';

describeLive('generated object gateway on an admitted external installation', () => {
  // Starter is deterministic mechanics evidence. These require the actual
  // selected authentication/authority path, not a private test admission issuer.
  it.todo('OPEN: selected authenticated provider isolates owner and sibling upload/download intents');
  it.todo('OPEN: revoked authority after replacement refuses protected object effects');

  it.each(['upload-download', 'identical-retry', 'checksum-refusal', 'content-type-refusal', 'expired-intent', 'process-replacement'] as const)('executes the selected generated object journey: %s', async scenario => {
    // An explicit installation and bounded prefix must be admitted before opt-in.
    // There is no service/bucket creation and no alternate storage provider.
    const endpoint = required('QUALIFIED_OBJECT_ENDPOINT');
    const bucket = required('QUALIFIED_OBJECT_BUCKET');
    const region = required('QUALIFIED_OBJECT_REGION');
    const admittedPrefix = required('QUALIFIED_OBJECT_PREFIX');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9/_-]*\/$/u.test(admittedPrefix) || admittedPrefix.includes('..')) {
      throw new Error('An explicit non-root QUALIFIED_OBJECT_PREFIX ending in / is required.');
    }
    const parsedEndpoint = new URL(endpoint);
    if (!['http:', 'https:'].includes(parsedEndpoint.protocol) || parsedEndpoint.username || parsedEndpoint.password) {
      throw new Error('Selected object endpoint must be an explicit HTTP(S) connection without embedded credentials.');
    }
    const credentials = { accessKeyId: required('QUALIFIED_OBJECT_ACCESS_KEY'), secretAccessKey: required('QUALIFIED_OBJECT_SECRET_KEY') };
    const prefix = `${admittedPrefix}${randomUUID()}/`;
    const { graph, environment: declared } = qualifiedObjectStorageApplication({ endpoint, bucket, region, prefix });
    // Resolve only the declared object-storage environment: literal values, and
    // the two credential keys from their explicit operator-supplied sources.
    const credentialSources: Readonly<Record<string, string>> = {
      AWS_ACCESS_KEY_ID: 'QUALIFIED_OBJECT_ACCESS_KEY', AWS_SECRET_ACCESS_KEY: 'QUALIFIED_OBJECT_SECRET_KEY',
    };
    const environment: Record<string, string> = {};
    for (const entry of declared) {
      const name = String(entry.name);
      if (typeof entry.value === 'string') environment[name] = entry.value;
      else if (credentialSources[name]) environment[name] = required(credentialSources[name]);
      else throw new Error(`Object fixture has an unresolved declared environment entry ${name}.`);
    }
    const port = await availableGeneratedProcessPort();
    const publicEndpoint = `http://127.0.0.1:${port}`;
    Object.assign(environment, { ARCHIMANCY_HTTP_PORT: String(port), ARCHIMANCY_CURSOR_SECRET: randomUUID(), AWS_SESSION_TOKEN: '' });
    const client = new S3Client({ endpoint, region, forcePathStyle: true, credentials });
    const root = await mkdtemp(join(tmpdir(), 'archimancy-qualified-object-'));
    const processes: GeneratedProcessHandle[] = [];
    const keys = new Set<string>();
    const ownedObjects = new Map<string, QualifiedOwnedObject>();
    let failed = false;
    let primaryError: unknown;
    try {
      const source = await emitGeneratedFetchGatewayProcess(graph, root);
      const original = startGeneratedProcess(source, environment);
      processes.push(original);
      await waitForGeneratedHttp(`${publicEndpoint}/ready`, original);
      const body = 'hello';
      const sha256 = createHash('sha256').update(body).digest('hex');
      const declaration = { contentType: 'text/plain', size: Buffer.byteLength(body), sha256 };
      const intent = await runtimeRequest(publicEndpoint, 'createUpload', declaration);
      const key = objectKey(intent);
      if (!/^[a-f0-9]{32}\/[a-zA-Z0-9-]+$/u.test(key)) throw new Error('Generated intent escaped the expected isolated key scope.');
      keys.add(key);
      const uploadUrl = transferUrl(intent, publicEndpoint, 'upload');
      const headers = stringRecord(intent.headers);
      const storageKey = `${prefix}documents/${key}`;
      const upload = (content: string, uploadHeaders = headers) => fetch(uploadUrl, { method: 'PUT', headers: uploadHeaders, body: content, signal: AbortSignal.timeout(10_000) });

      if (scenario === 'checksum-refusal' || scenario === 'content-type-refusal' || scenario === 'expired-intent') {
        if (scenario === 'expired-intent') {
          const expiresAt = requiredString(intent.expiresAt);
          const remaining = Date.parse(expiresAt) - Date.now();
          if (!Number.isFinite(remaining) || remaining > 31_000) throw new Error('Generated intent did not have the bounded declared TTL.');
          await sleep(Math.max(0, remaining) + 100);
        }
        const response = scenario === 'content-type-refusal'
          ? await upload(body, { ...headers, 'content-type': 'application/json' })
          : await upload(scenario === 'checksum-refusal' ? 'other' : body);
        expect(response.status).toBe(scenario === 'expired-intent' ? 401 : 409);
        expect(await response.json()).toMatchObject({ error: scenario === 'expired-intent' ? 'object_intent_invalid'
          : scenario === 'checksum-refusal' ? 'object_integrity_mismatch' : 'object_intent_headers_mismatch' });
        await expectQualifiedObjectAbsent(client, bucket, storageKey);
      } else {
        const uploaded = await upload(body);
        expect(uploaded.status).toBe(201);
        const reference = record(await uploaded.json());
        const owned = { etag: requiredString(reference.etag),
          ...(reference.version !== undefined ? { version: requiredString(reference.version) } : {}) };
        ownedObjects.set(key, owned);
        expect(reference).toMatchObject({ key, size: 5, contentType: 'text/plain', sha256 });
        if (scenario === 'identical-retry') {
          // Repeat the same signed intent through the immutable provider retry.
          const retried = await upload(body);
          expect(retried.status).toBe(201);
          expect(await retried.json()).toMatchObject({ key, etag: owned.etag, ...(owned.version ? { version: owned.version } : {}) });
          expect((await upload('other')).status).toBe(409);
        }
        const completed = await runtimeRequest(publicEndpoint, 'completeUpload', { key, ...declaration });
        expect(completed).toMatchObject({ key, size: 5, contentType: 'text/plain', sha256 });
        expect(requiredString(completed.receipt).length).toBeGreaterThan(0);
        const selector = { Bucket: bucket, Key: storageKey, IfMatch: owned.etag,
          ...(owned.version !== undefined ? { VersionId: owned.version } : {}) };
        const metadata = await client.send(new HeadObjectCommand(selector), { abortSignal: AbortSignal.timeout(10_000) });
        expect(metadata).toMatchObject({ ContentLength: 5, ContentType: 'text/plain', Metadata: { 'archimancy-sha256': sha256 } });
        const stored = await client.send(new GetObjectCommand(selector), { abortSignal: AbortSignal.timeout(10_000) });
        expect(await readQualifiedObjectBody(stored.Body)).toBe(body);
        if (scenario === 'process-replacement') {
          const oldPid = original.child.pid;
          expect(oldPid).toBeDefined();
          await stopSuccessfully(original);
          const successor = startGeneratedProcess(source, environment);
          processes.push(successor);
          expect(successor.child.pid).toBeDefined();
          expect(successor.child.pid).not.toBe(oldPid);
          await waitForGeneratedHttp(`${publicEndpoint}/ready`, successor);
          expect(await runtimeRequest(publicEndpoint, 'completeUpload', { key, ...declaration })).toMatchObject({ key, sha256 });
        }
        const download = await runtimeRequest(publicEndpoint, 'createDownload', { key });
        const response = await fetch(transferUrl(download, publicEndpoint, 'download'), { signal: AbortSignal.timeout(10_000) });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('text/plain');
        expect(await response.text()).toBe(body);
      }
    } catch (error) { failed = true; primaryError = error; }
    const cleanupErrors: unknown[] = [];
    for (const handle of processes.reverse()) {
      try { await stopSuccessfully(handle); } catch (error) { cleanupErrors.push(error); }
    }
    for (const key of keys) {
      const storageKey = `${prefix}documents/${key}`;
      try {
        const owned = ownedObjects.get(key);
        if (owned) await removeQualifiedOwnedObject(client, bucket, storageKey, owned);
        // Refusal/lost-response paths have no recorded deletion authority.
        // A surprising object is reported; never adopt and delete its latest version.
        else await expectQualifiedObjectAbsent(client, bucket, storageKey);
      } catch (error) { cleanupErrors.push(error); }
    }
    client.destroy();
    try { await rm(root, { recursive: true, force: true }); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError(failed ? [primaryError, ...cleanupErrors] : cleanupErrors, 'Generated object journey cleanup failed.');
    if (failed) throw primaryError;
  }, 120_000);
});

async function stopSuccessfully(handle: GeneratedProcessHandle): Promise<void> {
  if (!await stopGeneratedProcess(handle.child) || handle.child.exitCode !== 0 || handle.child.signalCode !== null) {
    throw new Error('Generated object host required forced cleanup or exited abnormally.');
  }
}

async function runtimeRequest(endpoint: string, operation: string, input: object): Promise<Record<string, unknown>> {
  const response = await fetch(`${endpoint}/__archimancy/v1/runtime/objectStore.documents.${operation}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }), signal: AbortSignal.timeout(10_000),
  });
  expect(response.status).toBe(200);
  const envelope = record(await response.json());
  expect(envelope).toMatchObject({ protocol: 'archimancy.runtime/v1alpha1', operation: `objectStore.documents.${operation}` });
  return record(envelope.result);
}

function transferUrl(intent: Record<string, unknown>, endpoint: string, action: string): string {
  const url = new URL(requiredString(intent.url));
  if (url.origin !== endpoint || url.pathname !== `/__archimancy/v1/objects/documents/${action}`) {
    throw new Error('Generated object intent escaped the selected gateway.');
  }
  return url.href;
}

function objectKey(intent: Record<string, unknown>): string { return requiredString(record(intent.object).key); }
function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`Explicit admitted ${name} is required.`);
  return value;
}
function requiredString(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Generated object response requires a nonempty string.');
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected generated object response record.');
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record(value))) result[key] = requiredString(entry);
  return result;
}
