import { Worker } from 'node:worker_threads';
import { assertLocalRuntimeEntrypointInParser, type LocalRuntimePreflightObservedImport } from './local-runtime-preflight-core.js';
import { isLocalRuntimePreflightRefusalCode, localRuntimePreflightBatchMember,
  type LocalRuntimePreflightProcessReply, PREFLIGHT_PROTOCOL_VERSION,
  readLocalRuntimePreflightBatchRequest, sendLocalRuntimePreflightBatchReply } from './local-runtime-preflight-process.js';

// Separate fixed DEV/checkpoint entry. The default one-request entry is unchanged.
// One process preserves its loaded parsers and positive lexical cache across the
// batch. Actual-byte and actual-path resolution checks still run per member.
function retireOwnGroup(): void {
  // The parent may be gone and cannot escalate TERM for a helper. This
  // entry is parse-only; atomically stop its own group, never a foreign PID.
  try { process.kill(-process.pid, 'SIGKILL'); } catch { /* Unconfirmed, not absence. */ }
}
if (!process.connected || !process.send) process.exitCode = 1;
else {
  process.once('disconnect', retireOwnGroup);
  process.once('message', async value => {
    const request = readLocalRuntimePreflightBatchRequest(value);
    if (!request) { retireOwnGroup(); return; }
    const watchdog = new Worker(new URL('./local-runtime-preflight-batch-watchdog.js', import.meta.url), {
      workerData: { processId: process.pid, timeBudgetMs: request.timeBudgetMs }, resourceLimits: { maxOldGenerationSizeMb: 16 } });
    let retiringWatchdog = false;
    const ready = new Promise<void>((resolve, reject) => {
      watchdog.once('message', value => {
        if (value && typeof value === 'object' && Object.keys(value).length === 1 && Reflect.get(value, 'kind') === 'ready') resolve();
        else reject(new Error('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID'));
      });
      watchdog.once('error', () => { reject(new Error('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID')); retireOwnGroup(); });
      watchdog.once('exit', () => { if (!retiringWatchdog) { reject(new Error('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID')); retireOwnGroup(); } });
    });
    try {
      await ready;
      for (let index = 0; index < request.inputs.length; index++) {
        const member = localRuntimePreflightBatchMember(request, index);
        let result: LocalRuntimePreflightProcessReply;
        const timing = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
        let observedImports: readonly LocalRuntimePreflightObservedImport[] | undefined;
        try {
          const retained = request.retainedSyntax?.includes(index) === true;
          const retainedImports = retained ? request.retainedImports?.[String(index)] : undefined;
          await assertLocalRuntimeEntrypointInParser(member.input, timing, retained, retainedImports, rows => { observedImports = rows; });
          result = { apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: member.nonce, binding: member.binding, ok: true };
        } catch (cause) {
          const match = cause instanceof Error
            ? /^(LOCAL_RUNTIME_ENTRYPOINT_[A-Z_]+): workload=[A-Za-z0-9._:/?-]*(?: specifier=([A-Za-z0-9._:/@+?-]{0,256}))?$/u.exec(cause.message) : undefined;
          const code = match && isLocalRuntimePreflightRefusalCode(match[1]) ? match[1] : 'LOCAL_RUNTIME_ENTRYPOINT_INVALID';
          result = { apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: member.nonce, binding: member.binding, ok: false, code,
            ...(match?.[2] === undefined ? {} : { specifier: match[2] }) };
        }
        const decision = await sendLocalRuntimePreflightBatchReply(process, request, index, result, result.ok ? timing : undefined, result.ok ? observedImports : undefined);
        if (decision === 'invalid') { retireOwnGroup(); return; }
        if (!result.ok || decision === 'finish') break;
      }
      // No intermediate parse result is an execution receipt. Parent issues the
      // batch only after this process AND all own-group helpers are absent.
    } catch { retireOwnGroup(); return; }
    finally { retiringWatchdog = true; await watchdog.terminate().catch(() => {}); }
    process.disconnect();
  });
}
