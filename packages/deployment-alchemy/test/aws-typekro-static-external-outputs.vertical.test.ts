// typecast-file-boundary: offline tests inspect compiled Alchemy stack records and TypeKro encoded resource payloads.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAwsPlanResource } from '@archimancy/deployment-contract';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as Output from 'alchemy/Output';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInClusterPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { applicationAwsNativeProviders } from '../src/aws-native-resources.js';
import { materializeApplicationAwsTypeKroComposition } from '../src/aws-typekro-composition.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { applicationAlchemyState } from '../src/state.js';
import { type DeclaredResource, rendered } from './fixtures/offline-typekro-stack.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-static-external-test', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function compileComposition(
  resource: ApplicationAwsPlanResource,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Promise<readonly DeclaredResource[]> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-static-external-'));
  roots.push(root);
  const state = applicationAlchemyState({ root });
  const providers = applicationAwsNativeProviders({
    accountId: '000000000000',
    region: 'us-east-1',
    endpoint: 'http://127.0.0.1:9',
    environment: { AWS_ACCESS_KEY_ID: 'offline', AWS_SECRET_ACCESS_KEY: 'offline' },
  });
  const compiled = await runApplicationAlchemyEffect<{ readonly resources: Readonly<Record<string, DeclaredResource>> }>(Effect.gen(function* () {
    return yield* Stack('offline-static-external', { providers, state } as never, Effect.gen(function* () {
      yield* materializeApplicationAwsTypeKroComposition(resource, outputs);
    }) as never);
  }).pipe(Effect.provideService(Stage, 'aws')) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
  return Object.values(compiled.resources);
}

function fakeResourceOutput(logicalId: string, key: string): unknown {
  const resource = { LogicalId: logicalId, Type: 'AWS.Route53.HostedZone', FQN: logicalId };
  return Output.map(Output.of(resource as never) as never, () => `${logicalId}-${key}`) as unknown;
}

describe('TypeKro composition lowering with static external outputs', () => {
  test('inlines verified static route53/hosted-zone-reference outputs into cert-manager and external-dns without creating bogus Alchemy dependencies', async () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...base.inCluster,
        certManager: {
          ...base.inCluster.certManager,
          extraDnsZones: [{ domain: 'example.org', hostedZoneId: 'Z0123456789EXT' }],
        },
        externalDns: {
          ...base.inCluster.externalDns,
          extraDnsZones: [{ domain: 'example.org', hostedZoneId: 'Z0123456789EXT' }],
        },
        envoyGateway: {
          version: 'v1.10.0',
          publicGateway: {
            tlsCertificates: [
              { secretName: 'edge-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-example-org' },
            ],
          },
        },
      },
    });
    const certManagerResource = plan.resources.find((entry) => entry.id === 'incluster.cert-manager');
    const externalDnsResource = plan.resources.find((entry) => entry.id === 'incluster.external-dns');
    if (!certManagerResource || !externalDnsResource) throw new Error('Expected cert-manager and external-dns resources in plan.');

    const afterIds = new Set([
      ...((certManagerResource.configuration.afterResourceIds as readonly string[] | undefined) ?? []),
      ...((externalDnsResource.configuration.afterResourceIds as readonly string[] | undefined) ?? []),
    ]);
    const prerequisiteOutputs = Object.fromEntries(
      [...afterIds].map((id) => [id, { LogicalId: id, Type: 'AWS.EKS.Addon', FQN: id, ready: true }]),
    );
    const sharedOutputs: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
      ...prerequisiteOutputs,
      cluster: { connection: { context: 'offline' } },
      'dns.cert-manager.pod-identity': { ready: true },
      'dns.external-dns.pod-identity': { ready: true },
      'retained.zone.prod.public': { hostedZoneId: fakeResourceOutput('retained.zone.prod.public', 'hostedZoneId') },
      'retained.zone.staging.public': { hostedZoneId: fakeResourceOutput('retained.zone.staging.public', 'hostedZoneId') },
      'retained.zone.staging.private': { hostedZoneId: fakeResourceOutput('retained.zone.staging.private', 'hostedZoneId') },
      'external.zone.example.org': {
        zoneName: 'example.org',
        hostedZoneId: 'Z0123456789EXT',
        hostedZoneArn: 'arn:aws:route53:::hostedzone/Z0123456789EXT',
      },
    };

    const certManagerDeclared = await compileComposition(certManagerResource, sharedOutputs);
    const issuers = certManagerDeclared
      .filter(({ Type }) => Type === 'TypeKro.KroResource')
      .map((entry) => rendered(entry) as { readonly kind?: string; readonly metadata?: { readonly name?: string }; readonly spec?: { readonly acme?: { readonly solvers?: readonly { readonly dns01?: { readonly route53?: { readonly hostedZoneID?: string } } }[] } } })
      .filter((entry) => entry.kind === 'ClusterIssuer');
    const extraIssuer = issuers.find((entry) => entry.metadata?.name === 'letsencrypt-example-org');
    expect(extraIssuer?.spec?.acme?.solvers?.[0]?.dns01?.route53?.hostedZoneID).toBe('Z0123456789EXT');
    // The extra issuer must not carry any upstream Alchemy dependency for the static external zone.
    const extraIssuerDeclared = certManagerDeclared.find((entry) => {
      if (entry.Type !== 'TypeKro.KroResource') return false;
      const resource = rendered(entry) as { readonly kind?: string; readonly metadata?: { readonly name?: string } };
      return resource.kind === 'ClusterIssuer' && resource.metadata?.name === 'letsencrypt-example-org';
    });
    expect(Object.keys(Output.upstreamAny(extraIssuerDeclared?.Props ?? {}))).not.toContain('external.zone.example.org');

    const externalDnsDeclared = await compileComposition(externalDnsResource, sharedOutputs);
    const dnsRelease = externalDnsDeclared
      .filter(({ Type }) => Type === 'TypeKro.KroResource')
      .map((entry) => rendered(entry) as { readonly kind?: string; readonly spec?: { readonly values?: { readonly extraArgs?: { readonly 'zone-id-filter'?: readonly string[] } } } })
      .find((entry) => entry.kind === 'HelmRelease');
    expect(dnsRelease?.spec?.values?.extraArgs?.['zone-id-filter']).toContain('Z0123456789EXT');
  });

  test('fails closed on missing static output keys, non-primitive static outputs, and ambiguous multi-resource producers', async () => {
    const base = neutralInClusterPlatformSpec();
    if (!base.inCluster) throw new Error('fixture in-cluster block missing');
    const plan = compileApplicationAwsPlatformPlan({
      ...base,
      inCluster: {
        ...base.inCluster,
        certManager: {
          ...base.inCluster.certManager,
          extraDnsZones: [{ domain: 'example.org', hostedZoneId: 'Z0123456789EXT' }],
        },
      },
    });
    const certManagerResource = plan.resources.find((entry) => entry.id === 'incluster.cert-manager');
    if (!certManagerResource) throw new Error('Expected cert-manager resource in plan.');
    const baseOutputs = {
      cluster: { connection: { context: 'offline' } },
      'dns.cert-manager.pod-identity': { ready: true },
      'retained.zone.prod.public': { hostedZoneId: fakeResourceOutput('retained.zone.prod.public', 'hostedZoneId') },
      'retained.zone.staging.public': { hostedZoneId: fakeResourceOutput('retained.zone.staging.public', 'hostedZoneId') },
      'retained.zone.staging.private': { hostedZoneId: fakeResourceOutput('retained.zone.staging.private', 'hostedZoneId') },
    };

    // Missing outputs[id] entirely.
    await expect(compileComposition(certManagerResource, baseOutputs))
      .rejects.toThrow(/external\.zone\.example\.org\/hostedZoneId, which is not materialized/u);

    // Missing referenced property on static object.
    await expect(compileComposition(certManagerResource, {
      ...baseOutputs,
      'external.zone.example.org': { zoneName: 'example.org' },
    })).rejects.toThrow(/external\.zone\.example\.org\/hostedZoneId, which is not materialized/u);

    // Non-primitive leaf values (object, null, NaN) on static object fail closed.
    for (const invalidValue of [{ nested: true }, null, ['Z1'], Number.NaN]) {
      await expect(compileComposition(certManagerResource, {
        ...baseOutputs,
        'external.zone.example.org': { hostedZoneId: invalidValue },
      })).rejects.toThrow(/neither an Alchemy output nor a static primitive value/u);
    }

    // Ambiguous multi-resource producer (neither matching external.zone.example.org) still fails closed.
    await expect(compileComposition(certManagerResource, {
      ...baseOutputs,
      'external.zone.example.org': {
        hostedZoneId: fakeResourceOutput('other.resource.a', 'hostedZoneId'),
        zoneName: fakeResourceOutput('other.resource.b', 'zoneName'),
      },
    })).rejects.toThrow(/whose outputs name no single Alchemy resource/u);
  });
});
