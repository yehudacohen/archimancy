# Profile-scoped role bootstrap

Use `role.bootstrapFromProfile` when the exact identity eligible for a role's
one-time bootstrap belongs to one authored assembly profile. Register required,
nonsecret string configuration references and the selected identity-provider
token. Registration records inert intent outside the shared authority manifest.

```ts
const Accounts = IdentityProvider.named('accounts');
application.role('operator').bootstrapFromProfile('local', Accounts, {
  kind: 'human',
  id: config.env('LOCAL_OPERATOR_ID'),
  issuer: config.env('LOCAL_OPERATOR_ISSUER'),
  subject: config.env('LOCAL_OPERATOR_SUBJECT'),
});
```

The application must provide and select that exact token in the named profile.
Supply the three values through the compiler/API's existing nonsecret
`configuration` input when selecting the profile. There is no ambient
environment lookup, optional/default value, email allowlist or request-derived
identity fallback. Missing, malformed, inherited, accessor or proxy configuration
refuses the matching selection. A different selected profile reads none of these
values and emits no corresponding identity or bootstrap tuple. Compiling an
application with pending declarations requires an explicit assembly profile.

The compiler first proves the original discovered application, current owner
generation, exact selected implementation plan and provider bindings. It then
snapshots only the declared configuration values. The matching selected graph
receives the existing canonical identity and one-time role-bootstrap definition;
its active grants remain unchanged. Configuration strings and reasons remain
literal text through installation lowering. Copied graphs carry no private
selected authority. Isolated discovery must reprove the selected plan and
configuration in its parent; a serialized declaration is not an authority token.

This declares eligibility, not authentication or role admission. The configured
identity provider must still verify the exact identity. Existing first-active-
grant, transactional bootstrap, revocation, replay and current-rights guards are
unchanged. Static `role.bootstrap(identity)` remains supported; static and
profile-scoped declarations cannot both configure the same role. The same
profile/role declaration is idempotent only when all its references and reason
agree. At most 32 profile declarations are accepted per application.

Use the matching maintained authoring/compiler cohort. Source and in-process
tests do not establish a new installed worker, provider session, operator role,
customer application or serving-performance result. Qualify those paths through
their ordinary application lifecycle before claiming adoption.


Isolated discovery snapshots its existing nonsecret configuration transport as
plain own enumerable string/undefined data before creating a Worker. It rejects
accessors, proxies and custom prototypes without invoking them, and uses the same
captured values for parent-side reproof after the Worker returns. Hidden fields
are not transported. This transport check applies before profile resolution;
an inactive profile does not resolve bootstrap references within an accepted
data envelope. Identity eligibility and provider/runtime authority still require
their existing independent proofs.
