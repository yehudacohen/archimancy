import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { applicationLocalHostDockerContextKey, applicationLocalHostFixedCapacityEventLogsKey } from '@archimancy/deployment-compiler';
import type { LocalNativeSelectionIdentity } from './local-native-operation-authority.js';

const execute = promisify(execFile);
const contextName = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;

/** @internal Injectable Docker CLI probe; production callers omit it. */
export type LocalNativeCurrentDockerContext = (
  environment: Readonly<Record<string, string | undefined>>,
) => Promise<string | undefined>;

/** The Docker CLI's current context (`docker context show`), or undefined when the CLI cannot say. */
export const localNativeDockerCliCurrentContext: LocalNativeCurrentDockerContext = async (environment) => {
  const env = Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined));
  try {
    return (await execute('docker', ['context', 'show'], { env, timeout: 10_000, maxBuffer: 64 * 1024 })).stdout.trim();
  } catch {
    return undefined;
  }
};

/**
 * The Docker context for local containers whose program names none. An environment keeps the context it was
 * created with (its recorded members carry it), so a later change of the CLI's current context never moves
 * retained volumes; daemon identity is still checked separately. A new environment uses `DOCKER_CONTEXT`,
 * then the Docker CLI's current context (which also honours `DOCKER_HOST`), then `default`.
 */
export async function resolveLocalNativeDockerContext(input: {
  readonly recorded?: string | undefined;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly current?: LocalNativeCurrentDockerContext;
}): Promise<string> {
  const candidates = [input.recorded, input.environment.DOCKER_CONTEXT];
  for (const candidate of candidates) {
    if (candidate !== undefined && contextName.test(candidate)) return candidate;
  }
  const current = await (input.current ?? localNativeDockerCliCurrentContext)(input.environment);
  return current !== undefined && contextName.test(current) ? current : 'default';
}

/**
 * The configuration the Local host supplies to plan selection (see completeApplicationLocalHostConfiguration): the
 * Docker context above, and the event logs a retained environment created with a fixed-capacity volume.
 */
export async function localNativeHostConfiguration(input: {
  readonly recorded?: LocalNativeSelectionIdentity | undefined;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly current?: LocalNativeCurrentDockerContext;
}): Promise<Readonly<Record<string, string>>> {
  const fixedCapacity = (input.recorded?.managedEventLogs ?? [])
    .filter(member => member.physical.fixedCapacityBacking !== undefined).map(member => member.implementationId).sort();
  return Object.freeze({
    [applicationLocalHostDockerContextKey]: await resolveLocalNativeDockerContext({
      recorded: input.recorded?.members[0]?.physical.dockerContext, environment: input.environment,
      ...(input.current ? { current: input.current } : {}) }),
    ...(fixedCapacity.length ? { [applicationLocalHostFixedCapacityEventLogsKey]: JSON.stringify(fixedCapacity) } : {}),
  });
}
