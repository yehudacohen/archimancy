import type {
  ApplicationGraph,
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
  ApplicationStreamProcessorNode,
  ApplicationWorkloadAuthorityEnvelope,
} from '@archimancy/core';
import {
  type ActionableCompilerSourceSpan,
  formatActionableCompilerDiagnostic,
} from '../diagnostics/actionable-diagnostic.js';

export const EXECUTION_SERVICE_IDENTITY_MISMATCH_CODE =
  'EXECUTION_SERVICE_IDENTITY_MISMATCH' as const;

export function sameOptionalApplicationIdentity(
  left: ApplicationIdentityReference | undefined,
  right: ApplicationIdentityReference | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.id === right.id
    && left.kind === right.kind
    && left.issuer === right.issuer
    && left.subject === right.subject
  );
}

export function streamProcessorRequiredOperationIds(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operationCatalog: ApplicationOperationCatalog,
): readonly string[] {
  return [
    ...new Set<string>([
      ...(processor.operationBindings ?? []).map((binding) => binding.operationId),
      ...(processor.actorBindings ?? []).map((binding) => {
        const actor = graph.nodes.find((candidate) => candidate.id === binding.actor.nodeId);
        if (actor?.kind !== 'actor') {
          throw new Error(
            `Generated stream processor ${processor.id} references missing actor ${binding.actor.nodeId}.`,
          );
        }
        return `archimancy://actors/${actor.definition.id}/operations/${binding.member}`;
      }),
      ...(processor.queryBindings ?? []).map((binding) => {
        const operation = operationCatalog.operations.find(
          (candidate) => candidate.placement.nodeId === binding.query.nodeId,
        );
        if (!operation) {
          throw new Error(
            `Generated stream processor ${processor.id} view ${binding.query.nodeId} is absent from the operation catalog.`,
          );
        }
        return operation.id;
      }),
    ]),
  ];
}

/**
 * Resolves the least-ceremony workload identity for a function-native event
 * handler from the authority it actually calls. Application authors declare
 * the identity once through ServiceIdentity.can(...); the compiler binds it to
 * the processor only when one service identity covers every inferred effect.
 */
export function inferredStreamProcessorServiceIdentity(
  graph: ApplicationGraph,
  processor: ApplicationStreamProcessorNode,
  operationCatalog: ApplicationOperationCatalog,
  manifest: ApplicationStaticAuthorityManifest | undefined,
): ApplicationIdentityReference | undefined {
  const requiredOperationIds = streamProcessorRequiredOperationIds(
    graph,
    processor,
    operationCatalog,
  );
  if (requiredOperationIds.length === 0) return undefined;
  if (!manifest) return undefined;
  const serviceIdentities = manifest.identities.filter(
    (identity) =>
      identity.kind === 'service'
      && identity.subject !== 'application-authority',
  );
  const candidates = serviceIdentities.filter((identity) => {
    const granted = new Set<string>(
      manifest.grants
        .filter((grant) => grant.identity.id === identity.id)
        .flatMap((grant) => grant.operationIds),
    );
    return requiredOperationIds.every((operationId) => granted.has(operationId));
  });
  if (candidates.length > 1) {
    throw new Error(
      `Generated stream processor ${processor.id} has ambiguous service authority: ${candidates.map((identity) => identity.id).join(', ')} each grant every inferred operation. Narrow the service grants so one workload identity owns this handler.`,
    );
  }
  return candidates[0];
}

export function missingStreamProcessorOperationsForIdentity(
  requiredOperationIds: readonly string[],
  manifest: ApplicationStaticAuthorityManifest | undefined,
  serviceIdentityId: string,
): readonly string[] {
  const granted = new Set<string>(
    (manifest?.grants ?? [])
      .filter((grant) => grant.identity.id === serviceIdentityId)
      .flatMap((grant) => grant.operationIds),
  );
  return requiredOperationIds
    .filter((operationId) => !granted.has(operationId))
    .sort();
}

export function assertExecutionWorkloadEnvelopeServiceIdentityConsistency(options: {
  readonly executionKind: 'processor' | 'task' | 'actor';
  readonly ownerId: string;
  readonly serviceIdentity: ApplicationIdentityReference | undefined;
  readonly envelopes: readonly ApplicationWorkloadAuthorityEnvelope[];
  readonly location?: ActionableCompilerSourceSpan | undefined;
  readonly missingOperationIds?: readonly string[] | undefined;
}): void {
  const mismatches = options.envelopes
    .filter(
      (envelope) =>
        !sameOptionalApplicationIdentity(envelope.serviceIdentity, options.serviceIdentity),
    )
    .sort(
      (left, right) =>
        left.operationId.localeCompare(right.operationId)
        || left.id.localeCompare(right.id),
    );
  if (mismatches.length === 0) return;

  const ownerLabel = options.executionKind === 'processor'
    ? `Stream processor \`${options.ownerId}\``
    : options.executionKind === 'task'
      ? `Workflow task \`${options.ownerId}\``
      : `Actor handler \`${options.ownerId}\``;
  const executionIdentityLabel = options.serviceIdentity
    ? `\`${options.serviceIdentity.id}\``
    : 'none (`undefined`)';
  const envelopeIdentityIds = [
    ...new Set(
      mismatches.map((envelope) =>
        envelope.serviceIdentity ? `\`${envelope.serviceIdentity.id}\`` : 'none (`undefined`)'),
    ),
  ];
  const operationIds = [...new Set(mismatches.map((envelope) => `\`${envelope.operationId}\``))];
  const firstEnvelopeServiceIdentity = mismatches.find(
    (envelope) => envelope.serviceIdentity !== undefined,
  )?.serviceIdentity;
  const missingList = (options.missingOperationIds ?? [])
    .map((operationId) => `\`${operationId}\``)
    .join(', ');

  const reasonParts = [
    'Runtime execution admission (`admitExecutionPrincipal`) throws a `TypeError` whenever any workload authority envelope carries a `serviceIdentity` that disagrees with the execution principal\'s top-level `serviceIdentity`.',
  ];
  if (
    options.executionKind === 'processor'
    && firstEnvelopeServiceIdentity
    && !options.serviceIdentity
    && missingList.length > 0
  ) {
    reasonParts.push(
      `Service identity \`${firstEnvelopeServiceIdentity.id}\` covers the invoked actor operation(s), but does not grant every operation called by this processor (missing: ${missingList}).`,
    );
  } else {
    reasonParts.push(
      `Execution principal resolved ${executionIdentityLabel}, while workload authority envelope(s) for ${operationIds.join(', ')} resolved ${envelopeIdentityIds.join(', ')}.`,
    );
  }

  const hint = options.executionKind === 'processor'
    ? firstEnvelopeServiceIdentity
      ? `Grant \`${firstEnvelopeServiceIdentity.subject}\` every operation invoked by this processor via \`ServiceIdentity.can(...)\`, or align static grants so one service identity covers every model operation, query, and actor call in the handler.`
      : 'Align static service identity grants via `ServiceIdentity.can(...)` so one service identity covers every model operation, query, and actor call in this processor.'
    : options.executionKind === 'task'
      ? 'Declare the matching `identity` on the task handler and grant every operation it invokes to that same service identity via `ServiceIdentity.can(...)`.'
      : 'Align static grants via `ServiceIdentity.can(...)` so every assigned operation invoked by this actor handler resolves to one service identity.';

  const example = options.executionKind === 'task'
    ? [
        `const WorkerIdentity = app.serviceIdentity('worker');`,
        `WorkerIdentity.can(TargetActor.enqueue, TargetModel.update);`,
        `app.task('process-item', { identity: WorkerIdentity }, async (input) => { /* ... */ });`,
      ].join('\n')
    : [
        `const WorkerIdentity = app.serviceIdentity('worker');`,
        `WorkerIdentity.can(`,
        `  TargetActor.enqueue,`,
        `  TargetModel.update,`,
        `);`,
      ].join('\n');

  const message = formatActionableCompilerDiagnostic({
    code: 'EXECUTION_SERVICE_IDENTITY_MISMATCH',
    summary: `${ownerLabel} cannot admit workload authority envelope(s) for ${operationIds.join(', ')}: envelope serviceIdentity (${envelopeIdentityIds.join(', ')}) disagrees with execution serviceIdentity (${executionIdentityLabel}).`,
    location: options.location,
    reason: reasonParts.join(' '),
    hint,
    example,
  });

  throw Object.assign(new Error(message), {
    code: 'EXECUTION_SERVICE_IDENTITY_MISMATCH',
  });
}
