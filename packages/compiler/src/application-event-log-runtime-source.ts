import type { ApplicationGraph } from '@archimancy/core';

export type ApplicationRuntimeExecutionTarget =
  | 'kubernetes'
  | 'local'
  | 'aws-local'
  | 'aws';

type ApplicationProviderGraphNode = Extract<ApplicationGraph['nodes'][number], { readonly kind: 'provider' }>;

/**
 * The selected EventLog's own transport. A broker (JetStream, or Kinesis on
 * AWS targets) follows the execution target; `EventLog.rivet(...)` is chosen
 * by the graph and joins the engine of the selected ActorRuntime.rivet.
 */
export type ApplicationEventLogTransportSelection =
  | { readonly kind: 'broker' }
  | {
      readonly kind: 'rivet';
      readonly retentionSeconds: number;
      readonly shards?: number;
      readonly lanes?: readonly string[];
      readonly drainLegacyStream?: boolean;
    };

export function applicationEventLogTransportSelection(provider: ApplicationProviderGraphNode | undefined): ApplicationEventLogTransportSelection {
  if (provider?.implementation !== 'rivet-event-log') return { kind: 'broker' };
  const retentionSeconds = provider.config?.retentionSeconds;
  if (typeof retentionSeconds !== 'number' || !Number.isSafeInteger(retentionSeconds) || retentionSeconds < 60) {
    throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet without a valid retention.`);
  }
  const rawShards = provider.config?.shards;
  if (rawShards !== undefined && (typeof rawShards !== 'number' || !Number.isSafeInteger(rawShards) || rawShards < 1 || rawShards > 64)) {
    throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet with invalid shards ${JSON.stringify(rawShards)} (expected 1..64).`);
  }
  const rawLanes = provider.config?.lanes;
  let lanes: readonly string[] | undefined;
  if (rawLanes !== undefined) {
    if (!Array.isArray(rawLanes) || rawLanes.length === 0) {
      throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet with invalid lanes (expected a non-empty array).`);
    }
    const seen = new Set<string>();
    const validated: string[] = [];
    for (const lane of rawLanes) {
      if (typeof lane !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(lane)) {
        throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet with invalid lane ${JSON.stringify(lane)}.`);
      }
      if (seen.has(lane)) {
        throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet with duplicate lane ${JSON.stringify(lane)}.`);
      }
      seen.add(lane);
      validated.push(lane);
    }
    lanes = Object.freeze(validated);
  }
  const rawDrainLegacyStream = provider.config?.drainLegacyStream;
  if (rawDrainLegacyStream !== undefined && typeof rawDrainLegacyStream !== 'boolean') {
    throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet with invalid drainLegacyStream (expected boolean).`);
  }
  return {
    kind: 'rivet',
    retentionSeconds,
    ...(rawShards !== undefined ? { shards: rawShards } : {}),
    ...(lanes !== undefined ? { lanes } : {}),
    ...(rawDrainLegacyStream === true ? { drainLegacyStream: true } : {}),
  };
}

/** Emits optional Rivet `shards` and `lanes` properties only when declared so default single-shard output stays unchanged. */
export function generatedRivetEventLogTopologyOptionsSource(
  transport: { readonly shards?: number; readonly lanes?: readonly string[]; readonly drainLegacyStream?: boolean },
  indent = '  ',
): string {
  const lines: string[] = [];
  if (transport.shards !== undefined) lines.push(`${indent}shards: ${JSON.stringify(transport.shards)},`);
  if (transport.lanes !== undefined) lines.push(`${indent}lanes: ${JSON.stringify(transport.lanes)},`);
  if (transport.drainLegacyStream === true) lines.push(`${indent}drainLegacyStream: true,`);
  return lines.length > 0 ? `\n${lines.join('\n')}` : '';
}

/** Workload environment of a selected Rivet EventLog; the engine connection is the ActorRuntime.rivet's. */
export function applicationRivetEventLogEnvironment(provider: ApplicationProviderGraphNode): readonly { readonly name: string; readonly value: string }[] {
  const stream = provider.config?.stream, pool = provider.config?.pool;
  if (typeof stream !== 'string' || typeof pool !== 'string') throw new Error(`EventLog provider ${provider.id} selects EventLog.rivet without a stream and pool.`);
  const shards = provider.config?.shards;
  const lanes = provider.config?.lanes;
  const drainLegacyStream = provider.config?.drainLegacyStream;
  const retentionSeconds = provider.config?.retentionSeconds;
  return [
    { name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' },
    { name: 'ARCHIMANCY_RIVET_STREAM', value: stream },
    { name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: pool },
    ...(typeof shards === 'number' ? [{ name: 'ARCHIMANCY_RIVET_EVENT_SHARDS', value: String(shards) }] : []),
    ...(Array.isArray(lanes) && lanes.length > 0 ? [{ name: 'ARCHIMANCY_RIVET_EVENT_LANES', value: JSON.stringify(lanes) }] : []),
    ...(drainLegacyStream === true ? [{ name: 'ARCHIMANCY_RIVET_EVENT_DRAIN_LEGACY', value: 'true' }] : []),
    ...(typeof retentionSeconds === 'number' && Number.isSafeInteger(retentionSeconds) && retentionSeconds >= 60 && retentionSeconds !== 604_800
      ? [{ name: 'ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS', value: String(retentionSeconds) }]
      : []),
  ];
}

/** Compiler-private connection options of a generated Rivet event-log client. */
export function generatedRivetEventLogConnectionSource(): string {
  return `endpoint: requiredEnv('ARCHIMANCY_RIVET_ENDPOINT'),
  namespace: requiredEnv('ARCHIMANCY_RIVET_NAMESPACE'),
  pool: requiredEnv('ARCHIMANCY_RIVET_EVENT_POOL'),
  stream: requiredEnv('ARCHIMANCY_RIVET_STREAM'),
  ...(process.env.ARCHIMANCY_RIVET_TOKEN ? { token: process.env.ARCHIMANCY_RIVET_TOKEN } : {})`;
}

export interface GeneratedApplicationEventLogPublisherSource {
  readonly importSource: string;
  readonly declarationSource: string;
}

/**
 * Emits one target-native event-log implementation into a generated runtime.
 *
 * The semantic graph remains provider-neutral, while the physical artifact is
 * deliberately target-specific. This prevents a Kubernetes image from
 * carrying the AWS SDK (and an AWS image from carrying JetStream) merely to
 * preserve a runtime choice that deployment planning has already made.
 */
export function generatedApplicationEventLogPublisherSource(options: {
  readonly executionTarget: ApplicationRuntimeExecutionTarget;
  readonly variableName: string;
  readonly connectionName: string;
  readonly transport?: ApplicationEventLogTransportSelection;
}): GeneratedApplicationEventLogPublisherSource {
  if (options.transport?.kind === 'rivet') {
    // Local hosts the event log in the process; a cluster workload is a client of the shared engine.
    const mode = options.executionTarget === 'local' ? 'host' : 'client';
    return {
      importSource: "import { createRivetEventLog } from '@archimancy/runtime-rivet/event-log';",
      declarationSource: `const ${options.variableName} = createRivetEventLog({
  ${generatedRivetEventLogConnectionSource()},
  mode: ${JSON.stringify(mode)},
  retentionSeconds: ${JSON.stringify(options.transport.retentionSeconds)},${generatedRivetEventLogTopologyOptionsSource(options.transport, '  ')}
});`,
    };
  }
  if (options.executionTarget === 'aws' || options.executionTarget === 'aws-local') {
    return {
      importSource:
        "import { createKinesisEventLog } from '@archimancy/runtime-aws/kinesis';",
      declarationSource: `const ${options.variableName} = createKinesisEventLog({
  streamName: requiredEnv('ARCHIMANCY_KINESIS_STREAM'),
  checkpointTable: process.env.ARCHIMANCY_KINESIS_CHECKPOINT_TABLE,
  region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION,
  endpoint: process.env.ARCHIMANCY_AWS_ENDPOINT,
});`,
    };
  }
  return {
    importSource:
      "import { createJetStreamEventLog } from '@archimancy/runtime-nats/event-log';",
    declarationSource: `const ${options.variableName} = createJetStreamEventLog({
  servers: ${generatedApplicationEventLogServersSource()},
  stream: requiredEnv('ARCHIMANCY_NATS_STREAM'),
  subjectPrefix: requiredEnv('ARCHIMANCY_NATS_SUBJECT_PREFIX'),
  connectionName: ${JSON.stringify(options.connectionName)},
  credentials: process.env.ARCHIMANCY_NATS_CREDENTIALS, inboxPrefix: process.env.ARCHIMANCY_NATS_INBOX_PREFIX, token: process.env.ARCHIMANCY_NATS_TOKEN,
  user: process.env.ARCHIMANCY_NATS_USER,
  pass: process.env.ARCHIMANCY_NATS_PASSWORD,
  ...(process.env.ARCHIMANCY_NATS_STREAM_ENSURE ? { ensureStream: { replicas: Number(process.env.ARCHIMANCY_NATS_STREAM_REPLICAS ?? 1) } } : {}),
});`,
  };
}

/** Compiler-private expression shared by generated publishers and processors. */
export function generatedApplicationEventLogServersSource(): string {
  return `(() => {
    let value;
    try { value = JSON.parse(requiredEnv('ARCHIMANCY_NATS_SERVERS')); }
    catch (cause) { throw new Error('ARCHIMANCY_NATS_SERVERS must be a JSON array of non-empty URLs.', { cause }); }
    if (!Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== 'string' || entry.trim().length === 0 || entry.includes('\${') || entry.includes('__KUBERNETES_REF___'))) throw new Error('ARCHIMANCY_NATS_SERVERS must be a JSON array of non-empty URLs.');
    return value;
  })()`;
}
