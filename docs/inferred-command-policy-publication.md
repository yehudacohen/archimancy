# Inferred command publication and application policy

An operation classified by applicationPolicy() delegates final allow/deny to
the application's transport policy. The compiler cannot manufacture that
decision when publishing an entrypoint-exported model command.

An inferred public gateway therefore refuses application-policy commands.
Declare the existing public gateway with an authorizeCommand callback when
publishing them. An authored callback remains authoritative, including an
explicit deliberate allow or deny; this is not a ban on literal true policies.
Assigned, runtime-grantable and deliberately public operations retain their
canonical authority, scope, grant, audience and transport checks. Missing or
unclassified metadata still passes through the existing catalog/static-manifest
validation and does not gain authority from this publication check.

The guard follows the exact selected command, handler and owning model, and
refuses ambiguous model-operation metadata or a command public identity
claimed by another model owner. It applies to ordinary and custom
model command names. Internal HTTP/workload receivers retain their existing
admitted envelope boundary; publishing an exported query does not expose their
commands. Existing authored and hosted gateways keep their supplied policy. Attaching
a command without a callback retains the existing graph-validation refusal.

A model's optional beforeCommit callback remains an authoritative transactional
decision, evaluated inside that model transaction. It is not a mandatory
gateway policy and cannot be evaluated at transport admission without its
transaction. Authentication and durable receipt revalidation likewise cannot
supply a missing application transport callback.

The source correction changes inferred publication only. It adds no role,
grant, bootstrap, provider, runtime selector, new public API or principal
injection, and does not relax any canonical admission or revalidation guard.
Pure neutral graph regressions are source evidence; no live exploit, installed
remediation, consumer effect, full CI or M2 timing result is implied.
