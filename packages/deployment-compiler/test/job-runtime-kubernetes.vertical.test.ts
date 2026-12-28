// typecast-file-boundary: renders TypeKro compositions into plain Kubernetes JSON for assertions.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { applicationEksProductTypeKroCompositions } from '@archimancy/deployment-typekro';
import { describe, expect, test } from 'vitest';
import {
  applicationKubernetesJobRuntimeContributor,
  applicationKubernetesJobRuntimeEnvironment,
  applicationKubernetesJobRuntimeRbacRules,
  applicationKubernetesJobRuntimeResourcePlan,
  kubernetesJobRuntimeContributorId,
  kubernetesJobRuntimeRbacVerbs,
} from '@archimancy/deployment-compiler/providers/job-runtime-kubernetes';
import { compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralProductSpec } from './fixtures/eks-product-spec.js';

const pinnedDigest = `sha256:${'a'.repeat(64)}`;
const pinnedImage = `registry.example.test/sample-jobs@${pinnedDigest}`;
const configDigest = `sha256:${'b'.repeat(64)}`;

describe('@archimancy/deployment-compiler/providers/job-runtime-kubernetes', () => {
  test('exports ./providers/job-runtime-kubernetes in package.json', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'),
    ) as { readonly exports: Readonly<Record<string, { readonly types: string; readonly import: string; readonly default: string }>> };
    expect(manifest.exports['./providers/job-runtime-kubernetes']).toEqual({
      types: './dist/kubernetes-job-runtime-contribution.d.ts',
      import: './dist/kubernetes-job-runtime-contribution.js',
      default: './dist/kubernetes-job-runtime-contribution.js',
    });
  });

  test('lowers least-privilege batch/v1 jobs RBAC and immutable image env via contributor', () => {
    expect(kubernetesJobRuntimeContributorId).toBe('@archimancy/deployment-compiler/providers/job-runtime-kubernetes');
    expect(kubernetesJobRuntimeRbacVerbs).toEqual(['create', 'get', 'delete']);
    expect(applicationKubernetesJobRuntimeRbacRules()).toEqual([
      { apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] },
    ]);

    const allocation = {
      implementationId: 'impl-job-runtime',
      configurationDigest: configDigest,
      namespace: 'sample-staging',
      name: 'sample-jobs',
      serviceAccountName: 'sample-jobs-sa',
      image: pinnedImage,
      ttlSecondsAfterFinished: 3600,
    };
    const contribution = applicationKubernetesJobRuntimeResourcePlan(allocation);
    expect(contribution.nodes.map((node) => node.kind === 'externalProvider' ? node.spec.resourceType : node.kind)).toEqual([
      'kubernetes/v1/ServiceAccount',
      'kubernetes/rbac.authorization.k8s.io/v1/Role',
      'kubernetes/rbac.authorization.k8s.io/v1/RoleBinding',
    ]);
    const roleNode = contribution.nodes[1];
    const bindingNode = contribution.nodes[2];
    expect(roleNode?.kind === 'externalProvider' ? roleNode.spec.configuration : undefined).toMatchObject({
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: {
        name: 'sample-jobs',
        namespace: 'sample-staging',
        annotations: { 'archimancy.com/job-runtime-image': pinnedImage },
      },
      rules: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] }],
    });
    expect(bindingNode?.kind === 'externalProvider' ? bindingNode.spec.configuration : undefined).toMatchObject({
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'sample-jobs' },
      subjects: [{ kind: 'ServiceAccount', name: 'sample-jobs-sa', namespace: 'sample-staging' }],
    });
    expect(contribution.physicalClaims).toHaveLength(3);
    expect(contribution.edges).toEqual([
      { from: 'impl-job-runtime.service-account', to: 'impl-job-runtime.role-binding', relationship: 'requiresReady' },
      { from: 'impl-job-runtime.role', to: 'impl-job-runtime.role-binding', relationship: 'requiresReady' },
    ]);

    expect(applicationKubernetesJobRuntimeEnvironment(allocation)).toEqual({
      ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'sample-staging',
      ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
      ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-jobs-sa',
      ARCHIMANCY_JOB_RUNTIME_TTL_SECONDS: '3600',
    });
    expect(applicationKubernetesJobRuntimeEnvironment({
      namespace: 'sample-staging',
      serviceAccountName: 'sample-jobs-sa',
      image: pinnedImage,
    })).toEqual({
      ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'sample-staging',
      ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
      ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-jobs-sa',
    });

    const contributor = applicationKubernetesJobRuntimeContributor([allocation]);
    expect(contributor.id).toBe(kubernetesJobRuntimeContributorId);
    expect(contributor.providers).toEqual([
      { package: '@archimancy/archimancy', export: 'JobRuntime.kubernetes', version: '0.1.0' },
    ]);
    const contributed = contributor.contribute(
      {
        id: 'impl-job-runtime',
        identity: {
          provider: { package: '@archimancy/archimancy', export: 'JobRuntime.kubernetes', version: '0.1.0' },
          configurationDigest: configDigest,
        },
        lifecycle: 'application',
        readiness: 'archimancy.job-runtime.kubernetes.readiness/v1alpha1',
        runtimeAdapter: '@archimancy/runtime-kubernetes/job-runtime',
        configuration: { kind: 'kubernetes-job-runtime' },
      } as never,
      [],
    );
    expect(contributed).toEqual(contribution);

    // Rejects mutable tags, empty repository names, whitespace, duplicate allocations, and mismatched bindings.
    expect(() => applicationKubernetesJobRuntimeResourcePlan({ ...allocation, image: 'registry.example.test/sample-jobs:latest' }))
      .toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => applicationKubernetesJobRuntimeResourcePlan({ ...allocation, image: `@${pinnedDigest}` }))
      .toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => applicationKubernetesJobRuntimeResourcePlan({ ...allocation, image: `registry.example.test/sample jobs@${pinnedDigest}` }))
      .toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => applicationKubernetesJobRuntimeContributor([allocation, allocation]))
      .toThrow(/KUBERNETES_JOB_RUNTIME_ALLOCATION_DUPLICATE/u);
    expect(() => contributor.contribute(
      {
        id: 'impl-job-runtime',
        identity: {
          provider: { package: '@archimancy/archimancy', export: 'JobRuntime.kubernetes', version: '0.1.0' },
          configurationDigest: `sha256:${'c'.repeat(64)}`,
        },
        lifecycle: 'application',
        readiness: 'archimancy.job-runtime.kubernetes.readiness/v1alpha1',
        runtimeAdapter: '@archimancy/runtime-kubernetes/job-runtime',
        configuration: { kind: 'kubernetes-job-runtime' },
      } as never,
      [],
    )).toThrow(/KUBERNETES_JOB_RUNTIME_SELECTED_BINDING_INVALID/u);
  });

  test('wires product.job-runtime RBAC composition and bindings into compileApplicationEksProductPlan', async () => {
    const outputs = neutralPlatformOutputs();

    // Omitted when uses.jobRuntime is not declared.
    const withoutJobs = compileApplicationEksProductPlan(outputs, neutralProductSpec());
    expect(withoutJobs.plan.resources.some(({ id }) => id === 'product.job-runtime')).toBe(false);
    expect(withoutJobs.bindings.jobRuntime).toBeUndefined();

    // Enabled cleanly when uses.jobRuntime === 'kubernetes' with immutable image digest.
    const withJobs = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'sample-job-runner',
        serviceAccount: 'sample-job-runner-sa',
        image: pinnedImage,
        ttlSecondsAfterFinished: 600,
      },
    }));
    const planned = withJobs.plan.resources.find(({ id }) => id === 'product.job-runtime');
    expect(planned).toMatchObject({
      service: 'typekro',
      resourceType: 'composition',
      configuration: { composition: 'eks-product-job-runtime', afterResourceIds: ['product.tenant'] },
    });
    expect(withJobs.bindings.jobRuntime).toEqual({
      kind: 'kubernetes',
      namespace: 'guestbook-staging',
      name: 'sample-job-runner',
      serviceAccount: 'sample-job-runner-sa',
      role: 'sample-job-runner',
      roleBinding: 'sample-job-runner',
      image: pinnedImage,
      rbacRules: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] }],
      env: {
        ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'guestbook-staging',
        ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
        ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-job-runner-sa',
        ARCHIMANCY_JOB_RUNTIME_TTL_SECONDS: '600',
      },
    });
    expect(readApplicationEksProductBindings(JSON.stringify(withJobs.bindings))?.jobRuntime)
      .toEqual(withJobs.bindings.jobRuntime);

    // Rejects invalid bindings via readApplicationEksProductBindings.
    const tampered = {
      ...withJobs.bindings,
      jobRuntime: { ...withJobs.bindings.jobRuntime, image: 'registry.example.test/sample-jobs:latest' },
    };
    expect(() => readApplicationEksProductBindings(JSON.stringify(tampered)))
      .toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    for (const invalidImage of [`@${pinnedDigest}`, `registry.example.test/sample jobs@${pinnedDigest}`]) {
      expect(() => readApplicationEksProductBindings(JSON.stringify({
        ...withJobs.bindings,
        jobRuntime: { ...withJobs.bindings.jobRuntime, image: invalidImage },
      }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    }

    // Renders TypeKro composition to exact ServiceAccount + Role + RoleBinding.
    const composition = applicationEksProductTypeKroCompositions['eks-product-job-runtime'];
    if (!composition) throw new Error('Expected eks-product-job-runtime composition.');
    const configuration = planned?.configuration as { readonly spec: unknown };
    const declarations = await composition.render({
      resourceId: 'product.job-runtime',
      spec: configuration.spec,
      output: (value) => value,
      plan: { strict: false },
    });
    const rendered = declarations.map(({ props }) => JSON.parse(JSON.stringify(props.resource)) as Record<string, unknown>);
    expect(rendered.map((item) => item.kind).sort()).toEqual(['Role', 'RoleBinding', 'ServiceAccount']);
    const renderedAccount = rendered.find((item) => item.kind === 'ServiceAccount');
    const renderedRole = rendered.find((item) => item.kind === 'Role');
    const renderedBinding = rendered.find((item) => item.kind === 'RoleBinding');
    expect(renderedAccount).toMatchObject({
      kind: 'ServiceAccount',
      metadata: { name: 'sample-job-runner-sa', namespace: 'guestbook-staging' },
    });
    expect(renderedRole).toMatchObject({
      kind: 'Role',
      metadata: {
        name: 'sample-job-runner',
        namespace: 'guestbook-staging',
        annotations: { 'archimancy.com/job-runtime-image': pinnedImage },
      },
      rules: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] }],
    });
    expect(renderedBinding).toMatchObject({
      kind: 'RoleBinding',
      metadata: { name: 'sample-job-runner', namespace: 'guestbook-staging' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'sample-job-runner' },
      subjects: [{ kind: 'ServiceAccount', name: 'sample-job-runner-sa', namespace: 'guestbook-staging' }],
    });

    // Rejects misconfigurations loudly.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      jobRuntime: { image: pinnedImage },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: 'registry.example.test/sample-jobs:v1' },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage, ttlSecondsAfterFinished: -1 },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
  });
});
