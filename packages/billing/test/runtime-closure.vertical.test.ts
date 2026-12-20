// In-process simulated billing only plus source import-graph inspection. No
// Stripe import/call, network, compiler child, esbuild service or generated run.
import { app, postgres, trustedContext } from '@archimancy/archimancy';
import {
  instrumentApplicationProviderOperation,
  withApplicationProviderBindings,
} from '@archimancy/archimancy/provider-telemetry-runtime';
import { type } from 'arktype';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { billing, disabledPaymentProvider, LocalPayments, PaymentProvider } from '../src/index.js';
import { LocalPayments as RuntimeLocalPayments } from '../src/local-payments.js';
import { identifyPaymentProvider, openPaymentPortal, startPaymentCheckout } from '../src/runtime.js';
import { applicationPaymentProviderRuntime, bindApplicationPaymentProviderRuntime } from '../src/runtime-contract.js';

const source = fileURLToPath(new URL('../src/', import.meta.url));
async function runtimeImports(entry: string): Promise<readonly string[]> {
  const seen = new Set<string>(), queue = [resolve(source, entry)];
  while (queue.length) {
    const file = queue.shift(); if (!file || seen.has(file)) continue; seen.add(file);
    const text = await readFile(file, 'utf8'), module = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    for (const statement of module.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const clause = statement.importClause, bindings = clause?.namedBindings;
        if (!clause || !clause.isTypeOnly && (clause.name || !bindings || ts.isNamespaceImport(bindings) || bindings.elements.some(binding => !binding.isTypeOnly))) imports.push(statement.moduleSpecifier.text);
      }
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && !statement.isTypeOnly) {
        const clause = statement.exportClause;
        if (!clause || !ts.isNamedExports(clause) || clause.elements.some(binding => !binding.isTypeOnly)) imports.push(statement.moduleSpecifier.text);
      }
    }
    // Optional Stripe is resolved by its own published runtime package; it is
    // not evaluated here. This guard covers only this package’s static value imports.
    for (const specifier of imports) if (specifier.startsWith('./') || specifier.startsWith('../')) queue.push(resolve(dirname(file), specifier.replace(/\.js$/u, '.ts')));
  }
  return [...seen];
}

describe('runtime-only simulated payment adapter', () => {
  it('keeps one identical public/internal factory object and authoring acceptance', () => {
    expect(LocalPayments).toBe(RuntimeLocalPayments);
    expect(PaymentProvider.accepts?.(RuntimeLocalPayments.simulated())).toBe(true);
    expect(Object.isFrozen(LocalPayments)).toBe(true);
  });
  it('retains the exact credential-free runtime binding and custom-clock behavior', () => {
    const bound = RuntimeLocalPayments.simulated({ origin: 'http://neutral.example.test' });
    expect(applicationPaymentProviderRuntime(bound)).toEqual({ env: {
      ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'local', ARCHIMANCY_PAYMENT_ORIGIN: 'http://neutral.example.test',
    } });
    expect(applicationPaymentProviderRuntime(RuntimeLocalPayments.simulated({ clock: () => new Date(0) }))).toBeUndefined();
  });
  it('uses the extracted adapter through the real runtime entry and preserves deterministic checkout identifiers', async () => {
    const environment = { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'local', ARCHIMANCY_PAYMENT_ORIGIN: 'http://neutral.example.test' };
    await expect(identifyPaymentProvider(undefined, environment)).resolves.toBe('local');
    const input = { principalScope: 'workspace:one', plan: 'pro', returnTo: '/billing', idempotencyKey: 'checkout-1' };
    const result = await startPaymentCheckout(input, environment);
    expect(result).toMatchObject({ provider: 'local', providerCustomerId: 'local_customer_d6a17c58', providerCheckoutId: 'local_checkout_4c6dd783',
      url: 'http://neutral.example.test/billing/simulated/checkout/4c6dd783', mode: 'simulated' });
  });
  it.each([undefined, '', '   '])('refuses absent or blank provider binding instead of simulated identity or checkout (%j)', async kind => {
    const environment = { ARCHIMANCY_PAYMENT_PROVIDER_KIND: kind };
    const input = { principalScope: 'neutral', plan: 'neutral-plan', returnTo: '/billing', idempotencyKey: 'neutral-unbound' };
    await expect(identifyPaymentProvider(undefined, environment)).rejects.toThrow('archimancy-payment-provider-binding-required');
    await expect(startPaymentCheckout(input, environment)).rejects.toThrow('archimancy-payment-provider-binding-required');
  });
  it('rechecks the binding before reusing a cached process provider', async () => {
    vi.stubEnv('ARCHIMANCY_PAYMENT_PROVIDER_KIND', 'local');
    vi.stubEnv('ARCHIMANCY_PAYMENT_ORIGIN', 'http://neutral.example.test');
    try {
      await expect(identifyPaymentProvider(undefined)).resolves.toBe('local');
      vi.stubEnv('ARCHIMANCY_PAYMENT_PROVIDER_KIND', undefined);
      await expect(identifyPaymentProvider(undefined)).rejects.toThrow('archimancy-payment-provider-binding-required');
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('retains refusal of an unsupported explicit provider kind', async () => {
    await expect(identifyPaymentProvider(undefined, { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'unsupported' })).rejects.toThrow(/unsupported/);
  });
  it('projects no credentials and refuses checkout and portal when payments are disabled', async () => {
    const environment = { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'disabled' };
    expect(PaymentProvider.accepts?.(disabledPaymentProvider)).toBe(true);
    expect(applicationPaymentProviderRuntime(disabledPaymentProvider)).toEqual({ env: environment });
    await expect(identifyPaymentProvider(undefined, environment)).resolves.toBe('disabled');
    const request = { principalScope: 'workspace:one', returnTo: '/billing', idempotencyKey: 'payment-1' };
    const refusal = { status: 409, code: 'billing_unavailable' };
    await expect(startPaymentCheckout({ ...request, plan: 'pro' }, environment)).rejects.toMatchObject(refusal);
    await expect(openPaymentPortal({ ...request, providerCustomerId: 'customer-one' }, environment)).rejects.toMatchObject(refusal);
  });
  it('preserves exact simulated dispatch/observation state per adapter instance', async () => {
    const first = RuntimeLocalPayments.simulated({ clock: () => new Date('2026-01-01T00:00:00Z') }), second = RuntimeLocalPayments.simulated();
    const input = { principalScope: 'neutral', providerSubscriptionId: 'neutral-subscription', items: [{ price: 'neutral-plan' }], timing: 'immediate' as const, idempotencyKey: 'neutral-change' }; // typecast: Neutral fixture preserves the closed timing discriminator.
    await expect(first.observeSubscriptionChange?.(input)).resolves.toEqual({ state: 'not_found' });
    await expect(first.dispatchSubscriptionChange?.(input)).resolves.toMatchObject({ providerCallEntered: true, outcome: 'applied', result: { providerSubscriptionId: input.providerSubscriptionId } });
    await expect(first.observeSubscriptionChange?.(input)).resolves.toEqual({ state: 'applied', providerReference: input.providerSubscriptionId, effectiveAt: '2026-01-01T00:00:00.000Z' });
    await expect(second.observeSubscriptionChange?.(input)).resolves.toEqual({ state: 'not_found' });
  });
  it('keeps the real runtime relative-import closure out of the Billing authoring/schema barrel', async () => {
    const paths = await runtimeImports('runtime.ts');
    expect([...paths].sort()).toEqual(
      ['disabled-payments.ts', 'local-payments.ts', 'plan-catalog.ts', 'runtime-contract.ts', 'runtime.ts']
        .map(file => resolve(source, file)),
    );
  });
  it('routes Billing module helpers through active compiler-bound provider operations instead of authoring profile fallbacks', async () => {
    const application = app('billing-runtime-scope', {
      spec: type({ profile: "'starter' | 'developer'" }),
      status: type({ ready: 'boolean' }),
    });
    const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
    application.database.postgres('application', {
      schema: {},
      access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
    });
    const brokenDeveloperProvider = bindApplicationPaymentProviderRuntime({
      provider: 'remote',
      kind: 'remote-unhydrated',
      mode: 'live' as const,
      capabilities: { checkout: true, portal: true, subscriptionChanges: false, scheduledChanges: false, meteredUsage: false },
      async startCheckout() {
        throw new Error('authoring developer branch must not execute inside compiler-bound runtime scope');
      },
      async openPortal() {
        throw new Error('authoring developer branch must not execute inside compiler-bound runtime scope');
      },
    }, {
      env: { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'local' },
    });
    application.profile(application.installation.spec, 'profile')
      .provide(PaymentProvider.named('primary'))
      .starter(() => LocalPayments.simulated())
      .developer(() => brokenDeveloperProvider)
      .exhaustive();
    const Billing = application.include(billing);
    const environment = {
      ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'local',
      ARCHIMANCY_PAYMENT_ORIGIN: 'http://neutral.example.test',
    };
    const nodeId = 'provider.payment-provider.v1alpha1.primary';
    const identified: string[] = [];
    const bindings = {
      paymentProviderIdentity: instrumentApplicationProviderOperation(
        { interface: 'PaymentProvider', nodeId, member: 'identity' },
        async () => {
          const id = await identifyPaymentProvider(undefined, environment);
          identified.push(id);
          return id;
        },
      ),
      payments: {
        startCheckout: instrumentApplicationProviderOperation(
          { interface: 'PaymentProvider', nodeId, member: 'startCheckout' },
          (input: Parameters<typeof startPaymentCheckout>[0]) => startPaymentCheckout(input, environment),
        ),
        openPortal: instrumentApplicationProviderOperation(
          { interface: 'PaymentProvider', nodeId, member: 'openPortal' },
          (input: Parameters<typeof openPaymentPortal>[0]) => openPaymentPortal(input, environment),
        ),
      },
    };

    vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'developer');
    try {
      // Outside a compiled worker scope, the authoring developer profile still runs.
      await expect(Billing.payments.startCheckout({
        principalScope: 'workspace:one',
        plan: 'pro',
        returnTo: '/billing',
        idempotencyKey: 'checkout-outside-scope',
      })).rejects.toThrow('authoring developer branch must not execute');

      // Inside a compiled worker scope, both method calls and cached references
      // dispatch to the compiler-bound runtime operations.
      const cachedStartCheckout = Billing.payments.startCheckout;
      const checkout = await withApplicationProviderBindings(bindings, () =>
        cachedStartCheckout({
          principalScope: 'workspace:one',
          plan: 'pro',
          returnTo: '/billing',
          idempotencyKey: 'checkout-in-scope',
        }),
      );
      expect(checkout).toMatchObject({
        provider: 'local',
        mode: 'simulated',
        url: expect.stringMatching(/^http:\/\/neutral\.example\.test\/billing\/simulated\/checkout\//u),
      });

      const portal = await withApplicationProviderBindings(bindings, () =>
        Billing.payments.openPortal({
          principalScope: 'workspace:one',
          providerCustomerId: checkout.providerCustomerId ?? 'local_customer_one',
          returnTo: '/billing',
          idempotencyKey: 'portal-in-scope',
        }),
      );
      expect(portal).toMatchObject({
        provider: 'local',
        mode: 'simulated',
        url: expect.stringMatching(/^http:\/\/neutral\.example\.test\/billing\/simulated\/portal\//u),
      });

      // Billing.startCheckout also resolves provider identity through the active
      // bound `identity` operation before touching the BillingCustomer model.
      await expect(withApplicationProviderBindings(bindings, () =>
        Billing.startCheckout({
          principalScope: 'workspace:one',
          plan: 'pro',
          returnTo: '/billing',
          idempotencyKey: 'checkout-identity-check',
        }),
      )).rejects.toThrow(/BillingCustomer/u);
      expect(identified).toEqual(['local']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
