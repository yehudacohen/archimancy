import type { ApplicationGraph } from "@archimancy/core";

export function applicationGraphHasObservabilityRuntime(
	graph: ApplicationGraph,
): boolean {
	return graph.nodes.some(
		(node) =>
			node.kind === "provider" &&
			node.interface === "Observability" &&
			!node.config?.qualification,
	);
}

export function generatedApplicationTelemetryImports(options?: {
	readonly boundaryRunner?: boolean;
	readonly carrierCapture?: boolean;
	readonly carrierTransport?: boolean;
	readonly providerOperationInstrumentation?: boolean;
	readonly runtimeIntegrityObserver?: boolean;
	readonly runtimeImplementation?: boolean;
}): readonly string[] {
	const archimancyImports = [
		"installApplicationTelemetryRuntimeResolver",
		...(options?.boundaryRunner ? ["runApplicationTelemetryBoundary"] : []),
		...(options?.carrierCapture ? ["captureApplicationTelemetryContext"] : []),
		...(options?.carrierTransport
			? ["applicationTelemetryCarrierHeaderName", "decodeApplicationTelemetryCarrier", "encodeApplicationTelemetryCarrier"]
			: []),
		...(options?.runtimeIntegrityObserver
			? ["observeApplicationRuntimeIntegrityEnvelope"]
			: []),
	];
	return [
		`import { ${archimancyImports.join(", ")} } from '@archimancy/archimancy/telemetry-runtime';`,
		...(options?.providerOperationInstrumentation
			? ["import { instrumentApplicationProviderOperation, withApplicationProviderBindings } from '@archimancy/archimancy/provider-telemetry-runtime';"]
			: []),
		...(options?.runtimeImplementation === false
			? []
			: ["import { createApplicationOpenTelemetryRuntime, startApplicationOpenTelemetryRuntime } from '@archimancy/runtime-otel';"]),
	];
}

export function generatedApplicationTelemetryRuntimeSource(options: {
	readonly application: string;
	readonly service: string;
}): string {
	return `const applicationTelemetryOptions = {
  application: process.env.ARCHIMANCY_APPLICATION_NAME ?? ${JSON.stringify(options.application)},
  environment: process.env.ARCHIMANCY_ENVIRONMENT_ID ?? 'default',
  target: process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? 'unknown',
  service: ${JSON.stringify(options.service)},
};
const applicationTelemetryEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const applicationTelemetrySignals = process.env.ARCHIMANCY_OTLP_SIGNALS
  ?.split(',')
  .map(value => value.trim())
  .filter(Boolean);
const applicationTelemetryHeaderName = process.env.ARCHIMANCY_OTLP_HEADER_NAME;
const applicationTelemetryHeaderValue = process.env.ARCHIMANCY_OTLP_HEADER_VALUE;
const applicationTelemetrySession = applicationTelemetryEndpoint
  ? await startApplicationOpenTelemetryRuntime({
      ...applicationTelemetryOptions,
      endpoint: applicationTelemetryEndpoint,
      ...(applicationTelemetrySignals ? { signals: applicationTelemetrySignals } : {}),
      ...(applicationTelemetryHeaderName && applicationTelemetryHeaderValue
        ? { headers: { [applicationTelemetryHeaderName]: applicationTelemetryHeaderValue } }
        : {}),
      ...(process.env.ARCHIMANCY_OTLP_CA_PEM ? { certificateAuthority: process.env.ARCHIMANCY_OTLP_CA_PEM } : {}),
      ...(process.env.ARCHIMANCY_OTLP_SERVER_NAME ? { serverName: process.env.ARCHIMANCY_OTLP_SERVER_NAME } : {}),
    })
  : undefined;
const applicationTelemetryRuntime = applicationTelemetrySession?.runtime
  ?? createApplicationOpenTelemetryRuntime(applicationTelemetryOptions);
const disposeApplicationTelemetryRuntime = installApplicationTelemetryRuntimeResolver(() => applicationTelemetryRuntime);
let applicationTelemetryRuntimeClosed = false;
async function closeApplicationTelemetryRuntime() {
  if (applicationTelemetryRuntimeClosed) return;
  applicationTelemetryRuntimeClosed = true;
  disposeApplicationTelemetryRuntime();
  await applicationTelemetrySession?.shutdown();
}`;
}
