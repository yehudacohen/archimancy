import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { monitorOwnCompilerParent, snapshotOwnCompilerParentWatchdogData } from './local-runtime-parent-watchdog.js';

// Fixed supplier entry only. The independent memory watchdog also enforces the
// compiler host time/RSS policy; this Worker additionally observes parent EOF
// and elapsed wall time through suspension or a blocked compiler event loop.
if (!isMainThread) {
  monitorOwnCompilerParent(snapshotOwnCompilerParentWatchdogData(workerData, 2147483647));
  parentPort?.postMessage({ kind: 'ready' });
}
