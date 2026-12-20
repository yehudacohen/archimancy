import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOryHydraIdentityRoutes, createOryKratosAccountRoutes } from '@archimancy/identity-ory';
import { afterEach, expect, it } from 'vitest';
import { applicationLocalOryConfiguration, assertApplicationLocalOryConfigurationCurrent, createApplicationLocalOryArtifacts, readApplicationLocalOryArtifacts,
  writeApplicationLocalOryConfiguration } from '../src/local-ory-artifacts.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const current = async () => {};
const input = (directory: string) => ({ directory,
  identitySchema: JSON.stringify({ type: 'object', description: 'Neutral schema '.repeat(400), properties: { traits: { type: 'object' } } }),
  kratos: { publicUrl: 'http://127.0.0.1:62000', adminUrl: 'http://127.0.0.1:62001' },
  hydra: { publicUrl: 'http://127.0.0.1:62002', adminUrl: 'http://127.0.0.1:62003' },
  identityRoutesOrigin: 'http://127.0.0.1:31000', returnOrigins: ['http://127.0.0.1:31000'] });

it('generates private secrets once and renders 0600 configuration that returns to the application host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inert-ory-'));
  roots.push(root);
  const directory = join(root, 'identity');
  const secrets = await createApplicationLocalOryArtifacts(directory, current);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  await writeApplicationLocalOryConfiguration(input(directory), secrets, current);
  for (const name of ['secrets.json', 'kratos.json', 'hydra.json', 'identity.schema.json']) {
    expect((await stat(join(directory, name))).mode & 0o777).toBe(0o600);
  }
  const kratos = JSON.parse(await readFile(join(directory, 'kratos.json'), 'utf8'));
  expect(kratos.selfservice.allowed_return_urls).toEqual(['http://127.0.0.1:62000/', 'http://127.0.0.1:31000/']);
  expect(kratos.selfservice.default_browser_return_url).toBe('http://127.0.0.1:31000/');
  expect(kratos.selfservice.flows.registration.after).toEqual({ password: { hooks: [{ hook: 'session' }] } });
  expect(kratos.secrets.cipher[0]).toHaveLength(32);
  const hydra = JSON.parse(await readFile(join(directory, 'hydra.json'), 'utf8'));
  expect(hydra.urls).toMatchObject({ self: { issuer: 'http://127.0.0.1:62002' },
    login: 'http://127.0.0.1:31000/__archimancy/v1/identity/oauth/login', consent: 'http://127.0.0.1:31000/__archimancy/v1/identity/oauth/consent' });
  // Hydra v26 has no default DCR audience; RFC 8707 resource indicators set each token's audience.
  expect(hydra.oidc.dynamic_client_registration).toEqual({ enabled: true, default_scope: ['offline_access', 'openid'] });
  // Clients find the registration endpoint through discovery, which names it only when configured.
  expect(hydra.webfinger.oidc_discovery.client_registration_url).toBe('http://127.0.0.1:62002/oauth2/register');
  // A later start reads the same secrets and may re-render for new ports.
  expect(await readApplicationLocalOryArtifacts(directory, current)).toEqual(secrets);
  const stateFile = join(directory, 'kratos.json');
  const serving = await stat(stateFile);
  await assertApplicationLocalOryConfigurationCurrent(input(directory), secrets, current);
  await expect(assertApplicationLocalOryConfigurationCurrent({ ...input(directory), returnOrigins: ['http://127.0.0.1:31005'] },
    secrets, current)).rejects.toThrow('LOCAL_ORY_CONFIGURATION_UPDATE_REQUIRES_ADMISSION');
  expect((await stat(stateFile)).ino).toBe(serving.ino);
  expect((await stat(stateFile)).mtimeMs).toBe(serving.mtimeMs);
  await writeApplicationLocalOryConfiguration({ ...input(directory), identityRoutesOrigin: 'http://127.0.0.1:31005', returnOrigins: [] }, secrets, current);
  expect(JSON.parse(await readFile(join(directory, 'kratos.json'), 'utf8')).secrets.cookie).toEqual([secrets.cookie]);
  await expect(createApplicationLocalOryArtifacts(directory, current)).rejects.toThrow('LOCAL_ORY_ARTIFACTS_CREATION_FAILED');
});

it('refuses non-loopback origins and a Hydra stack with no identity routes', () => {
  const secrets = { cookie: 'a'.repeat(43), cipher: 'b'.repeat(43), system: 'c'.repeat(43) };
  expect(() => applicationLocalOryConfiguration({ ...input('/private/inert'), returnOrigins: ['https://example.invalid'] }, secrets))
    .toThrow('LOCAL_ORY_CONFIGURATION_INVALID');
  const { identityRoutesOrigin: _omitted, ...withoutRoutes } = input('/private/inert');
  expect(() => applicationLocalOryConfiguration(withoutRoutes, secrets)).toThrow('LOCAL_ORY_IDENTITY_ROUTES_UNRESOLVED');
  const { hydra: _none, ...kratosOnly } = withoutRoutes;
  expect(Object.keys(applicationLocalOryConfiguration(kratosOnly, secrets)).sort()).toEqual(['identity.schema.json', 'kratos.json']);
});

const unused = async (): Promise<never> => { throw new Error('not reached'); };

it('points every Kratos and Hydra browser page at a route the application host serves', async () => {
  const secrets = { cookie: 'a'.repeat(43), cipher: 'b'.repeat(43), system: 'c'.repeat(43) };
  const rendered = applicationLocalOryConfiguration(input('/private/inert'), secrets);
  const kratos = JSON.parse(rendered['kratos.json'] ?? '{}');
  const hydra = JSON.parse(rendered['hydra.json'] ?? '{}');
  const flow = { kind: 'login' as const, providerFlowId: 'flow-1', state: 'active' as const, messages: [], setCookie: [],
    fields: [{ key: 'identifier', kind: 'identifier' as const, type: 'text' as const, required: true }] };
  const account = createOryKratosAccountRoutes({ kratos: {
    beginBrowserFlow: async kind => ({ kind, providerFlowId: 'flow-1', redirectUri: 'http://127.0.0.1:62000/', fields: [], setCookie: [] }),
    flow: async () => flow,
    submitFlow: async () => flow,
  } });
  const oauth = createOryHydraIdentityRoutes({
    hydra: {
      loginRequest: async () => ({ challenge: 'c', skip: false, clientId: 'client' }),
      consentRequest: async () => ({ challenge: 'c', subject: 'person', clientId: 'client', requestedScopes: [], requestedAudience: [], requestedResources: [] }),
      acceptLogin: unused, acceptConsent: unused, rejectConsent: unused, connectedClients: unused, revokeConnectedClient: unused,
    },
    session: async () => undefined,
    bindingSecret: 'x'.repeat(32),
  });
  const served = async (page: string, query: string) => {
    const url = new URL(page);
    // Kratos and Hydra send the browser to these pages; only the application host answers on that origin.
    expect(url.origin).toBe('http://127.0.0.1:31000');
    const request = new Request(`${page}?${query}`);
    const response = await account(request) ?? await oauth(request);
    expect(response?.status, page).not.toBe(404);
    expect(response, page).toBeDefined();
  };
  // typecast: the rendered Kratos configuration is plain JSON; this reads its self-service flow pages by name.
  const flows = kratos.selfservice.flows as Record<string, { ui_url?: string }>;
  for (const [name, configured] of Object.entries(flows)) {
    if (configured.ui_url) await served(configured.ui_url, name === 'error' ? 'id=error-1' : 'flow=flow-1');
  }
  expect(flows.login?.ui_url).toBeDefined();
  expect(flows.registration?.ui_url).toBeDefined();
  await served(hydra.urls.login, 'login_challenge=c');
  await served(hydra.urls.consent, 'consent_challenge=c');
});
