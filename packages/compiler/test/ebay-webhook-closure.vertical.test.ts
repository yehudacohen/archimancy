// typecast-file-boundary: compiled provider module dynamic import and fetch test double restore runtime shapes after explicit guards.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

const ebayAppSource = `
import { Database as Databases, EventLog, IdentityProvider, TransactionalDatabase, app, privateProviderOperation } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ebayNotificationWebhookScheme, WebhookScheme } from '@archimancy/webhook-schemes';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-ebay-webhook', { namespace: 'neutral-ebay-webhook' });
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'neutral-ebay-webhook',
  subject: 'operator',
  audience: ['neutral-ebay-webhook'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
const receipts = pgTable('neutral_ebay_receipts', { id: text('id').primaryKey() });
const database = application.database.postgres('main', { schema: { receipts }, migrations: { path: './migrations' } });
application.model(receipts, { name: 'NeutralEbayReceipt', database });
const secret = (key: string) => ({ name: 'neutral-ebay-secrets', namespace: 'neutral-ebay-webhook', key });
const eventLog = EventLog.jetStream({
  name: 'events',
  namespace: 'neutral-ebay-webhook',
  provision: false,
  servers: ['nats://events.neutral-ebay-webhook.svc:4222'],
});
application.provide(EventLog, eventLog);
application.profile('cloud', (profile) => {
  profile.provide(TransactionalDatabase, Databases.postgres({
    name: 'neutral-ebay-webhook',
    clusterName: 'neutral-ebay-models',
    namespace: 'neutral-ebay-webhook',
    database: 'neutral_ebay_webhook',
  }));
  profile.provide(EventLog, eventLog);
  profile.provide(WebhookScheme.named('neutral-ebay'), ebayNotificationWebhookScheme({
    name: 'neutral-ebay',
    verificationToken: secret('verificationToken'),
    endpointUrl: secret('endpointUrl'),
    keyset: { appId: secret('appId'), certId: secret('certId') },
    environment: 'production',
  }));
});
const scheme = application.inject(WebhookScheme.named('neutral-ebay'));
const verify = privateProviderOperation(scheme, 'verify');
const authenticate = privateProviderOperation(scheme, 'authenticate');
export const ReceiveNotification = application.http('neutral-ebay-http', { maxRequestBodyBytes: 16_384 }).webhook(
  'receive-notification',
  '/webhooks/notification',
  {
    event: type({ notification: { notificationId: 'string' } }),
    output: type({ received: 'true' }),
    verification: { style: 'query', respond: (request) => verify(request) },
    authenticate: async (request) => ({ id: (await authenticate(request)).id }),
  },
  async () => ({ received: true }),
);
export const neutralEbayWebhook = application.composition;
`;

describe('compiled eBay webhook scheme closure capture', () => {
  it('captures module-level "hour" constant into compiled HTTP provider bundle and authenticates signed notifications without ReferenceError', async () => {
    const directory = await mkdtemp(join(process.cwd(), '.tmp-archimancy-ebay-closure-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_receipts.sql'), 'create table neutral_ebay_receipts (id text primary key);\n');
    const entrypoint = join(directory, 'entrypoint.ts');
    await writeFile(entrypoint, ebayAppSource);

    const discovery = await discoverApplicationGraphWithExports(entrypoint, 'neutralEbayWebhook', { profile: 'cloud' });
    expect(discovery.ok, discovery.ok ? undefined : discovery.error.message).toBe(true);
    if (!discovery.ok) return;

    const outDir = join(directory, 'out-http');
    const artifacts = await emitGeneratedApplicationHttpServers({
      graph: discovery.value.graph,
      entrypoint,
      outDir,
      executionTarget: 'kubernetes',
    });
    const artifact = artifacts.find((candidate) => candidate.serverId === 'server.neutral-ebay-http');
    if (!artifact) throw new Error('Expected compiled HTTP server artifact.');

    const serverDir = dirname(artifact.sourcePath);
    const files = await readdir(serverDir);
    const providerFile = files.find((file) => /^private-provider-.*\.generated\.ts$/u.test(file) || /^provider-.*\.generated\.ts$/u.test(file));
    const httpGenerated = await readFile(join(serverDir, 'http.generated.ts'), 'utf8');
    const candidateFiles = providerFile
      ? [await readFile(join(serverDir, providerFile), 'utf8')]
      : await Promise.all(
          files.filter((file) => file.endsWith('.generated.ts')).map((file) => readFile(join(serverDir, file), 'utf8')),
        );
    const combinedGenerated = [httpGenerated, ...candidateFiles].join('\n');
    // Confirm the module-level `hour` constant was captured alongside `keyIdPattern`.
    expect(combinedGenerated).toContain('keyIdPattern');
    expect(combinedGenerated).toMatch(/\bconst\s+hour\s*=\s*3_?600_?000\b/u);

    // Execute the compiled private-provider factory directly with a real ECDSA P-256 keypair and mocked OAuth/key fetch.
    const providerModules: string[] = [];
    for (const file of files) {
      if (!file.endsWith('.generated.ts') || file === 'http.generated.ts') continue;
      const content = await readFile(join(serverDir, file), 'utf8');
      if (content.includes('createEbayNotificationWebhookScheme')) {
        providerModules.push(join(serverDir, file));
      }
    }
    const providerModulePath = providerModules[0];
    if (!providerModulePath) {
      throw new Error(`Expected provider factory module in ${files.join(', ')}`);
    }

    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const keyId = 'key-neutral-01';
    const body = Buffer.from(JSON.stringify({
      metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION' },
      notification: { notificationId: 'notif-001', eventDate: '2026-12-01T00:00:00.000Z' },
    }));
    const signature = sign('sha1', body, privateKey).toString('base64');
    const signatureHeader = Buffer.from(JSON.stringify({
      alg: 'ECDSA',
      kid: keyId,
      signature,
      digest: 'SHA1',
    })).toString('base64');

    const originalFetch = globalThis.fetch;
    let keyFetches = 0;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/identity/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-neutral', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith(`/commerce/notification/v1/public_key/${keyId}`)) {
        keyFetches += 1;
        return new Response(JSON.stringify({ algorithm: 'ECDSA', digest: 'SHA1', key: publicPem }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    try {
      // static-import-exception: loads the compiled generated provider module emitted into the temporary test directory.
      const factoryModule = await import(pathToFileURL(providerModulePath).href) as {
        createConstructor?: (bindings?: Record<string, unknown>) => (args: {
          readonly parameters: { readonly kind: 'ebay-notification-v1'; readonly name: string; readonly environment: 'production' };
          readonly credentials: Readonly<Record<string, string>>;
        }) => {
          authenticate(request: { readonly headers: Readonly<Record<string, string>>; readonly body: Uint8Array }): Promise<{ readonly id: string }>;
        };
      };
      if (typeof factoryModule.createConstructor !== 'function') {
        throw new Error('Expected compiled provider module to export createConstructor.');
      }
      const construct = factoryModule.createConstructor({});
      const runtime = construct({
        parameters: { kind: 'ebay-notification-v1', name: 'neutral-ebay', environment: 'production' },
        credentials: {
          verificationToken: 'a'.repeat(32),
          endpointUrl: 'https://webhooks.example.test/notifications',
          appId: 'app-neutral',
          certId: 'cert-neutral',
        },
      });
      // First call fetches OAuth token + public key and caches for `hour` ms (must NOT throw ReferenceError: hour is not defined!).
      const first = await runtime.authenticate({ headers: { 'x-ebay-signature': signatureHeader }, body });
      expect(first.id).toBe('notif-001');
      expect(keyFetches).toBe(1);
      // Second call hits the positive cache populated using `hour` without refetching the key.
      const second = await runtime.authenticate({ headers: { 'x-ebay-signature': signatureHeader }, body });
      expect(second.id).toBe('notif-001');
      expect(keyFetches).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 120_000);
});
