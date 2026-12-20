import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
// AWS ECR authorization tokens remain valid for 12 hours; caching in-process
// for 10 minutes avoids invoking the AWS CLI once per workload artifact.
const ECR_PASSWORD_CACHE_TTL_MS = 10 * 60_000;
const ecrPasswordCache = new Map<string, { readonly expiresAt: number; readonly promise: Promise<string> }>();

export function clearApplicationEcrPasswordCache(): void {
  ecrPasswordCache.clear();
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
