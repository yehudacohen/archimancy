/** The process signals that ask a running command to stop. */
export type StopSignal = 'SIGINT' | 'SIGTERM';

/**
 * How long after the first stop signal a repeat counts as the same request. A package runner such as
 * `bun run` forwards the terminal's interrupt to a child that the terminal already interrupted, so one
 * Ctrl-C arrives twice within milliseconds.
 */
export const REPEATED_STOP_SIGNAL_WINDOW_MS = 1_000;

export interface GracefulStopSignalOptions {
  /** Requests the graceful stop. Called once, with the first signal. */
  readonly stop: (signal: StopSignal) => void;
  /** Leaves without the graceful stop, for a separate signal sent while the graceful stop runs. */
  readonly forceExit: (signal: StopSignal) => void;
  readonly target?: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
  readonly now?: () => number;
}

/**
 * Routes SIGINT and SIGTERM to one graceful stop and keeps handling them until `release()`, which the caller
 * runs after shutdown. While installed, no stop signal reaches Node's default handler, which would exit at
 * once and leave the command's child processes running. A repeat within {@link REPEATED_STOP_SIGNAL_WINDOW_MS}
 * is the same request; a later one asks to leave now.
 */
export function installGracefulStopSignals(options: GracefulStopSignalOptions): { release(): void } {
  const target = options.target ?? process;
  const now = options.now ?? Date.now;
  let firstSignalAt: number | undefined;
  const handle = (signal: StopSignal): void => {
    if (firstSignalAt === undefined) {
      firstSignalAt = now();
      options.stop(signal);
      return;
    }
    if (now() - firstSignalAt > REPEATED_STOP_SIGNAL_WINDOW_MS) options.forceExit(signal);
  };
  const interrupt = (): void => handle('SIGINT');
  const terminate = (): void => handle('SIGTERM');
  target.on('SIGINT', interrupt);
  target.on('SIGTERM', terminate);
  return {
    release() {
      target.off('SIGINT', interrupt);
      target.off('SIGTERM', terminate);
    },
  };
}
