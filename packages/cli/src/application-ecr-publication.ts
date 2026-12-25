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

export interface EcrLiveTagStampResult {
  readonly tag: string;
  readonly digest: `sha256:${string}`;
  readonly status: 'unchanged' | 'updated' | 'immutable-conflict';
  readonly mutabilityUpgraded?: boolean;
  readonly message?: string;
}

const ECR_LIVE_TAG_EXCLUSION_FILTER = 'filterType=WILDCARD,filter=live-*';

function parseEcrRepositoryName(repositoryUri: string): string {
  const slash = repositoryUri.indexOf('/');
  if (slash < 1) {
    throw new Error(`AWS ECR repository URI ${repositoryUri} has no registry authority.`);
  }
  return repositoryUri.slice(slash + 1);
}

/** Return true only for loopback endpoints used by local registry mocks. */
export function isLoopbackEndpoint(endpoint?: string): boolean {
  if (!endpoint) return false;
  try {
    const hostname = new URL(endpoint).hostname.toLowerCase();
    return (
      hostname === 'localhost'
      || hostname === '127.0.0.1'
      || hostname === '::1'
      || hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

/**
 * Build the AWS CLI process environment for ECR calls. Injects placeholder
 * `'test'` credentials only for unprofiled loopback mock endpoints so custom
 * VPC/HTTPS endpoints and explicit `--profile` auth are never overridden.
 */
export function buildEcrAwsCliEnv(input: {
  readonly profile?: string;
  readonly endpoint?: string;
}): NodeJS.ProcessEnv {
  if (input.endpoint && !input.profile && isLoopbackEndpoint(input.endpoint)) {
    // @environment user AWS_ACCESS_KEY_ID
    // @environment user AWS_SECRET_ACCESS_KEY
    return {
      ...process.env,
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID ?? 'test',
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    };
  }
  return process.env;
}

/**
 * Idempotently configure `IMMUTABLE_WITH_EXCLUSION` (`WILDCARD live-*`) so
 * content-addressed tags stay strictly immutable while moving `live-*`
 * lifecycle-protection pointers can update in place on subsequent deploys.
 */
async function defaultUpgradeEcrLiveTagMutability(input: {
  readonly repositoryUri: string;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const repositoryName = parseEcrRepositoryName(input.repositoryUri);
  const args = [
    'ecr', 'put-image-tag-mutability',
    '--repository-name', repositoryName,
    '--image-tag-mutability', 'IMMUTABLE_WITH_EXCLUSION',
    '--image-tag-mutability-exclusion-filters', ECR_LIVE_TAG_EXCLUSION_FILTER,
    '--region', input.region,
    ...(input.profile ? ['--profile', input.profile] : []),
    ...(input.endpoint ? ['--endpoint-url', input.endpoint] : []),
  ];
  const env = buildEcrAwsCliEnv(input);
  await run('aws', args, { env, encoding: 'utf8', ...(input.signal ? { signal: input.signal } : {}) });
}

/**
 * Default lightweight ECR active-tag stamper using `batch-get-image` +
 * `put-image` (zero layer re-upload). Never deletes an existing image tag on
 * strict `IMMUTABLE` repositories; callers receive `status: 'immutable-conflict'`
 * so running images remain protected and operators can enable
 * `IMMUTABLE_WITH_EXCLUSION` for `live-*`.
 */
async function defaultBatchGetAndPutEcrImageTag(input: {
  readonly repositoryUri: string;
  readonly tag: string;
  readonly digest: `sha256:${string}`;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly signal?: AbortSignal;
}): Promise<{ readonly status: 'updated' | 'immutable-conflict'; readonly message?: string }> {
  const repositoryName = parseEcrRepositoryName(input.repositoryUri);
  const commonArgs = [
    '--region', input.region,
    ...(input.profile ? ['--profile', input.profile] : []),
    ...(input.endpoint ? ['--endpoint-url', input.endpoint] : []),
  ];
  const env = buildEcrAwsCliEnv(input);
  const execOpts = { env, encoding: 'utf8' as const, ...(input.signal ? { signal: input.signal } : {}) };
  const batchOut = await run(
    'aws',
    ['ecr', 'batch-get-image', '--repository-name', repositoryName, '--image-ids', `imageDigest=${input.digest}`, '--output', 'json', ...commonArgs],
    execOpts,
  );
  // typecast: AWS CLI `ecr batch-get-image --output json` response shape is checked immediately below.
  const parsed = JSON.parse(batchOut.stdout) as {
    readonly images?: ReadonlyArray<{ readonly imageManifest?: string; readonly imageManifestMediaType?: string }>;
  };
  const image = parsed.images?.[0];
  if (!image?.imageManifest) {
    throw new Error(`ECR batch-get-image returned no manifest for ${repositoryName}@${input.digest}.`);
  }
  try {
    await run(
      'aws',
      [
        'ecr', 'put-image',
        '--repository-name', repositoryName,
        '--image-tag', input.tag,
        '--image-manifest', image.imageManifest,
        ...(image.imageManifestMediaType ? ['--image-manifest-media-type', image.imageManifestMediaType] : []),
        ...commonArgs,
      ],
      execOpts,
    );
    return { status: 'updated' };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message.includes('ImageTagAlreadyExistsException')) {
      return {
        status: 'immutable-conflict',
        message: `Repository ${repositoryName} rejected updating ${input.tag} because tag mutability is IMMUTABLE; enable IMMUTABLE_WITH_EXCLUSION (${ECR_LIVE_TAG_EXCLUSION_FILTER}).`,
      };
    }
    throw cause;
  }
}

/**
 * Idempotently ensure a lightweight `live-<env>-<workload>` ECR tag points to
 * the selected immutable digest without re-uploading any image layers.
 *
 * On `ImageTagAlreadyExistsException` (or pre-emptively when
 * `ensureLiveTagMutability` is true), attempts once to upgrade repository tag
 * mutability to `IMMUTABLE_WITH_EXCLUSION` (`filterType=WILDCARD,filter=live-*`)
 * and retries `put-image` once. If IAM lacks `ecr:PutImageTagMutability`,
 * returns `status: 'immutable-conflict'` gracefully without crashing or
 * deleting any image.
 */
export async function stampApplicationEcrLiveTag(input: {
  readonly repositoryUri: string;
  readonly tag: string;
  readonly digest: `sha256:${string}`;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly ensureLiveTagMutability?: boolean;
  readonly signal?: AbortSignal;
  readonly probe?: typeof probeApplicationEcrTagDigest;
  readonly batchGetAndPutImage?: typeof defaultBatchGetAndPutEcrImageTag;
  readonly upgradeLiveTagMutability?: typeof defaultUpgradeEcrLiveTagMutability;
}): Promise<EcrLiveTagStampResult> {
  if (!input.tag.startsWith('live-')) {
    throw new Error(`Active deployment ECR tag must start with "live-" (got "${input.tag}").`);
  }
  const common = {
    repositoryUri: input.repositoryUri,
    region: input.region,
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const probe = input.probe ?? probeApplicationEcrTagDigest;
  const currentDigest = await probe({ ...common, tag: input.tag });
  if (currentDigest === input.digest) {
    return { tag: input.tag, digest: input.digest, status: 'unchanged' };
  }
  const putImage = input.batchGetAndPutImage ?? defaultBatchGetAndPutEcrImageTag;
  const upgradeMutability = input.upgradeLiveTagMutability ?? defaultUpgradeEcrLiveTagMutability;
  let mutabilityUpgraded = false;
  if (input.ensureLiveTagMutability) {
    try {
      await upgradeMutability(common);
      mutabilityUpgraded = true;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      return {
        tag: input.tag,
        digest: input.digest,
        status: 'immutable-conflict',
        message: `Unable to enable IMMUTABLE_WITH_EXCLUSION (${ECR_LIVE_TAG_EXCLUSION_FILTER}) on ${parseEcrRepositoryName(input.repositoryUri)}: ${reason}`,
      };
    }
  }
  let result = await putImage({ ...common, tag: input.tag, digest: input.digest });
  if (result.status === 'immutable-conflict' && !mutabilityUpgraded) {
    try {
      await upgradeMutability(common);
      mutabilityUpgraded = true;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      return {
        tag: input.tag,
        digest: input.digest,
        status: 'immutable-conflict',
        message: `Repository ${parseEcrRepositoryName(input.repositoryUri)} rejected updating ${input.tag} and upgrading mutability to IMMUTABLE_WITH_EXCLUSION (${ECR_LIVE_TAG_EXCLUSION_FILTER}) failed: ${reason}`,
      };
    }
    result = await putImage({ ...common, tag: input.tag, digest: input.digest });
  }
  return {
    tag: input.tag,
    digest: input.digest,
    status: result.status,
    ...(mutabilityUpgraded ? { mutabilityUpgraded: true } : {}),
    ...(result.message ? { message: result.message } : {}),
  };
}

/**
 * Reuse an existing immutable ECR manifest when a content-addressed tag is
 * already present (unless `forceRebuild` is true); otherwise build and push.
 * When `liveTag` is provided, stamps/refreshes that active-deployment tag on
 * BOTH newly pushed and content-addressed skip-if-present adopted digests.
 */
export async function publishContentAddressedEcrImage(input: {
  readonly repositoryUri: string;
  readonly tag: string;
  readonly liveTag?: string;
  readonly ensureLiveTagMutability?: boolean;
  readonly region: string;
  readonly profile?: string;
  readonly endpoint?: string;
  readonly forceRebuild?: boolean;
  readonly signal?: AbortSignal;
  readonly probe?: typeof probeApplicationEcrTagDigest;
  readonly stampLiveTag?: typeof stampApplicationEcrLiveTag;
  readonly buildAndPush: () => Promise<`sha256:${string}`>;
}): Promise<{
  readonly imageUri: string;
  readonly adopted: boolean;
  readonly liveTag?: EcrLiveTagStampResult;
}> {
  let digest: `sha256:${string}` | undefined;
  let adopted = false;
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
      digest = existingDigest;
      adopted = true;
    }
  }
  if (!digest) {
    digest = await input.buildAndPush();
  }
  let liveTagResult: EcrLiveTagStampResult | undefined;
  if (input.liveTag) {
    const stamp = input.stampLiveTag ?? stampApplicationEcrLiveTag;
    liveTagResult = await stamp({
      repositoryUri: input.repositoryUri,
      tag: input.liveTag,
      digest,
      region: input.region,
      ...(input.ensureLiveTagMutability ? { ensureLiveTagMutability: true } : {}),
      ...(input.profile ? { profile: input.profile } : {}),
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.probe ? { probe: input.probe } : {}),
    });
  }
  return {
    imageUri: `${input.repositoryUri}@${digest}`,
    adopted,
    ...(liveTagResult ? { liveTag: liveTagResult } : {}),
  };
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
  const env = buildEcrAwsCliEnv(options);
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
