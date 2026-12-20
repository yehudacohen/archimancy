import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { exactApplicationLocalPostgresLoopbackBinding, exactApplicationLocalPostgresMounts } from './local-postgres-docker-authority.js';
import type { ApplicationLocalPostgresResourceInput } from './local-postgres-resources.js';

const execute = promisify(execFile);

/**
 * @internal Alchemy may restart an existing Docker container while its default
 * bridge attachment is absent. Admit only the exact just-returned container,
 * retained volume, and loopback port before repairing that one attachment.
 * This is subordinate to the caller's deployment lease, not an adoption path.
 */
export async function ensureApplicationLocalPostgresNetwork(input: ApplicationLocalPostgresResourceInput & {
  readonly containerId: string;
}, command: (args: readonly string[]) => Promise<string> = async args =>
  (await execute('docker', ['--context', input.context, ...args], {
    timeout: 30_000, maxBuffer: 1024 * 1024,
  })).stdout.trim(), assertCurrent?: () => Promise<void>): Promise<'attached' | 'repaired'> {
  const fail = (): never => { throw new Error('Native PostgreSQL Docker network identity or published port is not ready.'); };
  let observed: unknown;
  try { observed = JSON.parse(await command(['inspect', '--format', '{{json .}}', input.containerId])); }
  catch { return fail(); }
  const record = object(observed);
  if (!record) return fail();
  const state = object(record.State);
  const host = object(record.HostConfig);
  const network = object(record.NetworkSettings);
  const mounts = Array.isArray(record.Mounts) ? record.Mounts : [];
  if (record.Id !== input.containerId || record.Name !== `/${input.containerName}`
    || object(record.Config)?.Image !== input.image
    || state?.Running !== true || host?.NetworkMode !== 'bridge'
    || !exactApplicationLocalPostgresLoopbackBinding(object(host?.PortBindings), input.port)
    || (object(network?.Ports) && !exactApplicationLocalPostgresLoopbackBinding(object(network?.Ports), input.port))
    || !exactApplicationLocalPostgresMounts(mounts, input)) return fail();
  const networks = object(network?.Networks);
  if (!networks) return fail();
  const detached = Object.keys(networks).length === 0;
  if (detached) {
    // Docker's default bridge is the only network selected by these props.
    // Never attach to a caller-named or inferred network, or repair a different
    // container after an identity race.
    try {
      if (!assertCurrent) throw new Error('Native network mutation requires a current lease fence.');
      await assertCurrent();
      await command(['network', 'connect', 'bridge', input.containerId]);
      await assertCurrent();
    }
    catch { return fail(); }
  } else if (Object.keys(networks).length !== 1 || !Object.hasOwn(networks, 'bridge')) return fail();
  try {
    if ((await command(['inspect', '--format', '{{.Id}}', input.containerId])) !== input.containerId
      || (await command(['port', input.containerId, '5432/tcp'])) !== `127.0.0.1:${input.port}`) return fail();
  } catch { return fail(); }
  return detached ? 'repaired' : 'attached';
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined; // typecast: checked Docker inspect object envelope; fields are separately admitted.
}
