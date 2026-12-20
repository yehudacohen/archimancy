import { resolve } from 'node:path';
import { type FSWatcher, watch } from 'chokidar';
import { localDevelopmentPathIgnored } from './local-development-watch-path-policy.js';

export interface LocalDevelopmentWatcherOptions {
  readonly projectRoot: string;
  readonly applicationEntrypoint: string;
  readonly outDir: string;
  readonly signal: AbortSignal;
  rebuild(changes: readonly string[]): Promise<void>;
  onError(error: Error): void;
}

function localDevelopmentWatchPolicyError(code: string, detail: string): Error {
  return new Error(code + ': ' + detail);
}

export function localDevelopmentWatchInterval(): number {
  // Chokidar's global overrides win over explicit options. Refuse a disabled
  // poller or an unbounded/malformed interval before it can open watch handles.
  // @environment user CHOKIDAR_USEPOLLING: Must not disable polling: `archimancy dev` refuses `false`, `0` or an empty
  //   value with `LOCAL_DEVELOPMENT_WATCH_POLICY_UNSUPPORTED`.
  const pollingOverride = process.env.CHOKIDAR_USEPOLLING?.toLowerCase();
  // @environment user CHOKIDAR_INTERVAL: Source polling interval of `archimancy dev`, 25 to 1000 ms (default 250).
  const intervalOverride = process.env.CHOKIDAR_INTERVAL;
  const interval = intervalOverride ? Number(intervalOverride) : 250;
  if (pollingOverride === '' || pollingOverride === 'false' || pollingOverride === '0'
    || (intervalOverride && !/^\d+$/u.test(intervalOverride))
    || !Number.isSafeInteger(interval) || interval < 25 || interval > 1000) {
    throw localDevelopmentWatchPolicyError('LOCAL_DEVELOPMENT_WATCH_POLICY_UNSUPPORTED', 'Source detection requires polling at 25..1000 ms; remove conflicting CHOKIDAR overrides.');
  }
  return interval;
}

export function startLocalDevelopmentWatcher(options: LocalDevelopmentWatcherOptions): FSWatcher {
  if (options.signal.aborted) throw new Error('LOCAL_DEVELOPMENT_WATCHER_RETIRED');
  const interval = localDevelopmentWatchInterval();
  const watched = [
    options.applicationEntrypoint,
    resolve(options.projectRoot, 'src'),
    resolve(options.projectRoot, 'package.json'),
  ];
  const watcher = watch(watched, {
    ignoreInitial: true,
    usePolling: true, interval, binaryInterval: interval,
    awaitWriteFinish: { stabilityThreshold: 75, pollInterval: 20 },
    ignored(path) {
      return localDevelopmentPathIgnored(options.projectRoot, options.outDir, path);
    },
  });
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false, retired = false;
  let closing: Promise<void> | undefined;
  const drain = async (): Promise<void> => {
    if (running || retired || options.signal.aborted) return;
    running = true;
    try {
      while (pending.size > 0 && !retired && !options.signal.aborted) {
        const changes = [...pending].sort();
        pending.clear();
        try {
          await options.rebuild(changes);
        } catch (cause) {
          // A failed batch is reported once, never requeued. Later authored
          // edits remain distinct accepted work even if their debounce fired
          // while this rebuild was still running.
          if (!retired && !options.signal.aborted) {
            options.onError(cause instanceof Error ? cause : new Error(String(cause)));
          }
        }
      }
    } finally {
      running = false;
    }
  };
  const changed = (path: string): void => {
    if (retired || options.signal.aborted) return;
    pending.add(path);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; void drain(); }, 100);
  };
  watcher.on('add', changed).on('change', changed).on('unlink', changed);
  watcher.on('error', (cause) => {
    if (!retired) options.onError(cause instanceof Error ? cause : new Error(String(cause)));
  });
  const close = watcher.close.bind(watcher);
  const abort = () => { void watcher.close().catch(() => {}); };
  watcher.close = () => {
    retired = true;
    if (timer) clearTimeout(timer);
    timer = undefined; pending.clear();
    options.signal.removeEventListener('abort', abort);
    // Retire detection only. An already accepted rebuild remains owned/joined
    // by the API controller; waiting for it here would delay its stop request.
    closing ??= Promise.resolve().then(close);
    return closing;
  };
  options.signal.addEventListener('abort', abort, { once: true });
  return watcher;
}
