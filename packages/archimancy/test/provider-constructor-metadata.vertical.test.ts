// typecast-file-boundary: the fixtures pass minimal provider options and decision callbacks whose full types are irrelevant to the metadata under test.
import { describe, expect, it } from 'vitest';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { AnalyticalDatabase, Authorization, HttpExposure, OAuthAuthorizationServer, Observability, TransactionalDatabase } from '../src/application-providers.js';

// Every public provider constructor declares its maturity and lifecycle, so profile resolution and the public
// contract never read an undeclared implementation.
describe('provider constructors declare maturity and lifecycle', () => {
  const decide = async () => ({ allowed: true }) as never;
  const cases = [
    ['Observability.disabled', () => Observability.disabled(), 'stable', 'application'],
    ['Observability.local', () => Observability.local(), 'beta', 'application'],
    ['Observability.clickStack', () => Observability.clickStack({ namespace: 'telemetry' } as never), 'beta', 'application'],
    ['Observability.cloudWatch', () => Observability.cloudWatch({ region: 'us-east-1' } as never), 'external', 'external'],
    ['Observability.otlp', () => Observability.otlp({ endpoint: 'https://collector.example.com' } as never), 'external', 'external'],
    ['HttpExposure.ingress', () => HttpExposure.ingress(), 'beta', 'application'],
    ['HttpExposure.nodePort', () => HttpExposure.nodePort({ host: 'localhost', nodePort: 30080 }), 'beta', 'application'],
    ['AnalyticalDatabase.clickhouse', () => AnalyticalDatabase.clickhouse(), 'beta', 'application'],
    ['AnalyticalDatabase.clickhouse (external)', () => AnalyticalDatabase.clickhouse({ provision: false }), 'external', 'external'],
    ['TransactionalDatabase.postgres', () => TransactionalDatabase.postgres(), 'beta', 'application'],
    ['Authorization.from', () => Authorization.from(decide), 'experimental', 'application'],
    ['OAuthAuthorizationServer.from', () => OAuthAuthorizationServer.from('oauth', decide as never), 'experimental', 'application'],
  ] as const;

  it.each(cases)('%s', (exportName, create, maturity, lifecycle) => {
    const metadata = applicationCapabilityImplementationMetadata(create());
    expect(metadata?.provider.export).toBe(exportName.split(' ')[0]);
    expect(metadata?.maturity).toBe(maturity);
    expect(metadata?.lifecycle).toBe(lifecycle);
  });

  it('binds the decision callbacks into the configuration digest', () => {
    const digest = (callback: () => Promise<never>) => applicationCapabilityImplementationMetadata(Authorization.from(callback))?.configurationDigest;
    expect(digest(decide)).not.toBe(digest(async () => ({ allowed: false }) as never));
  });
});
