import { performance } from 'node:perf_hooks';
import { localProviderProbeObservation } from '../src/local-provider-readiness-observation.js';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApplicationLocalS3Artifacts } from '../src/local-s3-artifacts.js';
import { assertLocalS3BucketReady } from '../src/local-s3-readiness.js';

type FetchHandler = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
let selectedFetch: FetchHandler;
const delegatedFetch: FetchHandler = (input, init) => selectedFetch(input, init);
const selectFetch = (fetch: FetchHandler) => { selectedFetch = fetch; vi.stubGlobal('fetch', delegatedFetch); };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-readiness-')));
  const artifactDirectory = join(root, 'selected');
  const capability = await createApplicationLocalS3Artifacts(artifactDirectory, async () => {});
  return { root, capability, input: { artifactDirectory, bucket: 'neutral-objects',
    endpoint: 'http://127.0.0.1:28333', region: 'us-west-2' } };
}

it('signs one HEAD against the selected loopback bucket with private retained credentials and explicit region', async () => {
  const f = await fixture();
  const fetch = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    expect(String(url)).toBe('http://127.0.0.1:28333/neutral-objects');
    expect(init?.method).toBe('HEAD');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    const authorization = headers.get('authorization') ?? '';
    const credentials = f.capability.credentials();
    expect(/^AWS4-HMAC-SHA256 /u.test(authorization)).toBe(true);
    expect(authorization.includes(`Credential=${credentials.accessKeyId}/`)).toBe(true);
    expect(authorization).toContain('/us-west-2/s3/aws4_request');
    expect(JSON.stringify([...headers]).includes(credentials.secretAccessKey)).toBe(false);
    return new Response(null, { status: 200 });
  });
  selectFetch(fetch);
  try {
    await assertLocalS3BucketReady(f.input, async () => {});
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each([403, 404, 301])('refuses HTTP %i without exposing credential/request causes', async status => {
  const f = await fixture();
  const fetch = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
    expect(init?.redirect).toBe('error');
    return new Response(null, { status, headers: status === 301
      ? { location: 'http://foreign.example.test/neutral-objects' } : {} });
  });
  selectFetch(fetch);
  try {
    const error = await assertLocalS3BucketReady(f.input, async () => {}).then(
      () => undefined, cause => cause,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
    expect(error).not.toHaveProperty('cause');
    expect(error).not.toHaveProperty('request');
    expect(JSON.stringify(error)).not.toContain(f.capability.credentials().accessKeyId);
    expect(JSON.stringify(error)).not.toContain(f.capability.credentials().secretAccessKey);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('sanitizes malformed endpoint parsing before artifact access or transport', async () => {
  const endpoint = 'http://username:private-endpoint-marker@';
  const fetch = vi.fn();
  selectFetch(fetch);
  const error = await assertLocalS3BucketReady({ bucket: 'neutral-objects', region: 'us-east-1',
    endpoint, artifactDirectory: '/private/unused-neutral-s3' }, async () => {}).then(
    () => undefined, cause => cause,
  );
  expect(error?.message).toBe('LOCAL_OBJECT_STORAGE_READINESS_CONFIGURATION_INVALID');
  expect(error).not.toHaveProperty('input');
  expect(JSON.stringify(error)).not.toContain('private-endpoint-marker');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([undefined, null, false, 0, ''])('preserves falsy authority rejection after an otherwise successful HEAD: %j', async sentinel => {
  const f = await fixture();
  let lost = false;
  const fetch = vi.fn(async () => { lost = true; return new Response(null, { status: 200 }); });
  selectFetch(fetch);
  try {
    const result = await assertLocalS3BucketReady(f.input, async () => {
      if (lost) throw sentinel;
    }).then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
    expect(result.resolved).toBe(false);
    expect(result.cause).toBe(sentinel);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each([undefined, null, false, 0, ''])('does not start HEAD after a falsy pre-read authority rejection: %j', async sentinel => {
  const fetch = vi.fn();
  selectFetch(fetch);
  const result = await assertLocalS3BucketReady({ bucket: 'neutral-objects', region: 'us-east-1',
    endpoint: 'http://127.0.0.1:28333', artifactDirectory: '/private/unused-neutral-s3' }, async () => {
    throw sentinel;
  }).then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false);
  expect(result.cause).toBe(sentinel);
  expect(fetch).not.toHaveBeenCalled();
});


it.each([403, 404, 503])('records bounded negative HEAD facts for HTTP %i without credential/request details', async status => {
  const f = await fixture(); selectFetch(async () => new Response(null, { status }));
  try {
    const failure = await assertLocalS3BucketReady(f.input, async () => {}).catch(error => error);
    const probe = localProviderProbeObservation(failure);
    expect(probe).toMatchObject({ check: 'bucket-head', outcome: status === 403 ? 'access-denied' : status === 404 ? 'not-found' : 'not-ready',
      httpStatus: status, deadlineMs: 2000, elapsedMs: expect.any(Number) });
    expect(JSON.stringify(probe)).not.toContain(f.capability.credentials().accessKeyId);
    expect(JSON.stringify(probe)).not.toContain(f.input.endpoint); expect(JSON.stringify(probe)).not.toContain(f.input.bucket);
    expect(failure).not.toHaveProperty('cause');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('marks a late successful HEAD as unobserved rather than healthy', async () => {
  const f = await fixture(); let now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now);
  selectFetch(async () => { now = 2001; return new Response(null, { status: 200 }); });
  try {
    const failure = await assertLocalS3BucketReady(f.input, async () => {}).catch(error => error);
    expect(failure).toMatchObject({ message: 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY' });
    expect(localProviderProbeObservation(failure)).toMatchObject({ outcome: 'late-success', httpStatus: 200, elapsedMs: 2001, deadlineMs: 2000 });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('classifies the actual Effect HEAD timeout without exposing the request or raw transport error', async () => {
  const f = await fixture();
  selectFetch((_request, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('private neutral transport context')), { once: true });
  }));
  try {
    const failure = await assertLocalS3BucketReady(f.input, async () => {}).catch(error => error);
    expect(failure).toMatchObject({ message: 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY' });
    expect(localProviderProbeObservation(failure)).toMatchObject({ outcome: 'timed-out', deadlineMs: 2000 });
    expect(JSON.stringify(failure)).not.toContain('private neutral transport context');
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 5000);
