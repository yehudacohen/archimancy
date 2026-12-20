import type { ApplicationEksProductSpec } from '../../src/eks-product-plan.js';
import { neutralPlatformOutputs } from './aws-platform-spec.js';

export const neutralIdentity = {
  identitySchema: JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } }),
};

export function neutralIdentityPlatformOutputs(product = 'guestbook') {
  const fixture = neutralPlatformOutputs();
  return { ...fixture,
    cluster: { ...fixture.cluster, controlPlaneCidrs: ['10.32.128.0/20', '10.32.144.0/20'] },
    gateways: fixture.gateways.map(gateway => gateway.name === 'internal' ? { ...gateway, clusterService: { name: 'envoy-internal', targetPort: 10443 } } : gateway),
    services: { ...fixture.services, postgres: { ...fixture.services.postgres,
    installations: [product, 'sibling'].flatMap(owner => ['kratos', 'hydra'].map(id => ({
      product: owner, environment: 'staging', id, credentialsPath: `/${owner}/staging/postgres/installations/${id}`,
    }))),
    } },
  };
}

/** A neutral GuestBook-shaped product in the neutral platform's staging environment. */
export function neutralProductSpec(overrides: Partial<ApplicationEksProductSpec> = {}): ApplicationEksProductSpec {
  return {
    product: 'guestbook',
    environment: 'staging',
    databases: [{ id: 'default' }],
    secrets: [{ id: 'session', keys: ['cookie-secret'] }],
    ...overrides,
  };
}
