// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { IdentityProvider, config, defineApplicationProviderRuntime } from '@archimancy/archimancy';
import { applicationCapabilityImplementationSource, type ApplicationRequestIdentityEvidence } from '@archimancy/core';
import { applicationProviderPrivateRuntimeFor } from '@archimancy/archimancy';
import { expect, it, vi } from 'vitest';
import { AgenticStarter } from '../src/profiles.js';

const runtime = vi.hoisted(() => ({ authenticate: vi.fn(), optional: vi.fn() }));
vi.mock('../src/identity-runtime.js', () => ({
  authenticateAgenticProfileRequest: runtime.authenticate,
  authenticateOptionalAgenticProfileRequest: runtime.optional,
}));
const Browser = IdentityProvider.named('neutral-preserving-browser');
const context = { application: 'neutral-preserving-identity', namespace: 'neutral-preserving-system' };
const options = { identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_PRESERVING_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_PRESERVING_PUBLIC'), adminUrl: config.env('NEUTRAL_PRESERVING_ADMIN') } };

it('forwards typed preserving context through the same selected Starter callbacks without issuing admission', async () => {
  const browser = AgenticStarter.identity(options, context, Browser);
  const request = new Request('https://application.example.test/');
  const dependencies = Object.freeze({ read: async () => ({ label: 'neutral' }) });
  const projection = { dependencies,
    project: async (_verified: ApplicationRequestIdentityEvidence,
      selected: { readonly dependencies: typeof dependencies }) => ({ attributes: await selected.dependencies.read() }) };
  // Delegation-only mocks: no session/evidence verification or admission proof
  // is manufactured by this composition control.
  runtime.authenticate.mockResolvedValue(undefined);
  runtime.optional.mockResolvedValue({ state: 'absent' });
  expect(await browser.authenticate(request, projection)).toBeUndefined();
  expect(runtime.authenticate).toHaveBeenLastCalledWith(request, 'starter', projection);
  expect(await browser.authenticateOptional(request, projection)).toEqual({ state: 'absent' });
  expect(runtime.optional).toHaveBeenLastCalledWith(request, 'starter', projection);
  const named = browser.identified('neutral-preserving-instance');
  await named.authenticate(request, projection);
  expect(runtime.authenticate).toHaveBeenLastCalledWith(request, 'starter', projection);
  await browser.authenticate(request);
  expect(runtime.authenticate).toHaveBeenLastCalledWith(request, 'starter', undefined);
  await browser.authenticateOptional(request);
  expect(runtime.optional).toHaveBeenLastCalledWith(request, 'starter', undefined);
  expect(applicationCapabilityImplementationSource(browser)).toMatchObject({ lifecycle: 'external',
    configuration: { runtimeEnvironment: { ARCHIMANCY_APPLICATION_NAME: context.application } } });
});

it('captures the projection argument in existing qualified-provider operations rather than another identity assembly', () => {
  const browser = AgenticStarter.identity(options, context, Browser);
  const callbacks = IdentityProvider.from(browser.authenticate, {
    authenticateOptional: browser.authenticateOptional, handle: browser.handle, ready: browser.ready,
  });
  const source = JSON.stringify(applicationCapabilityImplementationSource(callbacks)?.configuration);
  expect(source).toContain("authenticateAgenticProfileRequest(request, 'starter', projection)");
  expect(source).toContain("authenticateOptionalAgenticProfileRequest(request, 'starter', projection)");
  const selected = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-preserving-composition',
    providers: { browser: { input: browser, operations: ['authenticate', 'authenticateOptional', 'ready', 'handle'] } },
    validate: IdentityProvider.accepts!,
    construct: async runtime => ({ kind: 'identity-provider' as const,
      authenticate: request => runtime.providers.browser.authenticate(request, {
        dependencies: { ready: runtime.providers.browser.ready },
        project: async (_verified, context) => { await context.dependencies.ready(); return { attributes: {} }; },
      }),
      authenticateOptional: request => runtime.providers.browser.authenticateOptional(request),
      ready: runtime.providers.browser.ready, handle: runtime.providers.browser.handle,
    }),
  });
  const privateRuntime = applicationProviderPrivateRuntimeFor(selected);
  expect(privateRuntime?.dependencies).toHaveLength(1);
  expect(privateRuntime?.dependencies[0]?.input).toBe(browser);
  expect(privateRuntime?.dependencies[0]?.operations).toEqual(['authenticate', 'authenticateOptional', 'ready', 'handle']);
});
