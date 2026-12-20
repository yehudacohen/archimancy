# Container build cleanup observations

The OCI artifact provider may retain an optional `buildCleanup` observation on a
successful artifact. It projects the bounded cleanup metadata returned by the
normal TypeKro build helper into the existing Alchemy artifact output. Older
helper results leave the field absent; absence is not proof that cleanup ran.

An `observed` result contains registry-session and temporary-metadata cleanup
outcomes, and, when supplied, the temporary builder name, requested driver,
creation/identity outcomes, observed daemon/container/state-volume tuple and
removal-command outcome. A malformed or unknown supplied record becomes
`{ status: 'unavailable' }`. Unknown fields, accessors, proxies, raw diagnostics,
environment and registry configuration are not copied. The retained observation
is a frozen snapshot, including its nested identity records.

A successful removal **command** does not prove physical deletion, reclaimed
space, absence of users, or lease ownership. Uncertain creation or an incomplete
identity is retained as uncertainty. This field grants no removal, adoption,
retry, retirement or restore action and cannot qualify legacy builder volumes.
Existing image identities and publication references retain their meaning.

The provider's ordinary error path continues to propagate the original build
error. A failed build produces no new successful artifact output; this change
does not add a durable failed-build journal or claim that an error's optional
cleanup metadata was persisted.

The container name is the literal Docker `.Name`: `/buildx_buildkit_${nodeName}`. It is compared with the supplied, independently bounded node name and retained unchanged, including its leading slash. Other identifier fields do not accept a slash. Incomplete identity may retain a container before its volume observation exists, or retain both before the final daemon check completes. When both are supplied their volume names must agree. This is observation consistency, not an assertion that the builder is absent or safe to remove.

Source preparation and compatible TypeKro artifact adoption are separate. The
upstream optional contract can be exercised with neutral data before adoption;
the original build/registration and failure regression must still run against a
normal compatible artifact. No dependency upgrade, installed patch, cleanup
operation or consumer qualification follows from these source controls.
