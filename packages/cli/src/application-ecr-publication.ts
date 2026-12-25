import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { probeRemoteOciTagDigest } from '@archimancy/deployment-provider-oci';

const run = promisify(execFile);
// AWS ECR authorization tokens remain valid for 12 hours; caching in-process
// for 10 minutes avoids invoking the AWS CLI once per workload artifact.
const ECR_PASSWORD_CACHE_TTL_MS = 10 * 60_000;
const ecrPasswordCache = new Map<string, { readonly expiresAt: number; readonly promise: Promise<string> }>();

export function clearApplicationEcrPasswordCache(): void {
  ecrPasswordCache.clear();
}

/**
 * Compute a deterministic SHA-256 content digest across every regular file in
 * a container build context directory, sorted by POSIX relative path.
 */
export async function computeContainerContextDigest(contextDirectory: string): Promise<`sha256:${string}`> {
  const entries: Array<{ readonly path: string; readonly fullPath: string }> = [];
  const walk = async (directory: string): Promise<void> => {
    const items = await readdir(directory, { withFileTypes: true });
    for (const item of items) {
      const fullPath = join(directory, item.name);
      if (item.isDirectory()) {
        await walk(fullPath);
      } else if (item.isFile()) {
        const rel = relative(contextDirectory, fullPath).split(sep).join(posix.sep);
        entries.push({ path: rel, fullPath });
      }
    }
  };
  await walk(contextDirectory);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  const hasher = createHash('sha256');
  for (const entry of entries) {
    hasher.update(`${entry.path}\0`);
    const bytes = await readFile(entry.fullPath);
    hasher.update(`${bytes.length}\0`);
    hasher.update(bytes);
    hasher.update('\n');
  }
  return `sha256:${hasher.digest('hex')}`;
}

/** Compute a deterministic SHA-256 digest over generated container inputs. */
export function computeInlineContainerDigest(files: Readonly<Record<string, string>>): `sha256:${string}` {
  const hasher = createHash('sha256');
  for (const name of Object.keys(files).sort((left, right) => left.localeCompare(right))) {
    const content = files[name] ?? '';
    hasher.update(`${name}\0${Buffer.byteLength(content, 'utf8')}\0${content}\n`);
  }
  return `sha256:${hasher.digest('hex')}`;
}

/** Probe an AWS ECR repository tag via OCI v2 HEAD before running Docker. */
export async function probeApplicationEcrTagDigest(input: {
  readonly repositoryUri: string;
  readonly tag: string;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly signal?: AbortSignal;
  readonly resolvePassword?: typeof applicationEcrPassword;
}): Promise<`sha256:${string}` | undefined> {
  const slash = input.repositoryUri.indexOf('/');
  if (slash < 1) {
    throw new Error(`AWS ECR repository URI ${input.repositoryUri} has no registry authority.`);
  }
  const registry = input.repositoryUri.slice(0, slash);
  const repository = input.repositoryUri.slice(slash + 1);
  const resolvePassword = input.resolvePassword ?? applicationEcrPassword;
  const controller = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  return probeRemoteOciTagDigest({
    registry: {
      type: 'oci',
      registry,
      credentialBinding: 'aws-ecr',
    },
    repository,
    tag: input.tag,
    resolveCredential: async (_binding, credSignal) => ({
      username: 'AWS',
      password: await resolvePassword({
        region: input.region,
        ...(input.profile ? { profile: input.profile } : {}),
        ...(input.endpoint ? { endpoint: input.endpoint } : {}),
        ...(credSignal ? { signal: credSignal } : {}),
      }),
    }),
    signal,
  });
}

/**
 * Reuse an existing immutable ECR manifest when a content-addressed tag is
 * already present (unless `forceRebuild` is true); otherwise build and push.
 */
export async function publishContentAddressedEcrImage(input: {
  readonly repositoryUri: string;
  readonly tag: string;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly forceRebuild?: boolean;
  readonly signal?: AbortSignal;
  readonly probe?: typeof probeApplicationEcrTagDigest;
  readonly buildAndPush: () => Promise<`sha256:${string}`>;
}): Promise<{ readonly imageUri: string; readonly adopted: boolean }> {
  if (!input.forceRebuild) {
    const probe = input.probe ?? probeApplicationEcrTagDigest;
    const existingDigest = await probe({
      repositoryUri: input.repositoryUri,
      tag: input.tag,
      region: input.region,
      ...(input.profile ? { profile: input.profile } : {}),
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (existingDigest) {
      return { imageUri: `${input.repositoryUri}@${existingDigest}`, adopted: true };
    }
  }
  const digest = await input.buildAndPush();
  return { imageUri: `${input.repositoryUri}@${digest}`, adopted: false };
}

/** Resolve a short-lived registry credential on the operation host. */
export async function applicationEcrPassword(options: {
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly signal?: AbortSignal;
}): Promise<string> {
  options.signal?.throwIfAborted();
  const cacheKey = `${options.region}\0${options.profile ?? ''}\0${options.endpoint ?? ''}`;
  const now = Date.now();
  const cached = ecrPasswordCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const args = [
    'ecr', 'get-login-password', '--region', options.region,
    ...(options.profile ? ['--profile', options.profile] : []),
    ...(options.endpoint ? ['--endpoint-url', options.endpoint] : []),
  ];
  // @environment user AWS_ACCESS_KEY_ID
  // @environment user AWS_SECRET_ACCESS_KEY
  const env = options.endpoint
    ? { ...process.env, AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID ?? 'test', AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY ?? 'test' }
    : process.env;
  const pending = run('aws', args, { env, encoding: 'utf8', ...(options.signal ? { signal: options.signal } : {}) })
    .then(({ stdout }) => {
      const password = stdout.trim();
      if (!password) throw new Error('AWS ECR returned an empty registry authorization password.');
      return password;
    }, (cause) => {
      ecrPasswordCache.delete(cacheKey);
      if (options.signal?.aborted) throw cause;
      throw new Error('ECR_AUTHORIZATION_FAILED: aws ecr get-login-password failed for the selected deployment authority.');
    });
  ecrPasswordCache.set(cacheKey, { expiresAt: now + ECR_PASSWORD_CACHE_TTL_MS, promise: pending });
  return pending;
}
