import { spawn } from 'node:child_process';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { ArchimancyBuild, archimancyBuildProvider, type ArchimancyBuildCompiler, type ArchimancyBuildProps } from './application-build-resource.js';
export { compileLocalDeclaredApplicationWeb } from './application-build-resource.js';
import { withConfiguredApplicationAlchemyStack } from './application-stack-runtime.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import { applicationAlchemyOperationalState } from './operational-state.js';
import { waitForApplicationProcessGroupExit } from './application-process-group-exit.js';

/** @internal This stage contains compilation records only. The resources stage
 * is the separate runtime graph that must be empty before retained reopen. */
export const localApplicationBuildStage = 'local-build';

/** The build publishes only into its prospective directory. Wait for the
 * original package runner and its process group, including on cancellation. */
export async function runLocalApplicationWebBuildScript(input: {
  readonly executable: string; readonly workspace: string; readonly script: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>; readonly signal: AbortSignal;
}): Promise<void> {
  const failed = () => new Error('ARCHIMANCY_BUILD_FAILED');
  if (input.signal.aborted) throw failed();
  const posix = process.platform !== 'win32';
  const child = spawn(input.executable, ['--no-env-file', 'run', input.script],
    { cwd: input.workspace, env: input.environment, stdio: 'ignore', detached: posix });
  const closed = new Promise<number | null>(resolve => {
    child.once('error', () => {});
    child.once('close', resolve);
  });
  const pid = child.pid;
  const absent = (reason: unknown) => reason instanceof Error && Object.getOwnPropertyDescriptor(reason, 'code')?.value === 'ESRCH';
  const probe = () => {
    if (!pid || !posix) return false;
    try { process.kill(-pid, 0); return true; }
    catch (reason) { if (absent(reason)) return false; throw reason; }
  };
  const send = (signal: NodeJS.Signals) => {
    try { if (posix && pid) process.kill(-pid, signal); else child.kill(signal); }
    catch (reason) { if (!absent(reason)) throw reason; }
  };
  const deadline = AbortSignal.any([input.signal, AbortSignal.timeout(1_800_000)]);
  let cancelled = () => {};
  const interrupt = new Promise<null>(resolve => {
    cancelled = () => resolve(null);
    deadline.addEventListener('abort', cancelled, { once: true });
    if (deadline.aborted) cancelled();
  });
  let code: number | null;
  try { code = await Promise.race([closed, interrupt]); }
  finally { deadline.removeEventListener('abort', cancelled); }
  if (pid && probe()) {
    const wait = (step: 'post-sigterm-wait' | 'post-sigkill-wait') =>
      waitForApplicationProcessGroupExit({ pid, probe, step, timeoutMs: 5000, current: async () => {} });
    // A package build is finite. Even after a successful root close, any
    // remaining owned process group cannot keep the admitted artifact alive.
    send('SIGTERM');
    if (!await wait('post-sigterm-wait')) {
      send('SIGKILL');
      if (!await wait('post-sigkill-wait')) {
        throw Object.assign(new Error('ARCHIMANCY_BUILD_RETIREMENT_UNCONFIRMED'), { code: 'ARCHIMANCY_BUILD_RETIREMENT_UNCONFIRMED' });
      }
    }
  } else if (!posix && deadline.aborted) send('SIGTERM');
  await closed;
  if (code !== 0 || deadline.aborted) throw failed();
}

/** @internal One finite compile graph inside the existing Local API operation.
 * It inherits the caller's currentness fence, and owns no application process,
 * provider lease or watcher. The compiler owns its actual outputs. */
export function reconcileLocalApplicationBuild(contextDirectory: string, props: ArchimancyBuildProps, compiler: ArchimancyBuildCompiler,
  lease: ApplicationAlchemyBorrowedOperationalLease, assertCurrent: () => Promise<void>) {
  const fenced = async () => { await assertCurrent(); await lease.assertCurrent(); };
  return withConfiguredApplicationAlchemyStack({
    name: lease.identity.key,
    stage: localApplicationBuildStage,
    providers: archimancyBuildProvider(compiler, fenced),
    runtime: { state: applicationAlchemyOperationalState(lease), contextDirectory, configuration: ConfigProvider.fromUnknown({}) },
    assertCurrent: fenced,
  }, stack => stack.apply(Effect.gen(function* () {
    return yield* ArchimancyBuild('build', props);
  })));
}
