import { app, applicationGraphFor } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { agenticCapacity, agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';

// typecast: retain literal profile names for exhaustive default-policy assertions.
const profiles = ['starter', 'developer', 'dedicated', 'external'] as const;
const expected = {
  starter: { replicas: 1, resources: { requests: { cpu: '150m', memory: '192Mi' }, limits: { cpu: '1', memory: '512Mi' } } },
  developer: { replicas: 1, resources: { requests: { cpu: '150m', memory: '192Mi' }, limits: { cpu: '1', memory: '512Mi' } } },
  dedicated: { replicas: 3, resources: { requests: { cpu: '500m', memory: '512Mi' }, limits: { cpu: '2', memory: '1Gi' } } },
  external: { replicas: 2, resources: { requests: { cpu: '250m', memory: '256Mi' }, limits: { cpu: '1', memory: '768Mi' } } },
};

function authored() {
  const application = app('canonical-host-capacity', {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  // typecast: minimal authoring schema isolates host policy from unrelated provider installation fields.
  application.include(agenticProfilesWith({}) as never);
  return application;
}

describe('canonical Start host capacity', () => {
  it.each(profiles)('selects concrete documented %s capacity without installation inputs', profile => {
    const compatibility = agenticCapacity({
      select(name, variants) { return variants[name] ?? variants.default; },
    }, profile);
    expect({
      replicas: compatibility.webReplicas,
      resources: {
        requests: { cpu: compatibility.webCpuRequest, memory: compatibility.webMemoryRequest },
        limits: { cpu: compatibility.webCpuLimit, memory: compatibility.webMemoryLimit },
      },
    }).toEqual(expected[profile]);
    const application = authored();
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing authored application graph.');
    const plan = application.implementationPlan(profile);
    // Explicit empty config proves host defaults need no hidden installation/profile value.
    const selected = applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {} });
    const host = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
    if (host?.kind !== 'provider') throw new Error('Missing selected host.');
    expect(host.id).toBe('provider.application-host');
    expect(host.config?.host).toMatchObject({
      kind: profile === 'starter' ? 'managed-application-host' : 'kubernetes-application-host', name: 'canonical-host-capacity-app',
      namespace: 'canonical-host-capacity-system', ...expected[profile],
    });
    expect(JSON.stringify(host.config?.host)).not.toMatch(/\$\{|schema\.spec|installation|"profile"|"target"/u);
    const declaration = plan.implementations.find(item => item.identity.capability.interface === 'ApplicationHost@v1alpha1');
    expect(declaration?.identity.provider.export).toBe(
      profile === 'starter'
        ? 'ApplicationHost.managed'
        : 'ApplicationHost.kubernetes',
    );
    expect(declaration?.configuration).toEqual(host.config?.host);
    expect(declaration?.configurationSources).toEqual([]);
  });

  it('uses one local Starter identity and one Kubernetes identity across hosted policies', () => {
    const application = authored();
    const identities = profiles.map(profile => application.implementationPlan(profile).implementations
      .find(item => item.identity.capability.interface === 'ApplicationHost@v1alpha1')?.id);
    expect(identities.every(id => typeof id === 'string')).toBe(true);
    expect(new Set(identities).size).toBe(2);
    expect(new Set(identities.slice(1)).size).toBe(1);
    expect(identities[0]).not.toBe(identities[1]);
    expect(() => application.implementationPlan('unknown')).toThrow();
  });

  it.each(profiles)('places every %s provider in the namespace the application deploys to', profile => {
    const application = app('tenant-app', {
      namespace: 'tenant-env',
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    // typecast: minimal authoring schema isolates namespace placement from unrelated provider installation fields.
    application.include(agenticProfilesWith({}) as never);
    expect(application.namespace).toBe('tenant-env');
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing authored application graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan(profile), { configuration: {} });
    const providers = selected.nodes.flatMap(node => node.kind === 'provider' ? [JSON.stringify(node.config)] : []);
    expect(providers.length).toBeGreaterThan(0);
    expect(providers.join('\n')).toContain('tenant-env');
    expect(providers.join('\n')).not.toContain('tenant-app-system');
  });
});
