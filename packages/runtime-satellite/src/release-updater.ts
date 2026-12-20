import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SatelliteReleaseView, SatelliteVerifiedRelease } from './release-channel.js';
import { compareSatelliteVersions } from './release-version.js';

/**
 * The supervisor's update loop (design 3.3, 3.7 T11-T13): check the signed
 * channel on a schedule, stage and verify the download, swap the binary,
 * and go back to the previous binary if the new one doesn't start. Installs
 * only move forward; the one way back to an older release is a signed
 * rollback instruction on the channel. With `approval: 'manual'` (an
 * appliance option for router-style installs), a staged update waits for
 * the local admin.
 */
export interface SatelliteInstalledRelease {
  readonly version: string;
  /** The binary's path. */
  readonly path: string;
}

export interface SatelliteUpdaterState {
  readonly current: SatelliteInstalledRelease;
  readonly previous?: SatelliteInstalledRelease;
  /** Versions that failed to start here; never tried again. */
  readonly failed: readonly string[];
  /** The newest rollback instruction this install has acted on. */
  readonly rollbackSequence: number;
  readonly staged?: SatelliteInstalledRelease & { readonly kind: 'update' | 'rollback'; readonly approved: boolean; readonly sequence?: number };
}

export type SatelliteUpdateResult =
  | { readonly outcome: 'current'; readonly version: string }
  | { readonly outcome: 'staged' | 'awaiting-approval'; readonly version: string; readonly kind: 'update' | 'rollback' }
  | { readonly outcome: 'updated' | 'rolled-back-by-instruction'; readonly from: string; readonly to: string }
  | { readonly outcome: 'start-failed'; readonly version: string; readonly restored: string }
  | { readonly outcome: 'start-failed-unrecovered'; readonly version: string; readonly previous?: string }
  /** `beforeUpgrade` refused (no room for the snapshot, say); the current release serves again and the next pass retries. */
  | { readonly outcome: 'update-deferred'; readonly version: string; readonly reason: string }
  /** `beforeDowngrade` refused a signed rollback (the old tables can't hold the rows); the instruction is spent and the fix is forward. */
  | { readonly outcome: 'rollback-refused'; readonly version: string; readonly reason: string };

export interface SatelliteUpdater {
  /** Refreshes the channel and stages the release to install, if any. */
  check(): Promise<SatelliteUpdateResult>;
  /** Approves a staged release (manual approval only). */
  approve(version: string): Promise<void>;
  /** Installs an approved staged release; goes back to the previous one if it doesn't start. */
  apply(): Promise<SatelliteUpdateResult>;
  /** `check` then `apply`. */
  run(): Promise<SatelliteUpdateResult>;
  state(): Promise<SatelliteUpdaterState>;
  /** Runs `run` every `intervalMs` (with up to 10% jitter) until `signal` aborts. */
  schedule(options: {
    readonly intervalMs: number;
    readonly signal: AbortSignal;
    readonly onResult?: (result: SatelliteUpdateResult) => void;
    readonly onError?: (error: unknown) => void;
    /** Jitter source; `Math.random` by default. */
    readonly random?: () => number;
  }): Promise<void>;
}

export function createSatelliteUpdater(options: {
  readonly channel: { refresh(): Promise<SatelliteReleaseView> };
  readonly platform: string;
  readonly releaseChannel: string;
  /** Holds `releases/`, `staging/` and `state.json`. */
  readonly installDir: string;
  /** The release the installer put in place, used until `state.json` exists. */
  readonly installed: SatelliteInstalledRelease;
  readonly approval?: 'automatic' | 'manual';
  /** Starts a release and resolves true once it serves; false (or a throw) if it doesn't start. */
  readonly start: (release: SatelliteInstalledRelease) => Promise<boolean>;
  /** Stops the running release, so its data directory is quiet before `beforeUpgrade` or `beforeDowngrade`. */
  readonly stop?: () => Promise<void>;
  /**
   * Runs before a newer release starts and migrates: the 3.3 pre-migration
   * snapshot. A throw defers the update; the current release starts again.
   */
  readonly beforeUpgrade?: (change: { readonly from: SatelliteInstalledRelease; readonly to: SatelliteInstalledRelease }) => Promise<void>;
  /**
   * Runs before an older release starts: the 3.3 row export and import for a
   * signed rollback, or the snapshot restore after a failed start. A throw on
   * a rollback refuses it; the current release starts again.
   */
  readonly beforeDowngrade?: (change: { readonly from: SatelliteInstalledRelease; readonly to: SatelliteInstalledRelease; readonly reason: 'instruction' | 'failed-start' }) => Promise<void>;
}): SatelliteUpdater {
  const statePath = join(options.installDir, 'state.json');
  const approval = options.approval ?? 'automatic';
  const selection = { platform: options.platform, channel: options.releaseChannel };

  const read = async (): Promise<SatelliteUpdaterState> => {
    try {
      return JSON.parse(await readFile(statePath, 'utf8'));
    } catch (error) {
      if (isMissing(error)) return { current: options.installed, failed: [], rollbackSequence: 0 };
      throw error;
    }
  };
  const write = async (state: SatelliteUpdaterState) => {
    await mkdir(options.installDir, { recursive: true, mode: 0o700 });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, statePath);
  };
  const started = async (release: SatelliteInstalledRelease) => {
    try {
      return await options.start(release);
    } catch {
      return false;
    }
  };

  /** What this install should run next, by the signed channel and its own record. */
  const choose = async (view: SatelliteReleaseView, state: SatelliteUpdaterState): Promise<{ release: SatelliteVerifiedRelease; kind: 'update' | 'rollback'; sequence?: number } | undefined> => {
    const instruction = await view.rollback(selection);
    const listed = view.releases.filter(release => release.info.platform === selection.platform && release.info.channel === selection.channel);
    if (instruction && instruction.sequence > state.rollbackSequence && compareSatelliteVersions(instruction.toVersion, state.current.version) < 0) {
      const target = listed.find(release => release.info.version === instruction.toVersion);
      if (target) return { release: target, kind: 'rollback', sequence: instruction.sequence };
    }
    // Releases the instruction rolled back from stay held back; releases published after it go ahead.
    const heldBack = (release: SatelliteVerifiedRelease) => instruction !== undefined
      && release.info.published < instruction.sequence
      && compareSatelliteVersions(release.info.version, instruction.toVersion) > 0;
    const newer = listed
      .filter(release => compareSatelliteVersions(release.info.version, state.current.version) > 0)
      .filter(release => !state.failed.includes(release.info.version) && !heldBack(release))
      .sort((left, right) => compareSatelliteVersions(left.info.version, right.info.version));
    const newest = newer.at(-1);
    return newest ? { release: newest, kind: 'update' } : undefined;
  };

  const updater: SatelliteUpdater = {
    async state() { return read(); },

    async check() {
      const state = await read();
      const view = await options.channel.refresh();
      const chosen = await choose(view, state);
      if (!chosen) {
        if (state.staged) await write({ ...stateWithout(state) });
        return { outcome: 'current', version: state.current.version };
      }
      const version = chosen.release.info.version;
      if (state.staged?.version !== version) {
        const staging = join(options.installDir, 'staging', version, chosen.release.info.fileName);
        await rm(dirname(staging), { recursive: true, force: true });
        await mkdir(dirname(staging), { recursive: true, mode: 0o700 });
        // The channel verifies the length and digest against the signed targets before the file lands here.
        await view.download(chosen.release, staging);
        await write({
          ...stateWithout(state),
          staged: {
            version,
            path: staging,
            kind: chosen.kind,
            approved: approval === 'automatic',
            ...(chosen.sequence !== undefined ? { sequence: chosen.sequence } : {}),
          },
        });
      }
      const staged = (await read()).staged;
      return { outcome: staged?.approved ? 'staged' : 'awaiting-approval', version, kind: chosen.kind };
    },

    async approve(version: string) {
      const state = await read();
      if (state.staged?.version !== version) throw new Error(`No staged release ${version} to approve.`);
      await write({ ...state, staged: { ...state.staged, approved: true } });
    },

    async apply() {
      const state = await read();
      const staged = state.staged;
      if (!staged) return { outcome: 'current', version: state.current.version };
      if (!staged.approved) return { outcome: 'awaiting-approval', version: staged.version, kind: staged.kind };
      const installed = join(options.installDir, 'releases', staged.version, staged.path.split('/').at(-1) ?? 'satellite');
      const next: SatelliteInstalledRelease = { version: staged.version, path: installed };
      if (options.stop || (staged.kind === 'update' ? options.beforeUpgrade : options.beforeDowngrade)) {
        await options.stop?.();
        try {
          if (staged.kind === 'update') await options.beforeUpgrade?.({ from: state.current, to: next });
          else await options.beforeDowngrade?.({ from: state.current, to: next, reason: 'instruction' });
        } catch (error) {
          const reason = reasonOf(error);
          if (staged.kind === 'rollback') {
            // A signed instruction is honoured, or refused, once.
            await rm(dirname(staged.path), { recursive: true, force: true });
            await write({ ...stateWithout(state), rollbackSequence: staged.sequence ?? state.rollbackSequence });
          }
          await started(state.current);
          return staged.kind === 'update'
            ? { outcome: 'update-deferred', version: staged.version, reason }
            : { outcome: 'rollback-refused', version: staged.version, reason };
        }
      }
      await mkdir(dirname(installed), { recursive: true, mode: 0o700 });
      await rename(staged.path, installed);
      await chmod(installed, 0o755);
      // The swap is the state file: one atomic rename names the binary the supervisor runs.
      await write({
        current: next,
        previous: state.current,
        failed: state.failed,
        rollbackSequence: staged.kind === 'rollback' ? (staged.sequence ?? state.rollbackSequence) : state.rollbackSequence,
      });
      if (await started(next)) {
        return { outcome: staged.kind === 'rollback' ? 'rolled-back-by-instruction' : 'updated', from: state.current.version, to: next.version };
      }
      // It didn't start: back to the previous binary, and never try this version again. It never
      // served, so restoring its pre-migration snapshot loses nothing. If the restore itself fails,
      // the previous binary still gets its chance; it refuses a data directory it can't run.
      await options.stop?.();
      await options.beforeDowngrade?.({ from: next, to: state.current, reason: 'failed-start' }).catch(() => undefined);
      await write({
        current: state.current,
        ...(state.previous ? { previous: state.previous } : {}),
        failed: [...new Set([...state.failed, next.version])],
        rollbackSequence: state.rollbackSequence,
      });
      if (await started(state.current)) return { outcome: 'start-failed', version: next.version, restored: state.current.version };
      return { outcome: 'start-failed-unrecovered', version: next.version, previous: state.current.version };
    },

    async run() {
      const checked = await updater.check();
      return checked.outcome === 'awaiting-approval' ? checked : updater.apply();
    },

    async schedule(scheduleOptions) {
      const random = scheduleOptions.random ?? Math.random;
      while (!scheduleOptions.signal.aborted) {
        try {
          scheduleOptions.onResult?.(await updater.run());
        } catch (error) {
          scheduleOptions.onError?.(error);
        }
        const wait = scheduleOptions.intervalMs * (1 + random() * 0.1);
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, wait);
          scheduleOptions.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }
    },
  };
  return Object.freeze(updater);
}

function stateWithout(state: SatelliteUpdaterState): SatelliteUpdaterState {
  const { staged: _staged, ...rest } = state;
  return rest;
}

function reasonOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
  return error instanceof Error ? error.name : 'unknown';
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
