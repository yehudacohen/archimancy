// typecast-file-boundary: Actor invocation lowering inspects compiler-validated callable operations and preserves their literal runtime contract identity.
import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import { applicationGraphStringValue } from './application-installation-values.js';
import { kubernetesName as normalizeKubernetesName } from './kubernetes-naming.js';

export interface ApplicationActorInvocationBoundary {
  readonly endpoint: string;
  readonly host: ApplicationProviderNode<'ApplicationHost'>;
}

export function applicationActorInvocationBoundary(
  graph: ApplicationGraph,
  namespace: string,
  consumer: string,
): ApplicationActorInvocationBoundary {
  const hosts = graph.nodes.filter(
    (node): node is ApplicationProviderNode<'ApplicationHost'> =>
      node.kind === 'provider' && node.interface === 'ApplicationHost',
  );
  const [host] = hosts;
  if (!host || hosts.length !== 1) {
    throw new Error(
      `${consumer} calls actors but the application resolves ${hosts.length} ApplicationHost providers; exactly one authenticated application boundary is required.`,
    );
  }
  const config = host.config?.host;
  const record = config && typeof config === 'object' && !Array.isArray(config)
    ? config as Readonly<Record<string, unknown>>
    : {};
  const hostNamespace = applicationGraphStringValue(record.namespace) || namespace;
  if (hostNamespace !== namespace) {
    throw new Error(
      `${consumer} actor invocation host is in ${hostNamespace}, but its managed runtime is in ${namespace}. Cross-namespace internal actor invocation is intentionally unsupported.`,
    );
  }
  const configuredName = applicationGraphStringValue(record.name);
  const name = kubernetesName(configuredName || `${graph.metadata.name}-app`);
  const port = typeof record.port === 'number'
    && Number.isInteger(record.port)
    && record.port > 0
    && record.port <= 65_535
    ? record.port
    : 3_000;
  return { host, endpoint: `http://${name}.${namespace}.svc:${port}` };
}

/** Shared signed-envelope codec for authenticated internal actor admission. */
export function generatedApplicationInternalActorAdmissionCodecSource(
  options: { readonly observability?: boolean } = {},
): string {
  return `let cachedInternalActorAdmissionCodec;
function internalActorAdmissionCodec() {
  return cachedInternalActorAdmissionCodec ??= createSignedEnvelopeCodec({
    purpose: 'archimancy.internal-actor-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: {
        id: 'application-internal-operation',
        key: signedEnvelopeUtf8Key(requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')),
      },
    }),
    validatePayload: (value) => {
      if (
        !value
        || typeof value !== 'object'
        || Array.isArray(value)
        || typeof value.principalId !== 'string' || !value.principalId.trim()
        || typeof value.trustedContextDigest !== 'string' || !value.trustedContextDigest.trim()
        || typeof value.correlationId !== 'string' || !value.correlationId.trim()
      ) {
        throw new TypeError('Invalid internal actor admission payload.');
      }
      const trustedContext = canonicalJsonV1Value(value.trustedContext);
      if (!trustedContext || typeof trustedContext !== 'object' || Array.isArray(trustedContext)) {
        throw new TypeError('Internal actor admission trustedContext must be a JSON object.');
      }
      if (value.causationId !== undefined && (typeof value.causationId !== 'string' || !value.causationId.trim())) {
        throw new TypeError('Internal actor admission causationId must be a non-empty string.');
      }
      return Object.freeze({
        principalId: value.principalId,
        trustedContextDigest: value.trustedContextDigest,
        trustedContext,
        correlationId: value.correlationId,
        ...(value.causationId ? { causationId: value.causationId } : {}),
      });
    },
    ${options.observability ? 'observe: observeApplicationRuntimeIntegrityEnvelope,' : ''}
    maximumEncodedBytes: 32_768,
    maximumLifetimeMs: 60_000,
  });
}`;
}

/** Shared receiver authorization source for `/__archimancy/v1/internal/actors/invoke`. */
export function generatedApplicationInternalActorAuthorizationSource(
  options: { readonly observability?: boolean } = {},
): string {
  return `${generatedApplicationInternalActorAdmissionCodecSource(options)}

function internalActorPrincipal(value) {
  const principal = value?.principal;
  if (!principal || typeof principal !== 'object'
    || !['execution', 'service'].includes(principal.kind)
    || typeof principal.id !== 'string' || !principal.id.trim()
    || !principal.identity || typeof principal.identity !== 'object'
    || typeof principal.identity.id !== 'string' || !principal.identity.id.trim()
    || typeof principal.catalogRevision !== 'string' || !principal.catalogRevision.trim()
    || typeof principal.authorityRevision !== 'string' || !principal.authorityRevision.trim()
    || typeof principal.trustedContextDigest !== 'string' || !principal.trustedContextDigest.trim()
    || !Array.isArray(principal.audience) || principal.audience.some((candidate) => typeof candidate !== 'string' || !candidate.trim())
    || (principal.expiresAt !== undefined && (typeof principal.expiresAt !== 'string' || !Number.isFinite(Date.parse(principal.expiresAt)) || Date.now() >= Date.parse(principal.expiresAt)))) {
    throw new Error('Invalid or expired internal actor execution principal.');
  }
  if (principal.kind === 'execution' && (
    typeof principal.executionId !== 'string' || !principal.executionId.trim()
    || typeof principal.executionKind !== 'string' || !principal.executionKind.trim()
    || !principal.workloadIdentity || typeof principal.workloadIdentity !== 'object'
    || typeof principal.workloadIdentity.id !== 'string' || !principal.workloadIdentity.id.trim()
    || typeof principal.deadline !== 'string' || !Number.isFinite(Date.parse(principal.deadline))
    || Date.now() >= Date.parse(principal.deadline)
    || typeof principal.cancellationRevision !== 'string' || !principal.cancellationRevision.trim()
  )) throw new Error('Invalid or expired internal actor execution principal.');
  if (value.trustedContextDigest !== principal.trustedContextDigest) throw new Error('Internal actor trusted context does not match its principal.');
  if (typeof value.audience !== 'string' || !value.audience.trim()
    || (principal.kind === 'execution' && !principal.audience.includes(value.audience))) throw new Error('Invalid internal actor audience.');
  if (!['direct', 'workflow', 'event'].includes(value.transport)) throw new Error('Invalid internal actor transport.');
  return principal;
}

async function authorizeInternalApplicationActor(invocation, binding) {
  const sourcePrincipal = internalActorPrincipal(invocation.authority);
  let principal = sourcePrincipal;
  if (typeof invocation.authority?.admissionEnvelope !== 'string' || !invocation.authority.admissionEnvelope.trim()) {
    throw new Error('Internal actor invocation requires a signed admission envelope.');
  }
  const verifiedAdmission = (await internalActorAdmissionCodec().verify(invocation.authority.admissionEnvelope)).payload;
  if (
    verifiedAdmission.principalId !== sourcePrincipal.id
    || verifiedAdmission.trustedContextDigest !== sourcePrincipal.trustedContextDigest
  ) {
    throw new Error('Internal actor signed admission envelope does not match the invocation principal or trusted context digest.');
  }
  const admittedKey = binding.reference(invocation.key).key;
  const declared = binding.protocol[invocation.member]?.input;
  if (!declared) throw new Error('Actor protocol member has no runtime input schema.');
  const validation = normalizeSchema(declared, invocation.actor + '.' + invocation.member + '.input').validate(invocation.input);
  if (!validation.ok) throw createApplicationSchemaValidationFailure(validation.error.message, validation.error);
  const admittedInput = validation.value;
  const operationId = 'archimancy://actors/' + invocation.actor + '/operations/' + invocation.member;
  const inputDigest = applicationOperationInputDigest(admittedInput);
  const target = { kind: 'target', model: invocation.actor, identity: { key: admittedKey } };
  const targetDigest = applicationOperationInputDigest(target);
  const envelope = actorWorkloadAuthority.get(invocation.authority.workloadAuthorityId);
  if (!envelope || envelope.operationId !== operationId) throw new Error('Internal actor invocation has no exact compiled workload authority.');
  if (principal.kind !== 'execution') {
    const execution = invocation.authority.execution;
    if (!execution || typeof execution.id !== 'string' || !execution.id.trim()
      || !Number.isSafeInteger(execution.attempt) || execution.attempt < 1
      || typeof execution.deadline !== 'string' || !Number.isFinite(Date.parse(execution.deadline))
      || typeof execution.cancellationRevision !== 'string' || !execution.cancellationRevision.trim()) {
      throw new Error('Internal actor invocation has no complete managed execution identity.');
    }
    if (!envelope.serviceIdentity || principal.identity.id !== envelope.serviceIdentity.id) {
      throw new Error('Internal actor service principal does not own the workload authority envelope.');
    }
    principal = await operationAuthority.admitExecutionPrincipal({
      executionKind: execution.kind,
      executionId: execution.id,
      attempt: execution.attempt,
      workloadIdentity: envelope.workloadIdentity,
      serviceIdentity: envelope.serviceIdentity,
      causalPrincipalId: principal.causalPrincipalId ?? principal.id,
      causalPrincipal: principal.causalPrincipal ?? principal.identity,
      causalGrantIds: principal.causalGrantIds ?? [],
      envelopes: [envelope],
      trustedContextDigest: principal.trustedContextDigest,
      audience: [invocation.authority.audience],
      deadline: execution.deadline,
      cancellationRevision: execution.cancellationRevision,
    });
  }
  const authorization = await operationAuthority.authorizeExecution({
    principal,
    envelope,
    target,
    audience: invocation.authority.audience,
    transport: invocation.authority.transport,
    inputDigest,
    trustedContextDigest: principal.trustedContextDigest,
    idempotencyKey: invocation.idempotencyKey,
    targetDigest,
    currentCancellationRevision: principal.cancellationRevision,
  });
  if (!authorization.allowed) return { response: new Response(JSON.stringify({ error: authorization.code, message: authorization.message }), { status: 403, headers: { 'content-type': 'application/json' } }) };
  const authorizedPrincipal = authorization.principal ?? principal;
  const causal = applicationCausalPrincipalContext(authorizedPrincipal);
  const authority = createApplicationActorTurnAuthority({
    admission: {
      principal: authorizedPrincipal,
      trustedContext: verifiedAdmission.trustedContext,
    },
    operationId,
    correlationId: verifiedAdmission.correlationId,
    ...(verifiedAdmission.causationId ? { causationId: verifiedAdmission.causationId } : {}),
    ...(authorizedPrincipal.kind === 'execution'
      ? {
          deadline: authorizedPrincipal.deadline,
          cancellation: { revision: authorizedPrincipal.cancellationRevision },
        }
      : {}),
    causalPrincipal: { id: causal.id },
    authorizationReceipt: authorization.receipt,
  });
  return {
    key: admittedKey,
    input: admittedInput,
    authority,
    authorizationReceiptId: authorization.receipt.id,
  };
}`;
}

/** Generated runtime helper shared by agents and reactive processors. */
export function generatedApplicationActorInvocationClientSource(
  endpointEnvironmentName = 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT',
  options: { readonly observability?: boolean } = {},
): string {
  return `${generatedApplicationInternalActorAdmissionCodecSource(options)}
async function invokeApplicationActorBinding(binding, key, input, options, authority, signal, telemetry) {
  const endpoint = requiredEnv(${JSON.stringify(endpointEnvironmentName)}).replace(/\\/+$/u, '') + '/__archimancy/v1/internal/actors/invoke';
  const invocation = options && typeof options === 'object' ? options : {};
  const idempotencyKey = invocation.idempotencyKey ?? authority.idempotencyKey;
  const principal = authority.envelope?.principal;
  if (!principal || typeof principal.id !== 'string' || typeof principal.trustedContextDigest !== 'string') {
    throw new Error('Internal actor invocation requires an authenticated execution principal.');
  }
  const admissionEnvelope = await internalActorAdmissionCodec().sign({
    principalId: principal.id,
    trustedContextDigest: principal.trustedContextDigest,
    trustedContext: authority.trustedContext ?? {},
    correlationId: authority.correlationId ?? idempotencyKey,
    ...(authority.causationId ? { causationId: authority.causationId } : {}),
  }, { expiresInMs: 60_000 });
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
    },
    body: JSON.stringify({
      actor: binding.actor,
      member: binding.member,
      memberKind: binding.memberKind,
      key,
      input,
      idempotencyKey,
      ...(invocation.scheduledAt ? { scheduledAt: invocation.scheduledAt } : {}),
      authority: {
        ...authority.envelope,
        admissionEnvelope,
      },
      ...(telemetry ? { telemetry } : {}),
    }),
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Actor ' + binding.actor + '.' + binding.member + ' failed with HTTP ' + response.status + ': ' + JSON.stringify(body));
  return binding.memberKind === 'command' ? body.result : body.receipt;
}`;
}

function kubernetesName(value: string): string {
  return normalizeKubernetesName(value, { fallback: 'application' });
}
// typecast-file-boundary: Actor invocation lowering inspects compiler-validated callable operations and preserves their literal runtime contract identity.
