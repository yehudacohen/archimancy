import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { validateApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraph, discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('compiled product-shaped exact Billing lifecycle', () => {
  it('emits the payment-event worker with the selected private payment runtime', async () => {
    const entrypoint = join(process.cwd(), 'packages/compiler/test/fixtures/billing-sandbox-lifecycle.ts');
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'sandboxPaymentApplication', { profile: 'local' });
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const graph = discovered.value.graph;
    expect(validateApplicationGraph(graph)).toEqual([]);
    const server = graph.nodes.find(node => node.kind === 'server' && node.name === 'payments');
    expect(server).toMatchObject({ routes: [{ functionNative: {
      trustPrincipalScope: true,
      webhookAuthentication: { source: expect.stringContaining('verifyWebhook') },
    } }] });
    const projection = graph.nodes.find(node =>
      node.kind === 'streamProcessor' && node.name === 'project-payment-subscription-create',
    );
    expect(projection && 'handlerUnresolved' in projection ? projection.handlerUnresolved ?? [] : []).toEqual([]);
    expect(projection).toMatchObject({
      providerBindings: expect.arrayContaining([
        expect.objectContaining({ identifier: 'refreshProviderSubscription',
          privateRuntime: true,
          operation: expect.objectContaining({ member: 'refreshWebhookSubscription' }) }),
      ]),
    });

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-private-billing-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint, executionTarget: 'local' });
      const worker = artifacts.find(artifact => artifact.nodeId === 'streamProcessor.project-payment-subscription-create');
      if (!worker) throw new Error('The generated payment-event worker is missing.');
      expect(worker.credentialProjections).toContainEqual({
        target: 'kubernetes',
        namespace: 'sandbox-payment-fixture-system',
        name: 'fixture-payments',
        keys: ['apiKey', 'mode', 'publishableKey', 'webhookSecret'],
      });
      const source = await readFile(join(dirname(worker.sourcePath), 'stream-processor.generated.ts'), 'utf8');
      expect(source).toContain('ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED');
      expect(source).toContain('const operation = receiver?.["refreshWebhookSubscription"];');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('emits the production multi-model transaction dependencies without unresolved closures', async () => {
    const entrypoint = join(process.cwd(), 'packages/compiler/test/fixtures/billing-exact-lifecycle.ts');
    const discovered = await discoverApplicationGraph(entrypoint, 'billingExactApplication');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const graph = discovered.value;
    expect(validateApplicationGraph(graph)).toEqual([]);
    const projection = graph.nodes.find(node =>
      node.kind === 'streamProcessor'
      && node.name === 'project-payment-subscription-create'
    );
    expect(projection).toMatchObject({
      functionNativeTransaction: {
        primaryModel: { nodeId: 'model.subscription' },
        modelBindings: expect.arrayContaining([
          { identifier: 'Subscription.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription' } },
          { identifier: 'SubscriptionEffect.insert', access: 'write', writeMode: 'create', model: { nodeId: 'model.subscription-effect' } },
          { identifier: 'subscriptions.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription' } },
          { identifier: 'subscriptionEffects.insert', access: 'write', writeMode: 'create', model: { nodeId: 'model.subscription-effect' } },
        ]),
      },
    });
    expect(projection && 'handlerSource' in projection ? projection.handlerSource : '').toContain('customers.create');
    expect(projection && 'handlerSource' in projection ? projection.handlerSource : '').toContain('subscriptions.create');
    const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && String(node.name).includes('exact-billing-intent'));
    expect(processor && 'handlerUnresolved' in processor ? processor.handlerUnresolved : []).toEqual([]);
    expect(processor).toMatchObject({
      functionNativeTransaction: {
        primaryModel: { nodeId: 'model.subscription' },
        modelBindings: expect.arrayContaining([
          { identifier: 'Subscription.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription' } },
          { identifier: 'SubscriptionEffect.insert', access: 'write', writeMode: 'create', model: { nodeId: 'model.subscription-effect' } },
          { identifier: 'SubscriptionEffect.edit', access: 'write', writeMode: 'mutate', model: { nodeId: 'model.subscription-effect' } },
          { identifier: 'BillingMigrationCheckpoint.get', access: 'read', model: { nodeId: 'model.billing-migration-checkpoint' } },
        ]),
      },
    });
    expect(processor && 'operationBindings' in processor ? processor.operationBindings : []).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ identifier: 'SubscriptionEffect.create' }),
    ]));
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-billing-exact-'));
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint, executionTarget: 'local' });
    const memberSourcePath = (match: (name: string) => boolean): string => {
      const direct = artifacts.find(item => item.kind === 'streamProcessorWorker' && match(item.name));
      if (direct) return direct.sourcePath;
      for (const item of artifacts) {
        if (item.kind !== 'streamProcessorWorker' || !('processGroupMembers' in item)) continue;
        const member = item.processGroupMembers?.find(entry => match(entry.nodeId));
        if (member) {
          const slug = member.nodeId.replace(/^streamProcessor\./u, '');
          return join(dirname(item.sourcePath), 'members', slug, 'runtime.mjs');
        }
      }
      return '';
    };
    const source = await readFile(memberSourcePath(name => name.includes('exact-billing-intent')), 'utf8');
    expect(source).toContain('changeSubscriptionExact');
    expect(source).toContain('cancelSubscriptionExact');
    expect(source).toMatch(/intentId:\w+\.id/);
    expect(source).toMatch(/expectedRevision:\w+\.expectedRevision/);
    expect(source).not.toMatch(/\bexactCoordinator\b/);
    const projectionSource = await readFile(memberSourcePath(name => name.includes('project-payment-subscription-create')), 'utf8');
    expect(projection && 'handlerUnresolved' in projection ? projection.handlerUnresolved : []).toEqual([]);
    const projectionDependencies = projection && 'handlerDependencies' in projection
      ? projection.handlerDependencies?.source ?? ''
      : '';
    expect(projectionDependencies).toContain('paymentProviderEventPayload');
    expect(projectionDependencies).toContain('replaceSubscriptionFromProvider');
    expect(projectionDependencies).toContain('const exactCoordinator = Object.freeze({');
    expect(projectionDependencies).toContain('subscriptions.edit');
    expect(projectionDependencies).toContain('subscriptionEffects.insert');
    expect(projectionDependencies).not.toContain('createBillingExactCoordinator');
    expect(projectionDependencies).not.toContain('application.inject');
    expect(projectionSource).toContain('BillingCustomer.create');
    expect(projectionSource).toContain('Subscription.create');
  }, 120_000);
});
