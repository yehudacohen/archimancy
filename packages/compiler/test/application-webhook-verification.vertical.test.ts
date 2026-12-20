import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { emitApplicationDeploymentGraph } from '../src/application-deployment-graph.js';
import { compileTypeKroComposition, discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const directories: string[] = [];
afterAll(async () => { await Promise.all(directories.map(directory => rm(directory, { recursive: true, force: true }))); });

const entry = `
import { Database as Databases, EventLog, IdentityProvider, TransactionalDatabase, app, privateProviderOperation } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { hmacWebhookScheme, WebhookScheme } from '@archimancy/webhook-schemes';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('webhook-verification', { namespace: 'webhook-verification' });
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'webhook-verification', subject: 'operator', audience: ['webhook-verification'],
  catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
}));
const receipts = pgTable('webhook_receipts', { id: text('id').primaryKey() });
const database = application.database.postgres('main', { schema: { receipts }, migrations: { path: './migrations' } });
application.model(receipts, { name: 'WebhookReceipt', database });
const secret = key => ({ name: 'neutral-events', namespace: 'webhook-verification', key });
const eventLog = EventLog.jetStream({ name: 'events', namespace: 'webhook-verification', provision: false,
  servers: ['nats://events.webhook-verification.svc:4222'] });
application.provide(EventLog, eventLog);
application.profile('cloud', profile => {
  profile.provide(TransactionalDatabase, Databases.postgres({ name: 'webhook-verification', clusterName: 'webhook-verification-models',
    namespace: 'webhook-verification', database: 'webhook_verification' }));
  profile.provide(EventLog, eventLog);
  profile.provide(WebhookScheme.named('neutral-events'), hmacWebhookScheme({
    name: 'neutral-events',
    secret: secret('signingSecret'),
    signature: { header: 'x-neutral-signature', algorithm: 'sha256', encoding: 'hex', prefix: 'sha256=' },
    deliveryId: { header: 'x-neutral-delivery' },
    verification: { kind: 'query-echo', challenge: 'challenge', verifyToken: { parameter: 'token', secret: secret('verifyToken') } },
  }));
});
const events = application.inject(WebhookScheme.named('neutral-events'));
const verifyEvent = privateProviderOperation(events, 'verify');
const authenticateEvent = privateProviderOperation(events, 'authenticate');
export const ReceiveNeutralEvent = application.http('neutral-webhooks', { maxRequestBodyBytes: 16384 }).webhook('receive-neutral-event', '/webhooks/neutral', {
  event: type({ id: 'string' }),
  output: type({ received: 'true' }),
  verification: { style: 'query', respond: request => verifyEvent(request) },
  authenticate: async request => ({ id: (await authenticateEvent(request)).id }),
}, async () => ({ received: true }));
export const webhookVerification = application.composition;
`;

/**
 * Ownership verification and a secret-bearing signature scheme compile into
 * the one typed HTTP workload: the same route answers GET verification, the
 * scheme's Secret keys reach only that workload, and the Kubernetes
 * deployment graph places every execution.
 */
it('compiles webhook verification with scheme secrets into the placed typed HTTP workload', async () => {
  const directory = await mkdtemp(join(process.cwd(), '.tmp-archimancy-webhook-verification-'));
  directories.push(directory);
  await mkdir(join(directory, 'migrations'));
  await writeFile(join(directory, 'migrations', '0000_webhook_receipts.sql'), 'create table webhook_receipts (id text primary key);\n');
  const entrypoint = join(directory, 'entrypoint.ts');
  await writeFile(entrypoint, entry);
  const result = await compileTypeKroComposition({
    entrypoint, compositionName: 'webhookVerification', outDir: join(directory, 'dist'), profile: 'cloud',
    runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
    portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
      allowNetworkAccess: false, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
  });
  expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
  if (!result.ok) return;
  const artifact = result.value.artifacts.httpArtifacts.find(candidate => candidate.serverId === 'server.neutral-webhooks');
  if (!artifact) throw new Error('Expected the typed HTTP worker.');
  expect(result.value.artifacts.httpArtifacts).toHaveLength(1);
  const generated = await readdir(dirname(artifact.sourcePath));
  const verifierFile = generated.find(file => /^webhook-verify-\d+\.generated\.ts$/u.test(file));
  if (!verifierFile) throw new Error(`Expected a generated verifier: ${generated.join(', ')}`);
  const verifier = await readFile(join(dirname(artifact.sourcePath), verifierFile), 'utf8');
  expect(verifier).toContain('export function createVerifier(__archimancyBindings = {})');
  expect(verifier).toMatch(/const verifyEvent = __archimancyBindings\["verifyEvent"\]/u);
  const server = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
  expect(server).toContain('verificationStyle: "query"');
  expect(server).toContain("candidate.route.verificationStyle === 'query'");
  expect(server).toContain('route.createVerifier(route.bindings)');
  expect(server).toContain('applicationWebhookVerificationResponse(answer)');
  // The scheme's Secret reaches the typed HTTP workload by reference only.
  const deployment = JSON.stringify(artifact.resources.find(resource => resource.kind === 'Deployment'));
  expect(deployment).toContain('neutral-events');

  const discovery = await discoverApplicationGraphWithExports(entrypoint, 'webhookVerification', { profile: 'cloud' });
  if (!discovery.ok) throw new Error(discovery.error.message);
  const sourceGraphDigest = discovery.value.sourceBundleDigest;
  if (!sourceGraphDigest) throw new Error('Missing the discovery source digest.');
  const deployed = await emitApplicationDeploymentGraph({
    bundlePath: join(directory, 'dist', 'typekro', 'typekro-composition.json'), outputDirectory: join(directory, 'dist', 'typekro'), projectRoot: resolve('.'),
    graph: discovery.value.graph, sourceGraphDigest, compilerVersion: '0.1.0',
    context: 'neutral-kubernetes', controlPlaneNamespace: 'neutral-control', instance: 'neutral-webhooks',
    profile: 'cloud', strategy: 'direct', installationSpec: {},
  });
  const placed = deployed.graph.nodes.find(node => node.kind === 'artifact' && node.source.semanticNodeId === 'server.neutral-webhooks');
  expect(placed?.kind).toBe('artifact');
}, 240_000);
