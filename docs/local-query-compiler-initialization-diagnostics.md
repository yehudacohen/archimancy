# Query compiler initialization diagnostics

The public `localRuntimeQueryCompilerInitializationFailure` export from
`@archimancy/compiler` accepts the exact error returned by the current compiler's
query initialization boundary. Capture its result in the owning failure callback
before an Error is reduced to primitive fields or JSON. No private/test import or
recursive exception walk is needed.

```ts
import { localRuntimeQueryCompilerInitializationFailure } from '@archimancy/compiler';

try {
  await startTheExistingApplication();
} catch (cause) {
  const diagnostic = localRuntimeQueryCompilerInitializationFailure(cause);
  // Retain this bounded DATA with the existing actual failure receipt.
  // Handle the original failure through the original owner; this does not retry.
  recordFailureDiagnostic(diagnostic);
  throw cause;
}
```

The result contains the fixed outer code/check, compiler check, last refused and
startup phases, and the parent's last entered initialization step. Unknown fields
remain `not-observed`. Optional bootstrap imminence and watchdog notices retain
their existing closed vocabulary. An advisory notice or last frontier does not
prove a timeout, OOM, signal, transport fault or unique cause.

The parent steps are `not-started`, `parent-preparation`, `host-start`, `boot-send`,
`ready-wait` and `complete`. They describe entry into existing work/awaits; no new
work, process, parser or budget is selected. A failure while preparing the parent
can therefore be distinguished from waiting for an existing child's Ready frame
without inspecting private files, raw errors or child output.

The reader returns only an already-recorded immutable snapshot for its original
issued error identity. A copied Error, decoded object, forged own diagnostic,
proxy, unrelated failure or error from an older artifact returns `undefined`.
It invokes no getters and follows no causes. It grants no admission, authority,
currentness, closure, liveness, Ready or custody proof. Capture the original error
at the failed operation, rather than an aggregate raised later during close.
The existing nonenumerable first-party diagnostic remains compatible.

All runtime/source/private proofs, policy limits, watchdogs and actual joined
close stay unchanged. This Source change cannot recover diagnostics omitted by a
historical caller and does not establish a successful startup or serving speed.
