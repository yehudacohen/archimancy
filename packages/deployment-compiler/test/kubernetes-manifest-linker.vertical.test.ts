// typecast-file-boundary: Manifest linker unit fixtures construct plain Kubernetes resource records and perturb metadata fields.

import { describe, expect, it } from 'vitest';
import { validateKubernetesManifestLinks } from '../src/kubernetes-manifest-linker.js';
import type { ApplicationGeneratedSecretRequirement } from '../src/types.js';

function validManifestSet(): {
  readonly manifests: readonly Record<string, unknown>[];
  readonly generatedSecrets: readonly ApplicationGeneratedSecretRequirement[];
} {
  const namespace = 'sample-ns';
  const labels = { 'archimancy.com/graph': 'sample-app' };
  const sharedCursorEnv = {
    name: 'ARCHIMANCY_CURSOR_SECRET',
    valueFrom: { secretKeyRef: { name: 'sample-app-web-cursor', key: 'key' } },
  };
  const manifests: Record<string, unknown>[] = [
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'sample-feed-catalog', namespace, labels },
      spec: { ports: [{ name: 'http', port: 8080, targetPort: 8080 }] },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: 'sample-alpha-http-query-receiver', namespace, labels },
      spec: { ports: [{ name: 'http', port: 8080, targetPort: 8080 }] },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-app', namespace, labels },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'app',
              env: [
                sharedCursorEnv,
                { name: 'ARCHIMANCY_RUNTIME_ENDPOINT_ALPHA', value: 'http://sample-alpha-http-query-receiver.sample-ns.svc:8080' },
                { name: 'ARCHIMANCY_RUNTIME_CALL_URL', value: 'https://sample.example/__archimancy/v1/runtime?operation=archimancy%3A%2F%2Fhttp%2Fapi%2Foperations%2Fask' },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-alpha-http-query-receiver', namespace, labels },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'gateway', env: [sharedCursorEnv] }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-snapshot-worker', namespace, labels },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'worker',
              env: [
                sharedCursorEnv,
                { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
              ],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-schedule-control', namespace, labels },
      spec: {
        template: {
          spec: {
            volumes: [{
              name: 'scheduler-token-abc123',
              secret: {
                secretName: 'hatchet-client-config',
                items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }],
              },
            }],
            containers: [{
              name: 'schedule-control',
              volumeMounts: [{
                name: 'scheduler-token-abc123',
                mountPath: '/var/run/secrets/archimancy/schedulers/abc123',
                readOnly: true,
              }],
              env: [
                { name: 'ARCHIMANCY_RUNTIME_ENDPOINT_FEED_CATALOG', value: 'http://sample-feed-catalog.sample-ns.svc:8080' },
                { name: 'ARCHIMANCY_HATCHET_SCHEDULER_HOST_ABC123', value: 'hatchet-engine.sample-ns.svc:7070' },
                { name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: '/var/run/secrets/archimancy/schedulers/abc123/token' },
                { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
              ],
            }],
          },
        },
      },
    },
    // Isolated agent tool receiver intentionally uses its own tool-cursor Secret.
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-assistant-tool-receiver', namespace, labels },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'gateway',
              env: [{
                name: 'ARCHIMANCY_CURSOR_SECRET',
                valueFrom: { secretKeyRef: { name: 'sample-app-assistant-tool-cursor', key: 'key' } },
              }],
            }],
          },
        },
      },
    },
    {
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'HTTPRoute',
      metadata: { name: 'sample-public', namespace, labels },
      spec: {
        rules: [{
          matches: [{ path: { type: 'PathPrefix', value: '/__archimancy/v1/runtime' } }],
        }],
      },
    },
  ];
  const generatedSecrets: ApplicationGeneratedSecretRequirement[] = [
    {
      id: 'gateway.web.cursor',
      namespace,
      name: 'sample-app-web-cursor',
      values: { key: { kind: 'random', bytes: 48, encoding: 'base64url' } },
      consumers: ['gateway.web'],
    },
  ];
  return { manifests, generatedSecrets };
}

describe('Kubernetes cross-workload manifest linker', () => {
  it('passes cleanly on a valid multi-workload application manifest set', () => {
    const { manifests, generatedSecrets } = validManifestSet();
    expect(validateKubernetesManifestLinks(manifests, { generatedSecrets })).toEqual([]);
  });

  it('fails closed when ARCHIMANCY_RUNTIME_ENDPOINT_* targets a missing Service or mismatched port', () => {
    const { manifests, generatedSecrets } = validManifestSet();
    const withoutFeedService = manifests.filter(
      (manifest) => !(manifest.kind === 'Service' && Reflect.get(manifest.metadata as object, 'name') === 'sample-feed-catalog'),
    );
    const missingFindings = validateKubernetesManifestLinks(withoutFeedService, { generatedSecrets });
    expect(missingFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING',
      workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-schedule-control',
    }));

    const wrongPortManifests = manifests.map((manifest) =>
      manifest.kind === 'Service' && Reflect.get(manifest.metadata as object, 'name') === 'sample-feed-catalog'
        ? { ...manifest, spec: { ports: [{ name: 'http', port: 9090, targetPort: 9090 }] } }
        : manifest,
    );
    const portFindings = validateKubernetesManifestLinks(wrongPortManifests, { generatedSecrets });
    expect(portFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_ENDPOINT_PORT_MISMATCH',
      workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-schedule-control',
    }));
  });

  it('fails closed when Hatchet scheduler/workflow token mounts or Secret references are unwired', () => {
    const { manifests, generatedSecrets } = validManifestSet();

    // Missing both HATCHET_CLIENT_TOKEN and ARCHIMANCY_WORKFLOW_TOKEN_FILE on Hatchet schedule-control.
    const unwiredHatchet = manifests.map((manifest) => {
      if (manifest.kind !== 'Deployment' || Reflect.get(manifest.metadata as object, 'name') !== 'sample-schedule-control') {
        return manifest;
      }
      return {
        ...manifest,
        spec: {
          template: {
            spec: {
              volumes: [{
                name: 'scheduler-token-abc123',
                secret: { secretName: 'hatchet-client-config', items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }] },
              }],
              containers: [{
                name: 'schedule-control',
                volumeMounts: [{ name: 'scheduler-token-abc123', mountPath: '/var/run/secrets/archimancy/schedulers/abc123', readOnly: true }],
                env: [
                  { name: 'ARCHIMANCY_RUNTIME_ENDPOINT_FEED_CATALOG', value: 'http://sample-feed-catalog.sample-ns.svc:8080' },
                  { name: 'ARCHIMANCY_HATCHET_SCHEDULER_HOST_ABC123', value: 'hatchet-engine.sample-ns.svc:7070' },
                ],
              }],
            },
          },
        },
      };
    });
    expect(validateKubernetesManifestLinks(unwiredHatchet, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-schedule-control',
      }),
    );

    // ARCHIMANCY_WORKFLOW_TOKEN_FILE pointing outside mounted volumes + missing volume declaration.
    const unmountedTokenFile = [
      ...manifests,
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'broken-worker', namespace: 'sample-ns', labels: { 'archimancy.com/graph': 'sample-app' } },
        spec: {
          template: {
            spec: {
              volumes: [],
              containers: [{
                name: 'worker',
                volumeMounts: [{ name: 'ghost-vol', mountPath: '/var/run/secrets/archimancy/other', readOnly: true }],
                env: [{ name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: '/var/run/secrets/archimancy/workflow-token/token' }],
              }],
            },
          },
        },
      },
    ];
    const tokenFindings = validateKubernetesManifestLinks(unmountedTokenFile, { generatedSecrets });
    expect(tokenFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_VOLUME_MISSING',
      workloadIdentity: 'apps/v1:Deployment:sample-ns:broken-worker',
    }));
    expect(tokenFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_TOKEN_FILE_UNMOUNTED',
      workloadIdentity: 'apps/v1:Deployment:sample-ns:broken-worker',
    }));

    // Missing key on a known generated Secret.
    const wrongKeyManifests = manifests.map((manifest) =>
      manifest.kind === 'Deployment' && Reflect.get(manifest.metadata as object, 'name') === 'sample-snapshot-worker'
        ? {
            ...manifest,
            spec: {
              template: {
                spec: {
                  containers: [{
                    name: 'worker',
                    env: [{ name: 'ARCHIMANCY_CURSOR_SECRET', valueFrom: { secretKeyRef: { name: 'sample-app-web-cursor', key: 'wrong-key' } } }],
                  }],
                },
              },
            },
          }
        : manifest,
    );
    expect(validateKubernetesManifestLinks(wrongKeyManifests, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_SECRET_KEY_MISSING',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-snapshot-worker',
      }),
    );

    // Strict requireKnownSecrets catches unemitted Secret references.
    expect(
      validateKubernetesManifestLinks(manifests, { generatedSecrets, requireKnownSecrets: true }),
    ).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_SECRET_MISSING',
      message: expect.stringContaining('sample-ns/hatchet-client-config'),
    }));
  });

  it('fails closed when workloads in the same application mount conflicting ARCHIMANCY_CURSOR_SECRET Secrets', () => {
    const { manifests, generatedSecrets } = validManifestSet();
    const splitCursorManifests = manifests.map((manifest) =>
      manifest.kind === 'Deployment' && Reflect.get(manifest.metadata as object, 'name') === 'sample-alpha-http-query-receiver'
        ? {
            ...manifest,
            spec: {
              template: {
                spec: {
                  containers: [{
                    name: 'gateway',
                    env: [{
                      name: 'ARCHIMANCY_CURSOR_SECRET',
                      valueFrom: { secretKeyRef: { name: 'sample-app-gateway-cursor', key: 'key' } },
                    }],
                  }],
                },
              },
            },
          }
        : manifest,
    );
    const findings = validateKubernetesManifestLinks(splitCursorManifests, { generatedSecrets });
    expect(findings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH',
      workloadIdentity: 'application:sample-ns/sample-app',
      message: expect.stringContaining('sample-app-gateway-cursor:key'),
    }));
    expect(findings[0]?.message).toContain('sample-app-web-cursor:key');
  });

  it('fails closed when an internal runtime URL or HTTPRoute path contains Envoy-unsafe %2F%2F or :// in the URL path', () => {
    const { manifests, generatedSecrets } = validManifestSet();
    const unsafeEnvManifests = manifests.map((manifest) =>
      manifest.kind === 'Deployment' && Reflect.get(manifest.metadata as object, 'name') === 'sample-app'
        ? {
            ...manifest,
            spec: {
              template: {
                spec: {
                  containers: [{
                    name: 'app',
                    env: [
                      { name: 'ARCHIMANCY_CURSOR_SECRET', valueFrom: { secretKeyRef: { name: 'sample-app-web-cursor', key: 'key' } } },
                      { name: 'ARCHIMANCY_RUNTIME_CALL_URL', value: 'https://sample.example/__archimancy/v1/runtime/archimancy%3A%2F%2Fhttp%2Fapi%2Foperations%2Fask' },
                    ],
                  }],
                },
              },
            },
          }
        : manifest,
    );
    expect(validateKubernetesManifestLinks(unsafeEnvManifests, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-app',
      }),
    );

    const unsafeRouteManifests = manifests.map((manifest) =>
      manifest.kind === 'HTTPRoute'
        ? {
            ...manifest,
            spec: {
              rules: [{ matches: [{ path: { type: 'PathPrefix', value: '/__archimancy/v1/runtime/archimancy://http' } }] }],
            },
          }
        : manifest,
    );
    expect(validateKubernetesManifestLinks(unsafeRouteManifests, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
        workloadIdentity: 'gateway.networking.k8s.io/v1:HTTPRoute:sample-ns:sample-public',
      }),
    );
  });

  it('validates multi-scope consolidated workloads using ARCHIMANCY_SCOPE_<ID>__ prefixes consistently', () => {
    const { manifests, generatedSecrets } = validManifestSet();
    const namespace = 'sample-ns';
    const labels = { 'archimancy.com/graph': 'sample-app' };
    const scopeA = 'ARCHIMANCY_SCOPE_S84D3A60C3DB3__';
    const scopeB = 'ARCHIMANCY_SCOPE_S112233445566__';

    const makeConsolidatedWorkload = (
      env: readonly Record<string, unknown>[],
      volumeMounts: readonly Record<string, unknown>[] = [{
        name: 'workflow-token',
        mountPath: '/var/run/secrets/archimancy/workflow-token',
        readOnly: true,
      }],
    ): Record<string, unknown> => ({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sample-reactions', namespace, labels },
      spec: {
        template: {
          spec: {
            volumes: [{
              name: 'workflow-token',
              secret: {
                secretName: 'hatchet-client-config',
                items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }],
              },
            }],
            containers: [{
              name: 'runtime',
              volumeMounts,
              env,
            }],
          },
        },
      },
    });

    // 1. Valid multi-scope consolidated Deployment with scope-prefixed Hatchet credentials, endpoint, cursor secret, and mounted volume -> PASS.
    const validConsolidated = [
      ...manifests,
      makeConsolidatedWorkload([
        { name: `${scopeA}HATCHET_CLIENT_TOKEN`, valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
        { name: `${scopeA}ARCHIMANCY_WORKFLOW_TOKEN_FILE`, value: '/var/run/secrets/archimancy/workflow-token/token' },
        { name: `${scopeA}ARCHIMANCY_HATCHET_SCHEDULER_HOST_ABC123`, value: 'hatchet-engine.sample-ns.svc:7070' },
        { name: `${scopeA}ARCHIMANCY_RUNTIME_ENDPOINT_FEED_CATALOG`, value: 'http://sample-feed-catalog.sample-ns.svc:8080' },
        { name: `${scopeA}ARCHIMANCY_CURSOR_SECRET`, valueFrom: { secretKeyRef: { name: 'sample-app-web-cursor', key: 'key' } } },
      ]),
    ];
    expect(validateKubernetesManifestLinks(validConsolidated, { generatedSecrets })).toEqual([]);

    // 2. Scope-prefixed ARCHIMANCY_WORKFLOW_TOKEN_FILE pointing outside mounted volumes -> FAIL.
    const unmountedScopedTokenFile = [
      ...manifests,
      makeConsolidatedWorkload([
        { name: `${scopeA}HATCHET_CLIENT_TOKEN`, valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
        { name: `${scopeA}ARCHIMANCY_WORKFLOW_TOKEN_FILE`, value: '/var/run/secrets/archimancy/unmounted/token' },
      ]),
    ];
    expect(validateKubernetesManifestLinks(unmountedScopedTokenFile, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_TOKEN_FILE_UNMOUNTED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-reactions',
        message: expect.stringContaining(`${scopeA}ARCHIMANCY_WORKFLOW_TOKEN_FILE=/var/run/secrets/archimancy/unmounted/token`),
      }),
    );

    // 3. Consolidated Deployment mounting /var/run/secrets/archimancy/workflow-token with NO unprefixed or scope-prefixed token env -> FAIL.
    const unwiredMount = [
      ...manifests,
      makeConsolidatedWorkload([
        { name: `${scopeA}ARCHIMANCY_RUNTIME_ENDPOINT_FEED_CATALOG`, value: 'http://sample-feed-catalog.sample-ns.svc:8080' },
      ]),
    ];
    expect(validateKubernetesManifestLinks(unwiredMount, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-reactions',
      }),
    );

    // 4. Multi-scope Deployment where scope B sets scheduler host without its own (or unscoped) token env -> FAIL.
    const unwiredSecondScope = [
      ...manifests,
      makeConsolidatedWorkload([
        { name: `${scopeA}HATCHET_CLIENT_TOKEN`, valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
        { name: `${scopeA}ARCHIMANCY_WORKFLOW_TOKEN_FILE`, value: '/var/run/secrets/archimancy/workflow-token/token' },
        { name: `${scopeB}ARCHIMANCY_HATCHET_SCHEDULER_HOST_DEF456`, value: 'hatchet-engine.sample-ns.svc:7070' },
      ]),
    ];
    expect(validateKubernetesManifestLinks(unwiredSecondScope, { generatedSecrets })).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-reactions',
      }),
    );

    // 5. Scope-prefixed runtime endpoint missing Service & conflicting scoped cursor Secret both still fail closed.
    const brokenScopedRefs = [
      ...manifests,
      makeConsolidatedWorkload([
        { name: `${scopeA}ARCHIMANCY_WORKFLOW_TOKEN_FILE`, value: '/var/run/secrets/archimancy/workflow-token/token' },
        { name: `${scopeA}ARCHIMANCY_RUNTIME_ENDPOINT_MISSING`, value: 'http://missing-svc.sample-ns.svc:8080' },
        { name: `${scopeA}ARCHIMANCY_CURSOR_SECRET`, valueFrom: { secretKeyRef: { name: 'sample-app-other-cursor', key: 'key' } } },
      ]),
    ];
    const refFindings = validateKubernetesManifestLinks(brokenScopedRefs, { generatedSecrets });
    expect(refFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING',
      workloadIdentity: 'apps/v1:Deployment:sample-ns:sample-reactions',
    }));
    expect(refFindings).toContainEqual(expect.objectContaining({
      code: 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH',
      workloadIdentity: 'application:sample-ns/sample-app',
    }));
  });

  it('flags consolidated multi-isolate workloads whose memory limit falls below the isolate startup floor', () => {
    const makeConsolidated = (scopeCount: number, memoryLimit?: string) => ({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'neutral-reactions', namespace: 'sample-ns', labels: { 'archimancy.com/graph': 'sample-app' } },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'runtime',
              env: Array.from({ length: scopeCount }, (_, index) => ({
                name: `ARCHIMANCY_SCOPE_S00000000000${index}__ARCHIMANCY_DATABASE_URL`,
                value: 'postgres://unused',
              })),
              ...(memoryLimit ? { resources: { requests: { memory: '512Mi' }, limits: { memory: memoryLimit } } } : {}),
            }],
          },
        },
      },
    });

    // 4 scopes require at least 256 + 4 * 224 = 1152Mi (catches 1024Mi OOMKill!).
    expect(validateKubernetesManifestLinks([makeConsolidated(4, '1024Mi')])).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_CONSOLIDATED_MEMORY_UNDERSIZED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:neutral-reactions',
      }),
    );
    // Missing explicit limit falls back to namespace LimitRange 512Mi < 1152Mi -> also caught.
    expect(validateKubernetesManifestLinks([makeConsolidated(4)])).toContainEqual(
      expect.objectContaining({
        code: 'MANIFEST_LINK_CONSOLIDATED_MEMORY_UNDERSIZED',
        workloadIdentity: 'apps/v1:Deployment:sample-ns:neutral-reactions',
      }),
    );
    // 3 scopes in 1024Mi (floor 928Mi) and 4 scopes in 1280Mi (floor 1152Mi) both pass cleanly.
    expect(validateKubernetesManifestLinks([makeConsolidated(3, '1024Mi')])).toEqual([]);
    expect(validateKubernetesManifestLinks([makeConsolidated(4, '1280Mi')])).toEqual([]);
  });
});
