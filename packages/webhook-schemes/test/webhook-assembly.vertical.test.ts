import { app, applicationGraphFor, privateProviderOperation } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import {
  hmacWebhookScheme,
  unconfiguredWebhookScheme,
  WebhookScheme,
  type WebhookSchemeRequest,
  type WebhookSchemeRuntimeV1,
} from '@archimancy/webhook-schemes';
import { expect, it } from 'vitest';

/**
 * A webhook whose ownership verification and signature scheme read secrets
 * stays one typed HTTP route: no second server is declared, and the scheme's
 * Secret keys are provider credentials of the selected profile. The compiled
 * placement is proven in packages/compiler/test/application-webhook-verification.vertical.test.ts.
 */
it('selects a secret-bearing scheme per profile for one typed webhook route', () => {
  const application = app('neutral-webhooks', { namespace: 'neutral' });
  const secret = (key: string) => ({ name: 'neutral-events', namespace: 'neutral', key });
  application.profile('aws-platform', profile => {
    profile.provide(WebhookScheme.named('neutral-events'), hmacWebhookScheme({
      name: 'neutral-events',
      secret: secret('signingSecret'),
      signature: { header: 'x-neutral-signature', algorithm: 'sha256', encoding: 'hex', prefix: 'sha256=' },
      deliveryId: { header: 'x-neutral-delivery' },
      verification: { kind: 'query-echo', challenge: 'challenge', verifyToken: { parameter: 'token', secret: secret('verifyToken') } },
    }));
  });
  application.profile('local', profile => {
    profile.provide(WebhookScheme.named('neutral-events'), unconfiguredWebhookScheme('neutral-events'));
  });
  const events = application.inject(WebhookScheme.named('neutral-events'));
  const verify = privateProviderOperation<WebhookSchemeRuntimeV1, [WebhookSchemeRequest], ReturnType<WebhookSchemeRuntimeV1['verify']>>(events, 'verify');
  const authenticate = privateProviderOperation<WebhookSchemeRuntimeV1, [Pick<WebhookSchemeRequest, 'headers' | 'body'>],
    ReturnType<WebhookSchemeRuntimeV1['authenticate']>>(events, 'authenticate');
  application.http('neutral-webhooks', { maxRequestBodyBytes: 16_384 }).webhook('receive-neutral-event', '/webhooks/neutral', {
    event: type({ id: 'string' }),
    output: type({ received: 'true' }),
    verification: { style: 'query', respond: request => verify(request) },
    authenticate: async request => ({ id: (await authenticate(request)).id }),
  }, async () => ({ received: true as const }));

  const plan = application.implementationPlan('aws-platform');
  const scheme = plan.implementations.find(row => row.identity.capability.interface === 'WebhookScheme@v1');
  expect(scheme).toMatchObject({ configuration: { kind: 'hmac-v1', name: 'neutral-events' } });
  expect(JSON.stringify(scheme)).not.toMatch(/"value"\s*:\s*"[^"]*signingSecret/u);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected the authored application graph.');
  const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const servers = selected.nodes.filter(node => node.kind === 'server');
  // One typed HTTP server: GET verification is the same route, not a second server.
  expect(servers.map(node => node.name)).toEqual(['neutral-webhooks']);
  expect(servers[0]?.kind === 'server' ? servers[0].routes.map(route => [route.method, route.path, route.functionNative?.webhookVerificationStyle]) : [])
    .toEqual([['POST', '/webhooks/neutral', 'query']]);
});
