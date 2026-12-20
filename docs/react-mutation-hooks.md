# React mutation scope and observation

Generated operation `useMutation` adapters use one unconditional React hook
sequence for command and runtime transports. A component may select a different
operation at the same hook position without changing hook order. The callable
API and transport-specific identity options are unchanged. A command-only
provider remains sufficient for command mutations; runtime operations require
`ArchimancyProvider` and reject command-only identity/revision options.

Displayed mutation state belongs to the selected operation ID, transport and
provider client. Switching that identity exposes idle state immediately. Late
responses from an old identity cannot overwrite the new view. Reset invalidates
the current local observation generation, so a late response cannot repopulate
cleared state. Runtime promises already returned to callers can still settle;
callers retaining results outside the hook must enforce their own scope boundary.

While a command waiter remains pending, an acknowledged handle reports
`transport: 'acknowledged'` alongside `pending: true`; waiting for a result does
not return transport to `submitting`.

Command submission acknowledgement remains distinct from durable success and
later reconciliation. Command hooks observe the retained command handle; runtime
HTTP results keep `durableResult: 'unknown'` and no declared command observation.
Replacing/resetting/unmounting a command observation disposes local polling and
rejects an outstanding local waiter with `AbortError`. It does not cancel the
server command, undo an effect, or establish non-admission. Reconcile the original
command identity through the supported status contract before deciding to retry.

The owner-local browser regression uses development React with StrictMode and
controlled transports to exercise runtime/command switching, provider replacement,
late responses, reset, and a standalone command provider. The separate rendered
runtime test checks real loopback HTTP identity forwarding. These tests qualify
the adapter boundary, not application authorization or final product acceptance.

Run the selected regressions with an installed Playwright Chromium. The browser
case is explicitly selected through the E2E configuration, so default in-process
checks do not silently gain a browser installation requirement. It needs no cluster:

```sh
bun x vitest run packages/react/test/runtime-mutation.vertical.test.ts packages/react/test/react-portability.vertical.test.ts packages/client/test/command-store.vertical.test.ts --maxWorkers=1
bun x vitest run --config vitest.e2e.config.ts packages/react/test/mutation-switch.e2e.test.ts --maxWorkers=1
```

`ARCHIMANCY_TEST_CHROMIUM_PATH` may identify an existing Chromium executable when the
host uses a preinstalled browser. Record its actual version with qualification.
