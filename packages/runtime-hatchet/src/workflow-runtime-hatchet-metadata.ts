import {
  type ApplicationWorkflowInvocationMetadata,
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
  applicationWorkflowTelemetryMetadata,
} from '@archimancy/archimancy/workflow-runtime';
import { validateApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import { Priority } from '@hatchet-dev/typescript-sdk/v1/index.js';

export function hatchetRunOptions(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
): {
  readonly additionalMetadata?: Record<string, string>;
  readonly priority?: Priority;
} {
  const additionalMetadata = applicationMetadata(metadata);
  const priority = metadata?.priority === 'high'
    ? Priority.HIGH
    : metadata?.priority === 'low'
      ? Priority.LOW
      : metadata?.priority === 'medium'
        ? Priority.MEDIUM
        : undefined;
  return {
    ...(Object.keys(additionalMetadata).length > 0 ? { additionalMetadata } : {}),
    ...(priority ? { priority } : {}),
  };
}

export function applicationMetadata(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
): Record<string, string> {
  const trustedContext = metadata?.trustedContext
    ? JSON.stringify(metadata.trustedContext)
    : undefined;
  if (trustedContext && Buffer.byteLength(trustedContext) > 8_192) {
    throw new Error(
      'Workflow trusted context exceeds the bounded 8192-byte durable metadata limit.',
    );
  }
  const causalPrincipal = metadata?.[
    applicationWorkflowCausalPrincipalMetadata
  ];
  const serializedCausalPrincipal = causalPrincipal
    ? JSON.stringify(causalPrincipal)
    : undefined;
  if (
    serializedCausalPrincipal
    && Buffer.byteLength(serializedCausalPrincipal) > 8_192
  ) {
    throw new Error(
      'Workflow causal principal exceeds the bounded 8192-byte durable metadata limit.',
    );
  }
  const telemetry = metadata?.[applicationWorkflowTelemetryMetadata];
  if (telemetry) validateApplicationTelemetryEnvelopeV1(telemetry);
  const serializedTelemetry = telemetry ? JSON.stringify(telemetry) : undefined;
  if (serializedTelemetry && Buffer.byteLength(serializedTelemetry) > 8_192) {
    throw new Error(
      'Workflow telemetry carrier exceeds the bounded 8192-byte durable metadata limit.',
    );
  }
  return Object.fromEntries(
    Object.entries({
      'archimancy.delivery-proof': metadata?.[applicationWorkflowDeliveryProofMetadata],
      'archimancy.idempotency-key': metadata?.idempotencyKey,
      'archimancy.tenant': metadata?.tenant,
      'archimancy.correlation-id': metadata?.correlationId,
      'archimancy.causation-id': metadata?.causationId,
      traceparent: metadata?.traceparent,
      'archimancy.trusted-context': trustedContext,
      'archimancy.causal-principal': serializedCausalPrincipal,
      'archimancy.telemetry': serializedTelemetry,
      'archimancy.admission-id': metadata?.[
        applicationWorkflowProviderAdmissionMetadata
      ],
    }).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && entry[1].length > 0,
    ),
  );
}
