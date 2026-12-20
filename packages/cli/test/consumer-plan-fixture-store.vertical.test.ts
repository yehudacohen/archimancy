import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAwsObjectFiles } from '@archimancy/deployment-alchemy';
import { afterEach, describe, expect, it } from 'vitest';
import { digestApplicationConsumerPlanFixture, publishApplicationConsumerPlanFixture, resolveApplicationConsumerPlanFixture } from '../src/consumer-plan-fixture-store.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** An in-memory bucket standing in for S3; the real client is the deployment's own S3 provider. */
function memoryBucket() {
  const objects = new Map<string, Uint8Array>();
  const calls: { readonly bucket: string; readonly key: string; readonly kind: 'get' | 'put' }[] = [];
  const files = (bucket: string): ApplicationAwsObjectFiles => ({
    async get(key) { calls.push({ bucket, key, kind: 'get' }); return objects.get(`${bucket}/${key}`); },
    async put(key, body) { calls.push({ bucket, key, kind: 'put' }); objects.set(`${bucket}/${key}`, body); },
  });
  return { objects, calls, files };
}

async function fixture(): Promise<{ readonly root: string; readonly directory: string }> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-fixture-store-'));
  roots.push(root);
  const directory = join(root, 'fixture');
  await mkdir(join(directory, 'compile'), { recursive: true });
  await writeFile(join(directory, 'fixture.json'), JSON.stringify({ apiVersion: 'archimancy.consumerPlanFixture/v1alpha1', product: 'guestbook',
    environment: 'staging', profile: 'aws-platform', compileRoot: '/recorded/compile', bundle: 'typekro-composition.json', projectRoot: '/recorded',
    instance: { name: 'guestbook', namespace: 'guestbook-staging', spec: {} }, spec: { product: 'guestbook', environment: 'staging' }, peers: [], machineHistory: [] }));
  await writeFile(join(directory, 'compile', 'typekro-composition.json'), '{"spec":{}}');
  await writeFile(join(directory, 'platform-outputs.json'), '{}');
  return { root, directory };
}

describe('consumer plan fixture store', () => {
  it('stores a fixture under its content digest and fetches the same bytes into a cache, once', async () => {
    const { root, directory } = await fixture();
    const bucket = memoryBucket();
    const options = { accountId: '123456789012', region: 'us-east-1', files: bucket.files };
    const digest = await digestApplicationConsumerPlanFixture(directory);
    const stored = await publishApplicationConsumerPlanFixture(directory, 's3://neutral-artifacts/consumer-plan-fixtures/', options);
    expect(stored).toBe(`s3://neutral-artifacts/consumer-plan-fixtures/guestbook/staging/${digest}.tar.gz`);
    const cacheRoot = join(root, 'cache');
    const fetched = await resolveApplicationConsumerPlanFixture(stored, { ...options, cacheRoot });
    expect(fetched).toBe(join(cacheRoot, digest));
    expect(await digestApplicationConsumerPlanFixture(fetched)).toBe(digest);
    expect(await readFile(join(fetched, 'compile', 'typekro-composition.json'), 'utf8')).toBe('{"spec":{}}');
    // A verified cache entry is reused without another read; a local directory passes through untouched.
    await resolveApplicationConsumerPlanFixture(stored, { ...options, cacheRoot });
    expect(bucket.calls.filter(call => call.kind === 'get')).toHaveLength(1);
    expect(await resolveApplicationConsumerPlanFixture(directory, { ...options, cacheRoot })).toBe(directory);
  });

  it('refuses an object whose contents do not match the digest its key names, and a malformed location', async () => {
    const { root, directory } = await fixture();
    const bucket = memoryBucket();
    const options = { accountId: '123456789012', region: 'us-east-1', files: bucket.files };
    const stored = await publishApplicationConsumerPlanFixture(directory, 's3://neutral-artifacts/fixtures', options);
    const [key, body] = [...bucket.objects][0] ?? [];
    if (!key || !body) throw new Error('fixture was not stored');
    const forged = stored.replace(/[a-f0-9]{64}(?=\.tar\.gz$)/u, 'f'.repeat(64));
    bucket.objects.set(key.replace(/[a-f0-9]{64}(?=\.tar\.gz$)/u, 'f'.repeat(64)), body);
    await expect(resolveApplicationConsumerPlanFixture(forged, { ...options, cacheRoot: join(root, 'cache') })).rejects.toThrow(/CONSUMER_PLAN_FIXTURE_DIGEST_MISMATCH/u);
    await expect(resolveApplicationConsumerPlanFixture('s3://neutral-artifacts/fixtures/guestbook/staging/latest.tar.gz', { ...options, cacheRoot: join(root, 'cache') }))
      .rejects.toThrow(/CONSUMER_PLAN_FIXTURE_LOCATION_INVALID/u);
    await expect(resolveApplicationConsumerPlanFixture(`s3://neutral-artifacts/absent/${'a'.repeat(64)}.tar.gz`, { ...options, cacheRoot: join(root, 'cache') }))
      .rejects.toThrow(/CONSUMER_PLAN_FIXTURE_NOT_FOUND/u);
  });
});
