# Agent configuration: resolution failure and canonical prerequisites

Status: package-resolution candidate repaired; the bounded
[selected-agent emission slice](selected-agent-canonical-emission.md) adds canonical
configuration emission. Full consumer and runtime qualification remain open.

The historical C002 finding separated the package resolution defect from unfinished
canonical agent configuration. The resolution repair itself changes no runtime
Secret projection, provider selection or authority contract.

## What the failure establishes

The agent generator unconditionally imports
`@archimancy/deployment-compiler/installation-materialization` in
`compiler/src/application-agents/index.ts`. Contrary to the initial description
of this error, the exact reviewed package **does export and contain** that module.
Its export remains in `deployment-compiler/package.json` and its implementation is
in `deployment-compiler/src/installation-materialization.ts`.

At the reproduced baseline, `compiler/src/node-module-resolution.ts` supplied only the application root's
`node_modules` and the compiler package's own `node_modules` to esbuild. In an
isolated installation, a dependency can instead be a sibling under the compiler's
containing `node_modules`. Node resolves it from the compiler by walking ancestors;
the generated source lives outside that package and the supplied bundler roots do
not include the ancestor. Therefore a valid compiler dependency becomes an
unresolvable generated import when it is not also an application dependency.

The character test `compiler/test/agent-generated-dependency.character.test.ts`
reproduces this with an owned isolated layout. It extracts the exact maintained
agent import and transpiles the unchanged module-root helper into the simulated
installed compiler location. Node first proves the dependency resolves from that
owner; the baseline bundling attempt then fails. The controlled dependency exports
only an inert sentinel, not installation machinery. No service or application
package is changed. The character test remains outside the default vertical suite
and now passes against the repaired shared boundary.

Do not mark the import external, add a dependency to a consuming application, or
restore an export to conceal this failure. The reviewed source repair extends the
existing generated-runtime root helper with the enclosing `node_modules` directory
of the installed compiler package. That is the physical root Node already uses for
the compiler's sibling dependencies in ordinary and Bun-isolated layouts. It does
not crawl arbitrary package trees or implement another package/provider resolver.
The original character reproduction and a normal two-layout regression pass. This
repair does not establish canonical provider configuration.

Linked external workspaces whose real compiler path has dependencies only in a
separate workspace-level `node_modules` remain outside this nearest-installed-owner
contract. A consumer dependency still has existing precedence over an owner sibling.
Neither limitation should be described as complete Node resolution equivalence.

## Why resolution is not canonical configuration

The accepted [provider-binding RFP](rfp-v09-profiles-and-concrete-provider-bindings.md)
requires a selected implementation and typed configuration before runtime emission.
The current compiler does have that selection pass:

- `pipeline/index.ts` calls `applicationDeploymentGraphForImplementationPlan` only
  when `request.profile` is supplied. It resolves declared non-secret configuration
  through `applicationImplementationConfigurationValues` and preserves Secret
  references. With no profile it emits the authored provider graph.
- `application-agents/index.ts` consumes `provider.config.ai`, emits
  `selectedProviderValue`, and reads profile, target and installation variables at
  runtime. This remains true even for an already selected concrete provider.
- Canonical configuration references and selected graph projection are implemented
  and have negative tests in `archimancy/test/ai-provider-configuration.vertical.test.ts`.
  They are not a runtime credential admission mechanism.
- `ai/src/contracts.ts` still types backend credentials as a Kubernetes Secret
  name/key. Agent credential generation projects that shape. A generic
  `secret.env(...)` is not an interchangeable admitted backend credential, and
  silently dropping or stringifying it would be incorrect.
- The internal constructor documented in
  [provider-private-construction-progress.md](provider-private-construction-progress.md)
  projects already-admitted dependency operations. It does not select AI backends,
  load configuration/Secrets or issue host authority. Generated agent construction
  does not currently call it. Do not invent these missing responsibilities inside
  the agent handler or extend the installation materializer to supply them.

An unchanged caller that does not select its canonical profile cannot be made
canonical by choosing a default branch in the generator. Doing so would change
provider authority and potentially the selected model or credentials.

## Bounded follow-up decisions

1. Establish the intended canonical compilation input: explicit selected profile
   and declared configuration, or a qualified implicit unconditional assembly.
   Do not guess among profiles. Consumer command/source migration needs its owner.
2. Define the selected agent artifact's configuration/Secret projection using
   existing plan, callable runtime and runtime-access contracts. Carry exact
   implementation/binding/configuration identity. Specify how the host admits the
   concrete backend credential without exposing it to callbacks or artifacts.
3. Remove runtime profile/target/installation selection from agent emission after
   those inputs exist. Reject unresolved branches and unsupported credential
   projections explicitly. Preserve existing authority and endpoint restrictions.
4. Review the package-resolution defect independently. Test the actual installed
   compiler layout without relying on application hoisting, but do not confuse a
   repaired dependency search with step 3.
5. Independently review, integrate and pack the owning source, then run the original
   consuming application compilation on verified exact installed artifacts.
   Retain the existing bundle-size limit. Compilation does not qualify deployment,
   inference, accounting or retained-state recovery.

No application runtime is implemented or substituted by this investigation. The
required compile and canonical configuration boundaries remain open.
