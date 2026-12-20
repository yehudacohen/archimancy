# Provider evidence and canonical admission

`IdentityProvider.fromEvidence` accepts verified identity facts and trusted context
without asking application code to invent catalog or authority revisions. The
compiler routes that evidence through the maintained operation-authority runtime
before HTTP handlers or native queries execute. Each admission obtains the current
authority snapshot, effective roles and compiled catalog through that runtime.

```ts
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async request => {
  const session = await identityAdapter.session(request);
  return {
    kind: 'provider-identity-evidence',
    principal: {
      id: `principal:${stableOwnerId(session.identity)}`,
      identity: session.identity,
      kind: 'human',
      authenticationMethod: session.authenticationMethod,
      audience: ['my-application'],
      roles: session.roles,
      sessionId: session.sessionId,
      ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
    },
    trustedContext: { ownerId: stableOwnerId(session.identity) },
  };
}));
```

The adapter must validate the actual provider session. Derive ownership from stable
verified issuer/subject identity and obtain roles from provider-managed evidence;
never accept those facts from request input. `identityAdapter` and `stableOwnerId`
above are application-owned, serializable server callbacks/dependencies, not globals
automatically supplied by the framework. Provider endpoint/configuration projection
must still be declared by the maintained integration.

Evidence cannot supply `catalogRevision`, `authorityRevision`, `admittedAt` or
`trustedContextDigest`, and cannot impersonate framework execution/flow principals.
The runtime computes or supplies the context digest and rejects expired evidence.
Canonical authority may change the role set; the returned admitted principal is
the one used by the operation. Native queries keep their existing keyed context
digest and gateway audience.

Evidence-mode hosts require an authority database. An explicit identity database
dependency takes precedence; otherwise the existing application authority is used,
with a single unambiguous PostgreSQL model store accepted independently of its
authored name. Ambiguous stores fail compilation. Evidence-mode native queries and
typed HTTP must use the same authority database as the host. Schedule-only control
workers do not authenticate users and do not require an identity authority merely
because the application declares an evidence provider.

The selected compiled graph records the host's dependency on that authority
provider and the identity provider's database metadata. Local lifecycle planning
and Kubernetes host projection can therefore supply the declared database without
giving the host credentials for unrelated stores.

`IdentityProvider.from` retains its existing full-admission return type and behavior.
This additive path does not qualify real provider configuration, cross-store
authority, packaged starter sessions or retained application execution by itself.

## Typed HTTP context digest

Generated typed HTTP workers derive the admitted context digest with the same
keyed `applicationAdmittedContextDigest` helper used by native query admission,
then pass it to framework authority admission. The focused stream-worker runtime
exports this existing helper for generated workloads. Providers still supply
identity evidence and trusted values, never framework authority fields.

This preserves native command binding validation and reserved-context rejection.
It does not accept a provider-supplied digest or strip a digest format prefix.
Runtime regressions exercise actual admission and command binding; packaged
authenticated HTTP writes, owner isolation and restart retention remain separate
acceptance requirements.

## Expected authentication rejection

An identity callback must throw `ApplicationAuthenticationRejectedError` from
`@archimancy/core/admission` (also exported by `@archimancy/core`) when credentials are
missing, invalid or expired. Typed HTTP and native query HTTP return
`401 authentication_failed` for that exact error class. Provider adapters should
translate only their documented unauthorized result; provider outages, timeout,
malformed responses and unexpected exceptions must remain distinguishable.

The error has a fixed public message and carries no credentials or provider body.
A generic exception with a numeric status or similarly worded message is not an
authentication rejection. Existing authenticated permission checks remain 403.
The native command gateway and generated HTTP worker accept only the maintained
typed authentication and authority adapter outcomes. Bounded `cause` chains
preserve those typed outcomes across wrapper and separately bundled package
boundaries; copied code, numeric status fields, and arbitrary provider errors
remain 500. Admission classification is performed before command publication or
model transaction setup.

```ts
import { ApplicationAuthenticationRejectedError } from '@archimancy/core/admission';

async function authenticate(request: Request) {
  const session = await verifySession(request);
  if (!session) throw new ApplicationAuthenticationRejectedError();
  return evidenceFromSession(session);
}
```


## Maintained browser identity composition

`AgenticStarter.identity(options, context)` preserves its maintained constructor
metadata, four browser callbacks and typed external endpoint settings. It remains
an unqualified identity implementation. For an inline private provider dependency,
pass an existing `IdentityProvider.named(...)` token as the optional third argument:

```ts
const Browser = IdentityProvider.named('browser');
const browser = AgenticStarter.identity({
  identitySchema,
  issuer: config.env('BROWSER_ISSUER'),
  connection: {
    publicUrl: config.env('BROWSER_PUBLIC_URL'),
    adminUrl: config.env('BROWSER_ADMIN_URL'),
  },
}, context, Browser);

const composed = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'resource-browser-identity',
  providers: {
    browser: {
      input: browser,
      operations: ['authenticate', 'authenticateOptional', 'handle', 'ready'],
    },
  },
  validate: IdentityProvider.accepts!,
  construct: async runtime => ({
    kind: 'identity-provider',
    authenticate: runtime.providers.browser.authenticate,
    authenticateOptional: runtime.providers.browser.authenticateOptional,
    handle: runtime.providers.browser.handle,
    ready: runtime.providers.browser.ready,
  }),
});
```

The constructor uses the existing named-token mechanism and its own maintained
metadata. Consumers do not supply authentication readiness/migration labels or
fabricate qualification records. The existing profile wrapper keeps its established
main identity role and adds the real selected database dependency exactly once;
constructor endpoint configuration and configuration-source provenance survive
that wrapper. Copying or spreading the implementation loses its hidden inspection
metadata and remains refused by the private dependency inspector.

The maintained profile hooks accept the supported `ApplicationIdentityAuthenticationResult`
union, including provider evidence. This applies to `localProviders.identity` and
the Starter, Developer, Dedicated and External identity factories. A selected
resource/browser composition can return verified evidence without inventing
`catalogRevision`, `authorityRevision`, `admittedAt` or `trustedContextDigest`.
The existing canonical admission runtime still obtains those values from current
authority and catalog state before granting application operations.

This contract covers provider authoring and composition. Qualified dependency
identity does not authenticate a provider or prove browser login, bearer/grant
admission, emitted callback execution or an external service's readiness.

Generated host private identity analysis and resource emission use the selected
`ApplicationHost` namespace, followed by graph namespace and `default` as
fallbacks. A private credential in a different worker namespace remains refused.

The selected external `AgenticStarter.identity({ issuer, connection })` connection
projects its explicit issuer, public URL and admin URL into Kubernetes HTTP and
ApplicationHost environments after typed configuration resolution. Selection
removes an authored default Ory installation when the selected implementation
owns no installation. Missing or unsafe endpoint values are refused; no service
URL, ambient environment or issuer default replaces an explicit input. This
projection does not establish issuer availability or browser authentication.
