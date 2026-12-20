# Operator surface: `defineOperatorMcpSurface`

`defineOperatorMcpSurface(application, options)` from `@archimancy/operations-ui` declares an application's operator
surface in one call:

- One internal owning gateway, `gateway.admin-operations`, that receives every operator read and command.
- Two internal Admin MCP servers: `admin-read` for reads, and `admin-mutate` for approval-gated commands.
- The roles: `application-operator` gets reads and commands, and `application-observer` gets reads only. A person
  assigns them. Declaring them grants nothing to anyone.
- A console bridge (`surface.bindConsoleBridge(...)`) that lets the signed-in browser console call the same
  operations through the same gateway.

```ts
import { defineOperatorMcpSurface } from '@archimancy/operations-ui';

export const operatorSurface = defineOperatorMcpSurface(application, {
  reads: [ListSources],
  commands: [RequestRefresh, RetireSource], // each declares .requireApproval(...)
  readOnlyServer: { resource: 'https://ops.example.com/__archimancy/mcp/admin-read' },
  approvalGatedServer: { resource: 'https://ops.example.com/__archimancy/mcp/admin-mutate' },
  deployment: { namespace: 'example-system', cursorSecret: { name: 'example-operator-cursors', key: 'key' } },
});
```

## Options

The options reuse the framework's own gateway and MCP options. They don't add a second authorization or OAuth
mechanism.

| Option | Passed to | Default |
| --- | --- | --- |
| `reads` | gateway `queries`, the `admin-read` tools, and both roles | none |
| `commands` | gateway `commands`, the `admin-mutate` tools, and the operator role | none |
| `authorizeCommand` | gateway `authorizeCommand` | requires the operator role on the admitted principal |
| `readOnlyServer`, `approvalGatedServer` | `application.mcp(...)`: `name`, `path`, `resource`, `audience`, `authorizationServers`, `scopes`, `rateLimits` | names `admin-read` and `admin-mutate`, path `/__archimancy/mcp/<name>` |
| `deployment` | gateway `deployment` | runtime-only gateway |
| `operatorRole`, `observerRole` | role names | `application-operator`, `application-observer` |
| `maximumTokenLifetimeSeconds` | MCP `access` | `300` |
| `requireApprovalOnCommands` | refuses commands without `.requireApproval(...)` | `true` |

A gateway that exposes commands needs command authorization, so the block always declares it. If you omit
`authorizeCommand`, the default admits only a principal that carries the operator role. Operation authority (the role
grants) and each command's approval still decide every call. A surface with reads only declares no command
authorization.

A deployed (non-Local) MCP server needs its canonical OAuth `resource`. Its `audience` defaults to that resource and
must equal it. Give each server its own URI, normally the public origin plus the server's path. Local binds the
resource to the listener's own address, so Local runs can omit it.

## Durable operator actions

Each operator slot takes what the owning gateway and the MCP placement planner can receive: queries and views in
`reads`, and model commands in `commands`. A workflow, actor, signal or HTTP route is refused with
`OPERATOR_MCP_SLOT_UNSUPPORTED`.

To expose a durable action such as "refresh this source" or "resync this feed", use a request command:

1. A request model with an approval-gated create, `RefreshRequest.create.requireApproval(...)`, which goes in
   `commands`.
2. A committed-create hook that starts the workflow under a stable idempotency key:
   `RefreshRequest.on.create(... RefreshSource.start({ id }, { idempotencyKey: \`refresh:${id}\` }))`.
3. The workflow, which records its answer on the request row. A view over the requests can go in `reads`.

The workflow doesn't go in the slot directly, for three reasons:

- **Approval binds to a command.** `.requireApproval(...)` belongs to the model command contract. Each call waits
  for approval of that exact admitted input. Workflow start operations have no approval contract.
- **There is one admission path.** Gateways and MCP placement routes receive model commands and server queries.
  Workflow starts are admitted by the workflow's own private gateway. A workflow slot would need a second admission
  path into the operator gateway.
- **The request is the operator record.** The row records who asked, when, and what the action answered. Observers
  can read it through an ordinary view, and the idempotency key ties a replayed hook to one workflow run.

The neutral fixture `packages/operations-ui/test/fixtures/operator-surface-app/app.ts` compiles this pattern through
the hosted compiler.
