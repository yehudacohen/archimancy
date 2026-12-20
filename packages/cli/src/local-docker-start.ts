import { runLocalCommand } from './local-command.js';

type Command = (command: string, args: readonly string[], cwd: string) => Promise<string>;

/** Retry only a Docker networking failure that happened before container execution. */
export async function startLocalDockerContainer(
  runArgs: readonly string[],
  cwd: string,
  releasePorts: () => Promise<void>,
  options: { command?: Command; timeoutMs?: number; wait?: () => Promise<void> } = {},
): Promise<string> {
  const command = options.command ?? runLocalCommand;
  if (runArgs[0] !== 'run' || runArgs[1] !== '--detach') throw new Error('Invalid local container start request.');
  // Docker creates/pulls/configures while host reservations remain held. Starting
  // a created container lets a bind retry retain exactly the same configuration.
  const id = (await command('docker', ['create', ...runArgs.slice(2)], cwd)).trim();
  if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error('Docker did not return a valid local container identity.');
  await releasePorts();
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  for (;;) {
    try {
      await command('docker', ['start', id], cwd);
      return id;
    } catch (cause) {
      // Never retry after the entrypoint ran: repeating application effects is
      // outside a port broker's authority. Inspection errors also fail closed.
      let state: { Status?: string; Running?: boolean; StartedAt?: string; Error?: string };
      try {
        state = JSON.parse(await command('docker', ['inspect', '--format', '{{json .State}}', id], cwd));
      } catch { throw cause; }
      if (state.Status !== 'created' || state.Running !== false
        || state.StartedAt !== '0001-01-01T00:00:00Z'
        || typeof state.Error !== 'string'
        || !/failed to bind host port|port is already allocated/u.test(state.Error)
        || Date.now() >= deadline) throw cause;
      await (options.wait?.() ?? new Promise<void>(resolve => setTimeout(resolve, 250)));
    }
  }
}
