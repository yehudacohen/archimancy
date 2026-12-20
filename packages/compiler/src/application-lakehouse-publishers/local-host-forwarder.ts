import type { ApplicationLakehousePublicationNode } from '@archimancy/core';
import { generatedAwaitHttpServerListenSource, generatedCloseServerSource, generatedHealthProbeServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSource, generatedSignalHandlersSource } from '../generated-worker-prelude.js';
import { generatedApplicationEventLogServersSource, generatedRivetEventLogTopologyOptionsSource } from '../application-event-log-runtime-source.js';
import { generatedApplicationTelemetryImports, generatedApplicationTelemetryRuntimeSource } from '../application-observability-runtime-source.js';
import type { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';

/** Generated Local transport only; the selected host owns dataset publication and query. */
export function localLakehouseHostForwarderSource(input: {
  readonly publication: ApplicationLakehousePublicationNode;
  readonly consumer: string;
  readonly endpointEnvironmentName: string;
  readonly readers: ReturnType<typeof createApplicationRequiredNativeEnvironment>;
  readonly observability: boolean;
  readonly application: string;
  readonly eventTransport?:
    | { readonly kind: 'broker' }
    | {
        readonly kind: 'rivet';
        readonly retentionSeconds: number;
        readonly shards?: number;
        readonly lanes?: readonly string[];
      };
}): string {
  const { publication, consumer, readers } = input;
  const rivet = input.eventTransport?.kind === 'rivet' ? input.eventTransport : undefined;
  if (!rivet) readers.read('ARCHIMANCY_NATS_SERVERS');
  return `
${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
${rivet
    ? "import { startRivetEventConsumer } from '@archimancy/runtime-rivet/event-consumer';"
    : "import { startJetStreamEventConsumer } from '@archimancy/runtime-nats/event-consumer';"}
${input.observability ? generatedApplicationTelemetryImports({ runtimeImplementation: true }).join('\n') : ''}
${generatedRequiredEnvSource}
const healthPortText = ${readers.read('ARCHIMANCY_HEALTH_PORT')};
const healthPort = Number(healthPortText);
if (!/^[0-9]+$/.test(healthPortText) || !Number.isSafeInteger(healthPort) || healthPort < 1 || healthPort > 65535) throw new Error('LOCAL_LAKEHOUSE_HEALTH_PORT_INVALID');
const endpoint = new URL(${readers.read(input.endpointEnvironmentName)});
if (!['http:', 'https:'].includes(endpoint.protocol) || !['127.0.0.1', '[::1]'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password) throw new Error('LOCAL_LAKEHOUSE_OWNER_ENDPOINT_INVALID');
const publicationUrl = new URL('/__archimancy/v1/internal/lakehouse/events', endpoint);
const secret = ${readers.read('ARCHIMANCY_INTERNAL_OPERATION_SECRET')};
const stopping = new AbortController();
async function publish(envelope) {
  // Native host policy: bound each transport attempt; broker retry owns retry semantics.
  const response = await fetch(publicationUrl, { method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify(envelope), signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(30000)]) });
  if (response.status !== 202) { await response.body?.cancel(); throw new Error('LOCAL_LAKEHOUSE_PUBLICATION_NOT_ACCEPTED'); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('LOCAL_LAKEHOUSE_PUBLICATION_RECEIPT_INVALID');
  const chunks = []; let bytes = 0;
  try {
    for (;;) { const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength; if (bytes > 65536) throw new Error('LOCAL_LAKEHOUSE_PUBLICATION_RECEIPT_INVALID'); chunks.push(next.value); }
  } catch (cause) { await reader.cancel().catch(() => undefined); throw cause; }
  finally { reader.releaseLock(); }
  let receipt; try { receipt = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('LOCAL_LAKEHOUSE_PUBLICATION_RECEIPT_INVALID'); }
  if (receipt?.accepted !== true || !Array.isArray(receipt.snapshots) || receipt.snapshots.length < 1
    || receipt.snapshots.some(id => typeof id !== 'string' || !id || id.length > 256)) throw new Error('LOCAL_LAKEHOUSE_PUBLICATION_RECEIPT_INVALID');
}
${input.observability ? generatedApplicationTelemetryRuntimeSource({ application: input.application, service: `lakehouse-publisher:${consumer}` }) : ''}
const runner = await (async () => { try { return ${rivet
    ? `await startRivetEventConsumer({
  endpoint: ${readers.read('ARCHIMANCY_RIVET_ENDPOINT')},
  namespace: ${readers.read('ARCHIMANCY_RIVET_NAMESPACE')},
  pool: ${readers.read('ARCHIMANCY_RIVET_EVENT_POOL')},
  stream: ${readers.read('ARCHIMANCY_RIVET_STREAM')},
  ...(process.env.ARCHIMANCY_RIVET_TOKEN ? { token: process.env.ARCHIMANCY_RIVET_TOKEN } : {}),
  consumer: ${JSON.stringify(consumer)},
  bindings: [{ bindingId: ${JSON.stringify(consumer)}, contract: ${JSON.stringify(publication.sourceContract)}, execute: publish }],
  retentionSeconds: ${JSON.stringify(rivet.retentionSeconds)},${generatedRivetEventLogTopologyOptionsSource(rivet, '  ')}
  logger: record => console.log(JSON.stringify(record)) })`
    : `await startJetStreamEventConsumer({ servers: ${generatedApplicationEventLogServersSource()},
  stream: ${readers.read('ARCHIMANCY_NATS_STREAM')}, consumer: ${JSON.stringify(consumer)},
  subjectPrefix: ${readers.read('ARCHIMANCY_NATS_SUBJECT_PREFIX')},
  bindings: [{ bindingId: ${JSON.stringify(consumer)}, contract: ${JSON.stringify(publication.sourceContract)}, execute: publish }],
  connectionName: ${JSON.stringify(`archimancy-${consumer}`)}, credentials: process.env.ARCHIMANCY_NATS_CREDENTIALS, inboxPrefix: process.env.ARCHIMANCY_NATS_INBOX_PREFIX, token: process.env.ARCHIMANCY_NATS_TOKEN, user: process.env.ARCHIMANCY_NATS_USER, pass: process.env.ARCHIMANCY_NATS_PASSWORD,
  logger: record => console.log(JSON.stringify(record)) })`}; } catch (cause) {
  ${input.observability ? "try { await closeApplicationTelemetryRuntime(); } catch (cleanup) { throw new AggregateError([cause, cleanup], 'Local lakehouse consumer startup and cleanup failed'); }" : ''}
  throw cause;
} })();
let ready = false, closing = false, drainPromise;
${generatedHealthProbeServerSource({
  serverVar: 'health',
  mode: 'ready-only',
  readyExpression: 'ready',
  bodyExpression: '{ ready }',
})}
function drain() {
  if (!drainPromise) drainPromise = (async () => {
    closing = true; ready = false; stopping.abort(new Error('LOCAL_LAKEHOUSE_PUBLICATION_STOPPING'));
    const failures = [];
    try { ${generatedCloseServerSource('health', { ignoreNotRunning: true, closeAllConnectionsImmediately: true })} } catch (cause) { failures.push(cause); }
    try { await runner.drain(); } catch (cause) { failures.push(cause); }
    ${input.observability ? 'try { await closeApplicationTelemetryRuntime(); } catch (cause) { failures.push(cause); }' : ''}
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Local lakehouse publisher shutdown failed');
  })(); return drainPromise;
}
${generatedSignalHandlersSource('drain')}
try { await ${generatedAwaitHttpServerListenSource({
  serverVar: 'health',
  portExpression: 'healthPort',
})};
if (!closing) ready = true;
void runner.closed.then(() => { ready = false; }, () => { ready = false; });
await runner.closed; } finally { await drain(); }
`;
}
