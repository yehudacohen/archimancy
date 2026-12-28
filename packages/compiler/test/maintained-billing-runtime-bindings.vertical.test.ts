import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  instrumentApplicationProviderOperation,
  withApplicationProviderBindings,
} from '@archimancy/archimancy/provider-telemetry-runtime';
import { withApplicationNativeModelReadClients } from '@archimancy/archimancy/stream-worker-runtime';
import { installApplicationOperationRuntimeResolver } from '@archimancy/client';
import { validateApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

type UnknownRecord = Record<string, unknown>;
type RouteFactory = (bindings?: UnknownRecord) => (input: UnknownRecord, context?: UnknownRecord) => Promise<unknown>;

function readExportedFactory(moduleValue: UnknownRecord, name: string): RouteFactory {
  const value = moduleValue[name];
  if (typeof value !== 'function') {
    throw new Error(`Expected generated module to export function ${name}.`);
  }
  // typecast: verified function export from the freshly emitted route factory module.
  return value as RouteFactory;
}

describe('maintained billing module compiled private-provider bindings', () => {
  it('emits and executes all five billing operations through bound runtime operations and fails closed when unbound', async () => {
    const entrypoint = join(process.cwd(), 'packages/compiler/test/fixtures/maintained-billing-private-http.ts');
    const discovered = await discoverApplicationGraphWithExports(
      entrypoint,
      'maintainedBillingApplication',
      { profile: 'local' },
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const graph = discovered.value.graph;
    expect(validateApplicationGraph(graph)).toEqual([]);

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-maintained-billing-http-'));
    const recordedOperations: Array<{ readonly id: string; readonly input: unknown }> = [];
    const uninstallOperationRuntime = installApplicationOperationRuntimeResolver(() => ({
      async execute(contract, input) {
        recordedOperations.push({ id: contract.id, input });
        // typecast: neutral runtime mock satisfies the command execution contract return type.
        return { id: `${contract.id}:created`, value: input } as never;
      },
    }));

    try {
      const [artifact] = await emitGeneratedApplicationHttpServers({
        graph,
        outDir,
        entrypoint,
        executionTarget: 'local',
      });
      if (!artifact) throw new Error('Expected generated HTTP server artifact.');
      const artifactDir = dirname(artifact.sourcePath);
      const httpSource = await readFile(join(artifactDir, 'http.generated.ts'), 'utf8');

      // 1. Verify the compiled HTTP server imports and invokes withApplicationProviderBindings
      // and instruments private provider operations so maintained module closures can resolve them.
      expect(httpSource).toContain('instrumentApplicationProviderOperation');
      expect(httpSource).toContain('withApplicationProviderBindings');
      expect(httpSource).toContain('withApplicationProviderBindings(route.bindings, () => route.createAuthenticator(route.bindings)');
      expect(httpSource).toContain('withApplicationProviderBindings(route.bindings, () => handler(requestValue, context)');
      expect(httpSource).toContain('"interface":"PaymentProvider"');
      expect(httpSource).toContain('"member":"startCheckout"');
      expect(httpSource).toContain('"member":"openPortal"');
      expect(httpSource).toContain('"member":"verifyWebhook"');
      expect(httpSource).toContain('"member":"syncCatalog"');
      expect(httpSource).toContain('"member":"cancelSubscription"');
      expect(httpSource).toContain('"member":"identity"');

      // 2. Verify globalThis-keyed AsyncLocalStorage is shared across chunks.
      const bindingsScope = Reflect.get(globalThis, Symbol.for('Archimancy.ApplicationProviderBindingsScope'));
      expect(bindingsScope).toBeInstanceOf(AsyncLocalStorage);

      // 3. Locate route indices from the generated server source.
      const server = graph.nodes.find((node) => node.kind === 'server' && node.name === 'billing');
      if (!server || server.kind !== 'server') throw new Error('Missing billing HTTP server node.');
      const indexOfRoute = (path: string): number => {
        const index = server.routes.findIndex((route) => route.path === path);
        if (index < 0) throw new Error(`Missing route ${path}.`);
        return index;
      };
      const checkoutIndex = indexOfRoute('/billing/checkout');
      const portalIndex = indexOfRoute('/billing/portal');
      const webhookIndex = indexOfRoute('/webhooks/payments');
      const wrappedWebhookIndex = indexOfRoute('/webhooks/payments-wrapped');
      const syncIndex = indexOfRoute('/billing/sync-catalog');
      const cancelIndex = indexOfRoute('/billing/cancel');

      const loadGenerated = async (file: string, exportName: string): Promise<RouteFactory> => {
        const moduleUrl = pathToFileURL(join(artifactDir, file)).href;
        // static-import-exception: loads freshly emitted temporary route modules created by this test.
        const loaded: unknown = await import(moduleUrl);
        if (!loaded || typeof loaded !== 'object') {
          throw new Error(`Expected generated module ${file} to resolve to an object.`);
        }
        return readExportedFactory(Object.fromEntries(Object.entries(loaded)), exportName);
      };

      const createCheckout = await loadGenerated(`route-${checkoutIndex}.generated.ts`, 'createHandler');
      const createPortal = await loadGenerated(`route-${portalIndex}.generated.ts`, 'createHandler');
      const createWebhookAuth = await loadGenerated(`webhook-authenticate-${webhookIndex}.generated.ts`, 'createAuthenticator');
      const createWrappedWebhookAuth = await loadGenerated(`webhook-authenticate-${wrappedWebhookIndex}.generated.ts`, 'createAuthenticator');
      const createWebhookHandler = await loadGenerated(`route-${webhookIndex}.generated.ts`, 'createHandler');
      const createSync = await loadGenerated(`route-${syncIndex}.generated.ts`, 'createHandler');
      const createCancel = await loadGenerated(`route-${cancelIndex}.generated.ts`, 'createHandler');

      const paymentNode = graph.nodes.find(
        (node) => node.kind === 'provider' && node.interface === 'PaymentProvider',
      );
      if (!paymentNode) throw new Error('Missing PaymentProvider graph node.');
      const resolvedNodeId = paymentNode.id;

      const makeProviderBindings = (tag: string, calls: string[]) => {
        const wrap = (member: string, fn: CallableFunction) =>
          instrumentApplicationProviderOperation(
            { interface: 'PaymentProvider', nodeId: resolvedNodeId, member },
            fn,
          );
        return {
          paymentProviderIdentity: wrap('identity', async () => {
            calls.push(`${tag}:identity`);
            return `mock-${tag}`;
          }),
          payments: {
            startCheckout: wrap('startCheckout', async (input: UnknownRecord) => {
              calls.push(`${tag}:startCheckout`);
              return {
                provider: `mock-${tag}`,
                providerCustomerId: `cus_${tag}_1`,
                providerCheckoutId: `chk_${tag}_1`,
                mode: 'test',
                url: `https://checkout.example.test/${tag}/${String(input.plan)}`,
              };
            }),
            openPortal: wrap('openPortal', async (input: UnknownRecord) => {
              calls.push(`${tag}:openPortal`);
              return {
                provider: `mock-${tag}`,
                mode: 'test',
                url: `https://portal.example.test/${tag}/${String(input.providerCustomerId)}`,
              };
            }),
            verifyWebhook: wrap('verifyWebhook', async () => {
              calls.push(`${tag}:verifyWebhook`);
              return {
                provider: `mock-${tag}`,
                id: `evt_${tag}_1`,
                customerId: `cus_${tag}_1`,
                subscriptionId: `sub_${tag}_1`,
                principalScope: 'account:1',
                plan: 'pro',
                status: 'active',
                occurredAt: '2026-12-28T00:00:00.000Z',
                periodStart: '2026-12-28T00:00:00.000Z',
                periodEnd: '2027-01-28T00:00:00.000Z',
                rawType: 'customer.subscription.updated',
              };
            }),
            syncCatalog: wrap('syncCatalog', async () => {
              calls.push(`${tag}:syncCatalog`);
              return [{ kind: 'noop', key: `mock-${tag}` }];
            }),
            cancelSubscription: wrap('cancelSubscription', async (input: UnknownRecord) => {
              calls.push(`${tag}:cancelSubscription`);
              return {
                provider: `mock-${tag}`,
                providerSubscriptionId: String(input.providerSubscriptionId),
                cancelled: true,
                effectiveAt: '2027-01-28T00:00:00.000Z',
              };
            }),
          },
        };
      };

      const makeReadClients = (
        customerRows: readonly UnknownRecord[],
        subscriptionRows: readonly UnknownRecord[] = [],
      ) => ({
        BillingCustomer: {
          async query() {
            return { items: customerRows.map((spec) => ({ ref: { id: spec.id }, spec, status: {} })) };
          },
          async get(id: unknown) {
            const spec = customerRows.find((value) => value.id === id);
            return spec ? { ref: { id: spec.id }, spec, status: {} } : undefined;
          },
        },
        Subscription: {
          async query() {
            return { items: subscriptionRows.map((spec) => ({ ref: { id: spec.id }, spec, status: {} })) };
          },
          async get(id: unknown) {
            const spec = subscriptionRows.find((value) => value.id === id);
            return spec ? { ref: { id: spec.id }, spec, status: {} } : undefined;
          },
        },
      });

      const callsA: string[] = [];
      const bindingsA = makeProviderBindings('a', callsA);
      const readClientsA = makeReadClients([]);
      const routeContext = {
        trustedContext: { principalScope: 'account:1' },
        idempotencyKey: 'idem-1',
      };

      // Execute all 5 compiled handlers end-to-end with bound provider + model runtime scopes.
      const checkoutResult = await withApplicationNativeModelReadClients(
        readClientsA as never, // typecast: lightweight mock implements the read methods exercised by Billing.
        () => withApplicationProviderBindings(bindingsA, () =>
          createCheckout(bindingsA)({
            input: { intentId: 'intent-checkout-1', plan: 'neutral_pro_base_month_usd_1500', returnTo: '/account' },
          }, routeContext)),
      );
      expect(checkoutResult).toMatchObject({
        provider: 'mock-a',
        url: 'https://checkout.example.test/a/pro',
      });
      expect(callsA).toEqual(['a:identity', 'a:startCheckout']);
      expect(recordedOperations.some((op) => op.id.includes('BillingCustomer'))).toBe(true);

      const portalReadClients = makeReadClients([
        {
          id: 'cus_a_1',
          principalScope: 'account:1',
          provider: 'mock-a',
          providerCustomerId: 'cus_a_1',
        },
      ]);
      const portalResult = await withApplicationNativeModelReadClients(
        portalReadClients as never, // typecast: lightweight mock implements the read methods exercised by Billing.
        () => withApplicationProviderBindings(bindingsA, () =>
          createPortal(bindingsA)({
            input: { intentId: 'intent-portal-1', returnTo: '/account' },
          }, routeContext)),
      );
      expect(portalResult).toEqual({
        kind: 'portal',
        provider: 'mock-a',
        mode: 'test',
        url: 'https://portal.example.test/a/cus_a_1',
      });
      expect(callsA).toEqual(['a:identity', 'a:startCheckout', 'a:identity', 'a:openPortal']);

      const verifiedEvent = await withApplicationProviderBindings(bindingsA, () =>
        createWebhookAuth(bindingsA)({
          body: new Uint8Array(),
          headers: {},
          signal: new AbortController().signal,
        }));
      expect(verifiedEvent).toMatchObject({ provider: 'mock-a', id: 'evt_a_1' });
      expect(callsA).toContain('a:verifyWebhook');

      const wrappedVerifiedEvent = await withApplicationProviderBindings(bindingsA, () =>
        createWrappedWebhookAuth(bindingsA)({
          body: new Uint8Array(),
          headers: {},
          signal: new AbortController().signal,
        }));
      expect(wrappedVerifiedEvent).toMatchObject({ provider: 'mock-a', id: 'evt_a_1' });

      if (!verifiedEvent || typeof verifiedEvent !== 'object' || Array.isArray(verifiedEvent)) {
        throw new Error('Expected verified webhook event object.');
      }
      const verifiedEventInput = Object.fromEntries(Object.entries(verifiedEvent));
      const recordResult = await withApplicationProviderBindings(bindingsA, () =>
        createWebhookHandler(bindingsA)({
          input: verifiedEventInput,
        }, routeContext));
      expect(recordResult).toEqual({ received: true, eventId: 'evt_a_1' });
      expect(recordedOperations.some((op) => op.id.includes('PaymentEvent'))).toBe(true);

      const syncResult = await withApplicationProviderBindings(bindingsA, () =>
        createSync(bindingsA)({
          input: { mode: 'plan' },
        }, routeContext));
      expect(syncResult).toEqual([{ kind: 'noop', key: 'mock-a' }]);
      expect(callsA).toContain('a:syncCatalog');

      const cancelReadClients = makeReadClients([], [
        {
          id: 'sub_a_1',
          principalScope: 'account:1',
          provider: 'mock-a',
          providerCustomerId: 'cus_a_1',
          providerSubscriptionId: 'sub_a_1',
        },
      ]);
      const cancelResult = await withApplicationNativeModelReadClients(
        cancelReadClients as never, // typecast: lightweight mock implements the read methods exercised by Billing.
        () => withApplicationProviderBindings(bindingsA, () =>
          createCancel(bindingsA)({
            input: { intentId: 'intent-cancel-1', timing: 'periodEnd' },
          }, routeContext)),
      );
      expect(cancelResult).toEqual({
        provider: 'mock-a',
        providerSubscriptionId: 'sub_a_1',
        cancelled: true,
        effectiveAt: '2027-01-28T00:00:00.000Z',
      });
      expect(callsA).toContain('a:cancelSubscription');

      // 4. Fail-closed: calling without withApplicationProviderBindings MUST still throw
      // ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND (never fall back to unbound module closures).
      await expect(
        withApplicationNativeModelReadClients(
          readClientsA as never, // typecast: lightweight mock implements the read methods exercised by Billing.
          () => createCheckout(bindingsA)({
            input: { intentId: 'intent-checkout-unbound', plan: 'neutral_pro_base_month_usd_1500', returnTo: '/account' },
          }, routeContext),
        ),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
      await expect(
        withApplicationNativeModelReadClients(
          portalReadClients as never, // typecast: lightweight mock implements the read methods exercised by Billing.
          () => createPortal(bindingsA)({
            input: { intentId: 'intent-portal-unbound', returnTo: '/account' },
          }, routeContext),
        ),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
      await expect(
        createSync(bindingsA)({ input: { mode: 'plan' } }, routeContext),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
      await expect(
        withApplicationNativeModelReadClients(
          cancelReadClients as never, // typecast: lightweight mock implements the read methods exercised by Billing.
          () => createCancel(bindingsA)({
            input: { intentId: 'intent-cancel-unbound', timing: 'periodEnd' },
          }, routeContext),
        ),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
      // Direct webhook authenticator binds `payments` from `__archimancyBindings` itself, so empty bindings fail closed.
      await expect(
        createWebhookAuth({})({
          body: new Uint8Array(),
          headers: {},
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
      // Wrapped webhook authenticator delegates through Billing.verifyWebhook -> privateProviderOperation,
      // so calling it outside withApplicationProviderBindings fails closed with ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND.
      await expect(
        createWrappedWebhookAuth(bindingsA)({
          body: new Uint8Array(),
          headers: {},
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });

      // Missing capability in scope also fails closed.
      const identityOnlyBindings = { paymentProviderIdentity: bindingsA.paymentProviderIdentity };
      await expect(
        withApplicationProviderBindings(identityOnlyBindings, () =>
          createSync(identityOnlyBindings)({ input: { mode: 'plan' } }, routeContext)),
      ).rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });

      // 5. Concurrent invocations with distinct provider bindings never leak across requests.
      const callsB: string[] = [];
      const bindingsB = makeProviderBindings('b', callsB);
      const [concurrentA, concurrentB] = await Promise.all([
        withApplicationProviderBindings(bindingsA, () =>
          createSync(bindingsA)({ input: { mode: 'apply' } }, routeContext)),
        withApplicationProviderBindings(bindingsB, () =>
          createSync(bindingsB)({ input: { mode: 'apply' } }, routeContext)),
      ]);
      expect(concurrentA).toEqual([{ kind: 'noop', key: 'mock-a' }]);
      expect(concurrentB).toEqual([{ kind: 'noop', key: 'mock-b' }]);
      expect(callsB).toEqual(['b:syncCatalog']);
    } finally {
      uninstallOperationRuntime();
      await rm(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
