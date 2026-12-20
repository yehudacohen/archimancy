# Fresh-install AI runtime compatibility

The v0.9 runtime uses TanStack AI 0.45.1 with the public Chat Completions and
Responses base adapters from `@tanstack/openai-base` 0.9.14. It constructs an
OpenAI SDK client and subclasses those adapters without changing their protocol
implementation. `applicationAITextAdapter` retains its existing provider API,
HTTPS policy, gateway credential sentinel, timeout and retry configuration.

Previously, `@tanstack/ai-openai` 0.19.1 selected its base through `^0.9.13`.
Later base releases required a different TanStack AI minor. The repository
lockfile hid this incompatibility; a fresh consumer could install packages that
failed to import. The runtime now declares the base directly at its compatible
version. No consumer override of TanStack packages is required. The SDK dependency
range matches the base's range so both use a compatible SDK type identity.

## Regression checks

```sh
bun x vitest run packages/runtime-ai/test/compatible-provider.vertical.test.ts
bun run check:ai-fresh-consumer
```

The first check runs both protocols through the actual SDK and TanStack loop with
a controlled fetch transport. It verifies endpoint selection, model, streaming,
managed gateway authorization and the resulting text/completion lifecycle.
No external inference service is contacted.

The second builds and packs the runtime's framework dependency closure, creates a
new temporary consumer without the repository lockfile or node_modules links,
resolves external dependencies normally with Bun, and executes both protocols in
Node from installed artifacts. Only unpublished `@archimancy/*` names are mapped to
their exact tarballs. External dependency overrides are not used. `check:packages`
also runs this check after its existing package build/consumer checks.

The temporary receipt includes source revision/dirty state, package hashes, lock
hash and protocol results. After success, the check removes its temporary
`node_modules` and package archives, retaining the receipt, lockfile and install
log for inspection. Bun uses its normal cache configuration. Failed checks retain
their workspaces for diagnosis. To keep the installed packages and archives after
success, set `ARCHIMANCY_KEEP_PACKAGE_CONSUMER=1`. A dirty-source receipt is
intermediate evidence. Rerun after integration into the maintained development line.

## Limits and follow-up

This proves installation and adapter protocol compatibility, not live inference,
provider durability, authenticated web startup or a product journey. The existing
base's Chat Completions path generates its own stream run ID, while Responses
preserves an explicitly supplied ID. This repair preserves that behavior; it does
not qualify physical attempt identity for the Chat Completions path. Follow up
with the runtime owner before relying on stream run ID as the retained attempt ID.

When upgrading TanStack, update the complete supported dependency contract and
rerun fresh-consumer and downstream application checks. A passing frozen workspace
install alone is insufficient.
