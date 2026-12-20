// typecast-file-boundary: an S3 location is parsed from an operator-supplied string and checked before use.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAwsObjectFiles } from '@archimancy/deployment-alchemy';
import { readApplicationConsumerPlanFixture } from './consumer-plan-fixture.js';

/**
 * Consumer plan fixtures in a shared object store, so every host that runs the plan check (a workstation, a cloud
 * job) replays the same bytes. An object's key ends in the fixture's content digest
 * (`<prefix>/<product>/<environment>/<digest>.tar.gz`), which a fetch verifies after unpacking.
 */
export interface ApplicationConsumerPlanFixtureStoreOptions {
  readonly accountId: string;
  readonly region: string;
  /** Overrides the S3 client (tests); defaults to the standard credential chain. */
  readonly files?: (bucket: string) => ApplicationAwsObjectFiles;
}

const location = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/(.+)$/u;

function parse(reference: string): { readonly bucket: string; readonly key: string } {
  const match = location.exec(reference);
  if (!match?.[1] || !match[2] || match[2].includes('..')) throw new Error(`CONSUMER_PLAN_FIXTURE_LOCATION_INVALID: ${reference} is not an s3://<bucket>/<key> location.`);
  return { bucket: match[1], key: match[2].replace(/\/+$/u, '') };
}

async function objectFiles(bucket: string, options: ApplicationConsumerPlanFixtureStoreOptions): Promise<ApplicationAwsObjectFiles> {
  if (options.files) return options.files(bucket);
  // static-import-exception: the AWS client loads only when a fixture is stored or fetched remotely.
  const { applicationAwsObjectFiles } = await import('@archimancy/deployment-alchemy');
  return applicationAwsObjectFiles({ accountId: options.accountId, region: options.region, bucket });
}

/** The fixture's content digest: every file's relative path and SHA-256, in path order. */
export async function digestApplicationConsumerPlanFixture(directory: string): Promise<string> {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).sort();
  const rows: [string, string][] = [];
  for (const path of files) rows.push([path.slice(directory.length + 1), createHash('sha256').update(await readFile(path)).digest('hex')]);
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function tar(args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', [...args], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', COPYFILE_DISABLE: '1' } });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8').slice(0, 2000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`CONSUMER_PLAN_FIXTURE_ARCHIVE_FAILED: tar exited ${code}: ${stderr.trim()}`)));
  });
}

/** Packs a recorded fixture and stores it under `<location>/<product>/<environment>/<digest>.tar.gz`; returns that location. */
export async function publishApplicationConsumerPlanFixture(directory: string, destination: string,
  options: ApplicationConsumerPlanFixtureStoreOptions): Promise<string> {
  const fixture = await readApplicationConsumerPlanFixture(directory);
  const { bucket, key: prefix } = parse(destination);
  const digest = await digestApplicationConsumerPlanFixture(directory);
  const key = `${prefix}/${fixture.product}/${fixture.environment}/${digest}.tar.gz`;
  const scratch = await mkdtemp(join(tmpdir(), 'archimancy-consumer-plan-pack-'));
  try {
    const archive = join(scratch, 'fixture.tar.gz');
    await tar(['-czf', archive, '-C', directory, '.']);
    await (await objectFiles(bucket, options)).put(key, new Uint8Array(await readFile(archive)), 'application/gzip');
  } finally { await rm(scratch, { recursive: true, force: true }); }
  return `s3://${bucket}/${key}`;
}

/**
 * A local fixture directory for `reference`: a directory is returned as is; an s3:// location is fetched once into
 * `cacheRoot/<digest>`, unpacked and verified against the digest its key names.
 */
export async function resolveApplicationConsumerPlanFixture(reference: string, options: ApplicationConsumerPlanFixtureStoreOptions & {
  readonly cacheRoot: string;
}): Promise<string> {
  if (!reference.startsWith('s3://')) return reference;
  const { bucket, key } = parse(reference);
  const digest = /\/([a-f0-9]{64})\.tar\.gz$/u.exec(key)?.[1];
  if (!digest) throw new Error(`CONSUMER_PLAN_FIXTURE_LOCATION_INVALID: ${reference} does not end in <sha256>.tar.gz.`);
  const cached = join(options.cacheRoot, digest);
  if (existsSync(join(cached, 'fixture.json')) && await digestApplicationConsumerPlanFixture(cached) === digest) return cached;
  await mkdir(options.cacheRoot, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(options.cacheRoot, `.fetch-${digest.slice(0, 12)}-`));
  try {
    const body = await (await objectFiles(bucket, options)).get(key);
    if (!body) throw new Error(`CONSUMER_PLAN_FIXTURE_NOT_FOUND: ${reference} is absent.`);
    const archive = join(scratch, 'fixture.tar.gz'), unpacked = join(scratch, 'fixture');
    await writeFile(archive, body);
    await mkdir(unpacked);
    await tar(['-xzf', archive, '-C', unpacked]);
    const actual = await digestApplicationConsumerPlanFixture(unpacked);
    if (actual !== digest) throw new Error(`CONSUMER_PLAN_FIXTURE_DIGEST_MISMATCH: ${reference} unpacked to digest ${actual}.`);
    await readApplicationConsumerPlanFixture(unpacked);
    await rm(cached, { recursive: true, force: true });
    await rename(unpacked, cached);
    return cached;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
