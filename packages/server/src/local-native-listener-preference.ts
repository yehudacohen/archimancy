import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { applicationLocalFailedStartDiscardCommand } from '@archimancy/deployment-alchemy/local-postgres';
import { observeLocalNativeHostPortHolders, runLocalNativeHostPortProbe } from './local-native-host-port-observation.js';

const execute = promisify(execFile);

/** @internal Injectable host probes; production callers omit this argument. */
export interface LocalNativeListenerPreferenceIo {
  /** Process IDs whose TCP sockets occupy the port on the host (empty when it is free). */
  readonly holders: (port: number) => Promise<readonly number[]>;
  /** The process's current working directory, or undefined when it can't be read (it exited, or isn't ours to read). */
  readonly workingDirectory: (pid: number) => Promise<string | undefined>;
  /** Host-wide directory of preferred-port claims shared by every Local application of this user, or undefined for none. */
  readonly claimDirectory: () => Promise<string | undefined>;
  /** Whether a claiming process is still running. */
  readonly alive: (pid: number) => boolean;
  readonly pid: number;
}

export interface LocalNativeListenerPreferenceObserver {
  /** The subset of `ports` held by another process or claimed by another running Local application. */
  observe(ports: readonly number[]): Promise<readonly number[]>;
  /** Remove this application's claims. */
  release(): Promise<void>;
}

/**
 * Decides, once per issuer, which preferred listener ports (an HTTP host's 8080 or 3000) this application
 * may keep. A port another process holds, or another running Local application has claimed, is returned,
 * so its artifact takes its deterministic per-application placement. A port this application's own earlier
 * instance holds (a process working under its private artifact root, or a live claim for the same root)
 * is refused, naming the supported recovery. A kept port is claimed in a host-wide directory until
 * `release`, so two applications starting at once don't both keep it. The first decision for each port
 * stands for the issuer's lifetime, so a running application's updates keep the placement its start chose.
 */
export function createLocalNativeListenerPreferenceObserver(
  options: { readonly privateArtifactRoot: string },
  io: LocalNativeListenerPreferenceIo = defaultIo,
): LocalNativeListenerPreferenceObserver {
  const root = options.privateArtifactRoot;
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root || root === sep) {
    throw new Error('LOCAL_NATIVE_LISTENER_PREFERENCE_ROOT_INVALID');
  }
  const held = new Map<number, boolean>();
  const claimed = new Map<number, string>();
  let roots: Promise<readonly string[]> | undefined;
  const ownRoots = () => roots ??= realpath(root).then(real => [...new Set([root, real])], () => [root]);
  const under = (directory: string, candidates: readonly string[]) =>
    candidates.some(candidate => directory === candidate || directory.startsWith(candidate + sep));
  const ownInstance = (port: number) => new Error(`LOCAL_NATIVE_OPERATION_HOST_PORT_HELD_BY_OWN_INSTANCE: port=${port};`
    + ` an earlier instance of this application still holds it; recover with ${applicationLocalFailedStartDiscardCommand}`);
  const record = (pid: number) => `${JSON.stringify({ apiVersion: 'archimancy.localListenerClaim/v1alpha1', pid, root })}\n`;
  /** Claim the port for this application; false when another running application holds the claim. */
  const claim = async (port: number): Promise<boolean> => {
    const directory = await io.claimDirectory();
    if (!directory) return true;
    const path = join(directory, `${port}.json`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeFile(path, record(io.pid), { flag: 'wx', mode: 0o600 });
        claimed.set(port, path);
        return true;
      } catch (cause) {
        if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'EEXIST') return true;
      }
      let owner: { pid?: unknown; root?: unknown } | undefined;
      try { owner = JSON.parse(await readFile(path, 'utf8')); } catch { owner = undefined; }
      const pid = owner?.pid;
      if (typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 && io.alive(pid)) {
        if (owner?.root === root) {
          if (pid === io.pid) { claimed.set(port, path); return true; }
          throw ownInstance(port);
        }
        return false;
      }
      // The claiming application exited without releasing: its claim is stale.
      await unlink(path).catch(() => {});
    }
    return false;
  };
  return Object.freeze({
    async observe(ports: readonly number[]) {
      for (const port of ports) {
        if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('LOCAL_NATIVE_LISTENER_PREFERENCE_PORT_INVALID');
        if (held.has(port)) continue;
        const holders = await io.holders(port);
        for (const pid of holders) {
          const directory = await io.workingDirectory(pid);
          if (directory !== undefined && under(directory, await ownRoots())) throw ownInstance(port);
        }
        held.set(port, holders.length > 0 || !await claim(port));
      }
      return Object.freeze(ports.filter(port => held.get(port) === true));
    },
    async release() {
      const paths = [...claimed.values()];
      claimed.clear();
      await Promise.all(paths.map(async path => {
        const current = await readFile(path, 'utf8').catch(() => undefined);
        if (current === record(io.pid)) await unlink(path).catch(() => {});
      }));
    },
  });
}

const defaultIo: LocalNativeListenerPreferenceIo = Object.freeze({
  holders: (port: number) => observeLocalNativeHostPortHolders(port, args =>
    runLocalNativeHostPortProbe(args, selectedArgs => execute('lsof', [...selectedArgs], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    })), 'host'),
  async workingDirectory(pid: number) {
    if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
    try {
      const { stdout } = await execute('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 10_000, maxBuffer: 64 * 1024 });
      const line = stdout.split('\n').find(value => value.startsWith('n/'));
      return line ? line.slice(1) : undefined;
    } catch {
      return undefined;
    }
  },
  async claimDirectory() {
    // /tmp, not the per-process TMPDIR: every Local application of this user on the host must see one directory.
    const directory = join('/tmp', `archimancy-${process.getuid?.() ?? 'user'}`, 'local-listener-claims');
    try { await mkdir(directory, { recursive: true, mode: 0o700 }); return directory; } catch { return undefined; }
  },
  alive(pid: number) {
    try { process.kill(pid, 0); return true; } catch (cause) {
      return !!cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'EPERM';
    }
  },
  pid: process.pid,
});
