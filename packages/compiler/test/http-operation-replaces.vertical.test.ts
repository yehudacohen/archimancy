// typecast-file-boundary: negative tests intentionally pass malformed replaces metadata across typed overloads.
import { app, applicationGraphFor, config, type } from '@archimancy/archimancy';
import { compareApplicationOperationCatalogs } from '@archimancy/operations';
import { describe, expect, test } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';

function compileGraphCatalog(application: { readonly composition: Parameters<typeof applicationGraphFor>[0] }, revision: string) {
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Application graph missing');
  return compileApplicationOperationCatalog(graph, { revision, requireClassified: false });
}

describe('HTTP route operation.replaces end-to-end catalog compatibility', () => {
  test('wires replaces across post, postPublic, and webhook routes into ApplicationOperationDescriptor and satisfies catalog compatibility', () => {
    const publicInvocation = () => ({
      enabled: true as const,
      origin: config.env.url('NEUTRAL_PUBLIC_ORIGIN'),
      allowLoopbackHttp: false as const,
      maximumLifetimeMs: 60_000,
      budgets: {
        operation: { maximumRequests: 60, windowMs: 60_000, maximumConcurrent: 10 },
        application: { maximumRequests: 120, windowMs: 60_000, maximumConcurrent: 20 },
      },
      replay: {
        maximumOriginals: 1_000,
        retentionMs: 120_000,
        maximumResultBytes: 16_384,
      },
    });

    // Revision 1: routes live on legacy-api server.
    const appV1 = app('neutral-replaces-demo');
    const legacyServer = appV1.http('legacy-api');
    legacyServer.post(
      'submitOrder',
      '/orders/submit',
      { input: type({ orderId: 'string' }), output: type({ accepted: 'boolean' }) },
      async () => ({ accepted: true }),
    );
    legacyServer.postPublic(
      'publicQuote',
      '/public/quote',
      {
        input: type({ sku: 'string' }),
        output: type({ priceCents: 'number.integer' }),
        publicInvocation: publicInvocation(),
      },
      async () => ({ priceCents: 1200 }),
    );
    legacyServer.webhook(
      'providerHook',
      '/webhooks/provider',
      {
        event: type({ id: 'string', kind: 'string' }),
        output: type({ received: 'boolean' }),
        authenticate: async () => ({ id: 'evt-1', kind: 'ping' }),
      },
      async () => ({ received: true }),
    );
    const catalogV1 = compileGraphCatalog(appV1, 'rev-1');

    // Revision 2: routes consolidated onto unified-api declaring compatible replacements.
    const appV2 = app('neutral-replaces-demo');
    const unifiedServer = appV2.http('unified-api');
    unifiedServer.post(
      'submitOrder',
      '/orders/submit',
      {
        input: type({ orderId: 'string' }),
        output: type({ accepted: 'boolean' }),
        replaces: {
          operationId: 'archimancy://http/legacy-api/operations/submitOrder',
          compatible: true,
          migration: 'consolidated-http-surface',
        },
      },
      async () => ({ accepted: true }),
    );
    unifiedServer.postPublic(
      'publicQuote',
      '/public/quote',
      {
        input: type({ sku: 'string' }),
        output: type({ priceCents: 'number.integer' }),
        publicInvocation: publicInvocation(),
        replaces: {
          operationId: 'archimancy://http/legacy-api/operations/publicQuote',
          compatible: true,
        },
      },
      async () => ({ priceCents: 1200 }),
    );
    unifiedServer.webhook(
      'providerHook',
      '/webhooks/provider',
      {
        event: type({ id: 'string', kind: 'string' }),
        output: type({ received: 'boolean' }),
        authenticate: async () => ({ id: 'evt-1', kind: 'ping' }),
        replaces: {
          operationId: 'archimancy://http/legacy-api/operations/providerHook',
          compatible: true,
        },
      },
      async () => ({ received: true }),
    );
    const catalogV2 = compileGraphCatalog(appV2, 'rev-2');

    expect(catalogV2.operations.find((op) => op.id === 'archimancy://http/unified-api/operations/submitOrder')?.replaces).toEqual({
      operationId: 'archimancy://http/legacy-api/operations/submitOrder',
      compatible: true,
      migration: 'consolidated-http-surface',
    });
    expect(catalogV2.operations.find((op) => op.id === 'archimancy://http/unified-api/operations/publicQuote')?.replaces).toEqual({
      operationId: 'archimancy://http/legacy-api/operations/publicQuote',
      compatible: true,
    });
    expect(catalogV2.operations.find((op) => op.id === 'archimancy://http/unified-api/operations/providerHook')?.replaces).toEqual({
      operationId: 'archimancy://http/legacy-api/operations/providerHook',
      compatible: true,
    });

    const report = compareApplicationOperationCatalogs(catalogV1, catalogV2, {
      grantIds: ['grant-1'],
      operationIdsByReference: {
        'grant:grant-1': ['archimancy://http/legacy-api/operations/submitOrder'],
      },
    });
    expect(report.compatible).toBe(true);
    expect(report.blockingGrantIds).toEqual([]);
    expect(report.changes.filter((change) => change.kind === 'replaced')).toHaveLength(3);
    expect(report.changes.filter((change) => change.kind === 'removed')).toEqual([]);
  });

  test('fails closed at authoring time when replaces metadata is malformed', () => {
    const application = app('neutral-replaces-invalid');
    const server = application.http('api');
    expect(() => server.post(
      'badId',
      '/bad-id',
      {
        input: type({ id: 'string' }),
        output: type({ ok: 'boolean' }),
        replaces: { operationId: 'not-canonical' as never, compatible: true },
      },
      async () => ({ ok: true }),
    )).toThrow(/canonical archimancy:\/\/ operation identity/u);

    expect(() => server.post(
      'badCompatible',
      '/bad-compatible',
      {
        input: type({ id: 'string' }),
        output: type({ ok: 'boolean' }),
        replaces: { operationId: 'archimancy://http/old/operations/x', compatible: 'yes' as never },
      },
      async () => ({ ok: true }),
    )).toThrow(/compatible must be a boolean/u);
  });
});
