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
  defaultKubernetesJobPodServiceAccountName,
  kubernetesJobRuntimeContributorId,
  kubernetesJobRuntimeRbacVerbs,
  resolvePinnedContainerImageDigest,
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
    const derivedWorkerSa = defaultKubernetesJobPodServiceAccountName('sample-jobs-sa');
    expect(derivedWorkerSa).toBe('sample-jobs-sa-worker');
    expect(derivedWorkerSa).not.toBe('sample-jobs-sa');
    const longEndingInWorker = `${'a'.repeat(56)}-worker`;
    const derivedFromLong = defaultKubernetesJobPodServiceAccountName(longEndingInWorker);
    expect(derivedFromLong).not.toBe(longEndingInWorker);
    expect(derivedFromLong.length).toBeLessThanOrEqual(63);

    const contribution = applicationKubernetesJobRuntimeResourcePlan(allocation);
    expect(contribution.nodes.map((node) => node.kind === 'externalProvider' ? node.spec.resourceType : node.kind)).toEqual([
      'kubernetes/v1/ServiceAccount',
      'kubernetes/v1/ServiceAccount',
      'kubernetes/rbac.authorization.k8s.io/v1/Role',
      'kubernetes/rbac.authorization.k8s.io/v1/RoleBinding',
    ]);
    const workerSaNode = contribution.nodes[1];
    const roleNode = contribution.nodes[2];
    const bindingNode = contribution.nodes[3];
    expect(workerSaNode?.kind === 'externalProvider' ? workerSaNode.spec.configuration : undefined).toMatchObject({
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      automountServiceAccountToken: false,
      metadata: { name: 'sample-jobs-sa-worker', namespace: 'sample-staging' },
    });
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
    expect(contribution.physicalClaims).toHaveLength(4);
    expect(contribution.edges).toEqual([
      { from: 'impl-job-runtime.service-account', to: 'impl-job-runtime.role-binding', relationship: 'requiresReady' },
      { from: 'impl-job-runtime.role', to: 'impl-job-runtime.role-binding', relationship: 'requiresReady' },
    ]);

    expect(applicationKubernetesJobRuntimeEnvironment({
      ...allocation,
      jobServiceAccountName: derivedWorkerSa,
    })).toEqual({
      ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'sample-staging',
      ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
      ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-jobs-sa-worker',
      ARCHIMANCY_JOB_RUNTIME_TTL_SECONDS: '3600',
    });
    expect(applicationKubernetesJobRuntimeEnvironment({
      namespace: 'sample-staging',
      jobServiceAccountName: 'sample-jobs-sa-worker',
      image: pinnedImage,
    })).toEqual({
      ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'sample-staging',
      ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
      ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-jobs-sa-worker',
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

    // Rejects same submitter & job-pod SA, mutable tags, empty repository names, whitespace, duplicate allocations, and mismatched bindings.
    expect(() => applicationKubernetesJobRuntimeResourcePlan({ ...allocation, jobServiceAccountName: 'sample-jobs-sa' }))
      .toThrow(/must differ from submitter serviceAccountName/u);
    expect(() => applicationKubernetesJobRuntimeEnvironment({
      namespace: 'sample-staging',
      serviceAccountName: 'sample-jobs-sa',
      jobServiceAccountName: 'sample-jobs-sa',
      image: pinnedImage,
    })).toThrow(/must differ from submitter serviceAccountName/u);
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
      jobServiceAccount: 'sample-job-runner-sa-worker',
      role: 'sample-job-runner',
      roleBinding: 'sample-job-runner',
      image: pinnedImage,
      rbacRules: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] }],
      env: {
        ARCHIMANCY_JOB_RUNTIME_NAMESPACE: 'guestbook-staging',
        ARCHIMANCY_JOB_RUNTIME_IMAGE: pinnedImage,
        ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-job-runner-sa-worker',
        ARCHIMANCY_JOB_RUNTIME_TTL_SECONDS: '600',
      },
    });
    expect(withJobs.bindings.jobRuntime?.serviceAccount).not.toBe(withJobs.bindings.jobRuntime?.jobServiceAccount);
    expect(withJobs.bindings.jobRuntime?.env.ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT)
      .toBe(withJobs.bindings.jobRuntime?.jobServiceAccount);
    expect(readApplicationEksProductBindings(JSON.stringify(withJobs.bindings))?.jobRuntime)
      .toEqual(withJobs.bindings.jobRuntime);

    // Rejects invalid bindings via readApplicationEksProductBindings.
    const tampered = {
      ...withJobs.bindings,
      jobRuntime: { ...withJobs.bindings.jobRuntime, image: 'registry.example.test/sample-jobs:latest' },
    };
    expect(() => readApplicationEksProductBindings(JSON.stringify(tampered)))
      .toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...withJobs.bindings,
      jobRuntime: { ...withJobs.bindings.jobRuntime, jobServiceAccount: 'sample-job-runner-sa' },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...withJobs.bindings,
      jobRuntime: {
        ...withJobs.bindings.jobRuntime,
        env: { ...withJobs.bindings.jobRuntime?.env, ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: 'sample-job-runner-sa' },
      },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    for (const invalidImage of [`@${pinnedDigest}`, `registry.example.test/sample jobs@${pinnedDigest}`]) {
      expect(() => readApplicationEksProductBindings(JSON.stringify({
        ...withJobs.bindings,
        jobRuntime: { ...withJobs.bindings.jobRuntime, image: invalidImage },
      }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
    }

    // Renders TypeKro composition to distinct submitter SA + tokenless worker SA + Role + RoleBinding.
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
    expect(rendered.map((item) => item.kind).sort()).toEqual(['Role', 'RoleBinding', 'ServiceAccount', 'ServiceAccount']);
    const renderedAccounts = rendered.filter((item) => item.kind === 'ServiceAccount');
    const renderedSubmitter = renderedAccounts.find((item) => (item.metadata as Record<string, unknown>).name === 'sample-job-runner-sa');
    const renderedWorker = renderedAccounts.find((item) => (item.metadata as Record<string, unknown>).name === 'sample-job-runner-sa-worker');
    const renderedRole = rendered.find((item) => item.kind === 'Role');
    const renderedBindings = rendered.filter((item) => item.kind === 'RoleBinding');
    expect(renderedSubmitter).toMatchObject({
      kind: 'ServiceAccount',
      metadata: { name: 'sample-job-runner-sa', namespace: 'guestbook-staging' },
    });
    expect(renderedWorker).toMatchObject({
      kind: 'ServiceAccount',
      automountServiceAccountToken: false,
      metadata: { name: 'sample-job-runner-sa-worker', namespace: 'guestbook-staging' },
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
    expect(renderedBindings).toHaveLength(1);
    expect(renderedBindings[0]).toMatchObject({
      kind: 'RoleBinding',
      metadata: { name: 'sample-job-runner', namespace: 'guestbook-staging' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'sample-job-runner' },
      subjects: [{ kind: 'ServiceAccount', name: 'sample-job-runner-sa', namespace: 'guestbook-staging' }],
    });
    // Zero RoleBindings reference the unprivileged worker pod ServiceAccount.
    expect(
      renderedBindings.flatMap((binding) => (binding.subjects as { name?: string }[] | undefined) ?? [])
        .some((subject) => subject.name === 'sample-job-runner-sa-worker'),
    ).toBe(false);

    // Composition rejects equal submitter and worker pod ServiceAccounts.
    await expect(composition.render({
      resourceId: 'product.job-runtime',
      spec: {
        ...(configuration.spec as Record<string, unknown>),
        jobServiceAccountName: 'sample-job-runner-sa',
      },
      output: (value) => value,
      plan: { strict: false },
    })).rejects.toThrow(/must differ from submitter serviceAccountName/u);

    // Rejects misconfigurations loudly.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      jobRuntime: { image: pinnedImage },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage, serviceAccount: 'same-sa', jobServiceAccount: 'same-sa' },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID.*must differ/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: 'registry.example.test/sample-jobs:v1' },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage, ttlSecondsAfterFinished: -1 },
    }))).toThrow(/PRODUCT_JOB_RUNTIME_INVALID/u);
  });

  test('supports binding jobRuntime.jobServiceAccount in spec.objects.workloads without duplicating or elevating the submitter SA', async () => {
    const outputs = neutralPlatformOutputs();
    const bucket = outputs.retained.buckets.find(({ id }) => id === 'objects-alpha');
    expect(bucket).toBeDefined();

    const { plan } = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'sample-job-runner',
        serviceAccount: 'sample-job-runner-sa',
        jobServiceAccount: 'sample-job-worker-sa',
        image: pinnedImage,
      },
      objects: {
        bucket: 'objects-alpha',
        workloads: [
          {
            serviceAccount: 'sample-job-worker-sa',
            provisionServiceAccount: false,
            operations: ['get', 'head', 'put'],
          },
          {
            serviceAccount: 'sample-web-sa',
            provisionServiceAccount: true,
            operations: ['get'],
          },
        ],
      },
    }));

    const workerRole = plan.resources.find(({ id }) => id === 'product.objects-role.sample-job-worker-sa');
    expect(workerRole?.configuration).toEqual({
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [
        { effect: 'Allow', actions: ['s3:GetObject', 's3:PutObject'], resources: [`${bucket?.arn}/staging/*`] },
        { effect: 'Allow', actions: ['s3:ListBucket'], resources: [bucket?.arn], conditions: { StringLike: { 's3:prefix': ['staging/*'] } } },
        {
          effect: 'Allow',
          actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
          resources: [outputs.retained.encryptionKeyArn],
          conditions: { StringEquals: { 'kms:ViaService': 's3.us-east-1.amazonaws.com' } },
        },
      ],
    });

    const workerAssociation = plan.resources.find(({ id }) => id === 'product.objects-pod-identity.sample-job-worker-sa');
    expect(workerAssociation?.configuration).toEqual({
      clusterName: outputs.cluster.name,
      namespace: 'guestbook-staging',
      serviceAccount: 'sample-job-worker-sa',
      roleResourceId: 'product.objects-role.sample-job-worker-sa',
      afterResourceIds: ['product.tenant', 'product.job-runtime'],
    });

    const webAssociation = plan.resources.find(({ id }) => id === 'product.objects-pod-identity.sample-web-sa');
    expect(webAssociation?.configuration).toEqual({
      clusterName: outputs.cluster.name,
      namespace: 'guestbook-staging',
      serviceAccount: 'sample-web-sa',
      roleResourceId: 'product.objects-role.sample-web-sa',
      afterResourceIds: ['product.tenant'],
    });

    // typecast: tenant composition JSON spec checked for podIdentity and serviceAccounts.
    const tenantSpec = plan.resources.find(({ id }) => id === 'product.tenant')?.configuration.spec as {
      serviceAccounts: string[];
      podIdentity: boolean;
    };
    expect(tenantSpec).toMatchObject({
      serviceAccounts: ['sample-web-sa'],
      podIdentity: true,
    });

    // Render tenant NetworkPolicy to confirm allow-pod-identity-agent covers job worker pods.
    const tenantComposition = applicationEksProductTypeKroCompositions['eks-product-tenant'];
    if (!tenantComposition) throw new Error('Expected eks-product-tenant composition.');
    const tenantDeclarations = await tenantComposition.render({
      resourceId: 'product.tenant',
      spec: tenantSpec,
      output: (value) => value,
      plan: { strict: false },
    });
    const tenantResources = tenantDeclarations.map(
      ({ props }) => JSON.parse(JSON.stringify(props.resource)) as Record<string, unknown>,
    );
    expect(tenantResources.some(
      (resource) =>
        resource.kind === 'NetworkPolicy'
        && (resource.metadata as Record<string, unknown>).name === 'allow-pod-identity-agent',
    )).toBe(true);
    expect(tenantResources.some(
      (resource) =>
        resource.kind === 'ServiceAccount'
        && (resource.metadata as Record<string, unknown>).name === 'sample-job-worker-sa',
    )).toBe(false);

    // Fails closed if submitter jobRuntime.serviceAccount is granted object access.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'sample-job-runner',
        serviceAccount: 'sample-job-runner-sa',
        jobServiceAccount: 'sample-job-worker-sa',
        image: pinnedImage,
      },
      objects: {
        bucket: 'objects-alpha',
        workloads: [{
          serviceAccount: 'sample-job-runner-sa',
          provisionServiceAccount: false,
          operations: ['get'],
        }],
      },
    }))).toThrow(/PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT.*submitter jobRuntime\.serviceAccount/u);

    // Fails closed if provisionServiceAccount: true duplicates the SA created by product.job-runtime.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'sample-job-runner',
        serviceAccount: 'sample-job-runner-sa',
        jobServiceAccount: 'sample-job-worker-sa',
        image: pinnedImage,
      },
      objects: {
        bucket: 'objects-alpha',
        workloads: [{
          serviceAccount: 'sample-job-worker-sa',
          provisionServiceAccount: true,
          operations: ['get'],
        }],
      },
    }))).toThrow(/PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT.*already provisioned by product\.job-runtime/u);
  });

  test('resolves build-time @sha256 image digests in eks-product-plan while failing closed on unpinned tags or conflicts', () => {
    const outputs = neutralPlatformOutputs();
    const resolvedDigest = `sha256:${'c'.repeat(64)}`;
    const tagRef = 'registry.example.test:5000/sample-jobs:v1.2.3';
    const expectedPinned = `registry.example.test:5000/sample-jobs@${resolvedDigest}`;

    // Resolves tag + bare sha256 digest (preserving registry port).
    expect(resolvePinnedContainerImageDigest(tagRef, 'jobRuntime.image', { [tagRef]: resolvedDigest }))
      .toBe(expectedPinned);
    // Resolves tag + full matching repo@sha256 ref.
    expect(resolvePinnedContainerImageDigest(tagRef, 'jobRuntime.image', { [tagRef]: expectedPinned }))
      .toBe(expectedPinned);
    // Passes already-pinned reference unchanged (and accepts matching digest map entry).
    expect(resolvePinnedContainerImageDigest(pinnedImage, 'jobRuntime.image', { [pinnedImage]: pinnedDigest }))
      .toBe(pinnedImage);

    // End-to-end compileApplicationEksProductPlan uses resolved pinned digest in bindings & env.
    const compiled = compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'sample-job-runner',
        image: tagRef,
        resolvedImageDigests: { [tagRef]: resolvedDigest },
      },
    }));
    expect(compiled.bindings.jobRuntime?.image).toBe(expectedPinned);
    expect(compiled.bindings.jobRuntime?.env.ARCHIMANCY_JOB_RUNTIME_IMAGE).toBe(expectedPinned);

    // Fails closed when tag has no digest entry, invalid digest, wrong repo, or conflicts with pinned ref.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: tagRef, resolvedImageDigests: {} },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: tagRef, resolvedImageDigests: { [tagRef]: 'latest' } },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: tagRef, resolvedImageDigests: { [tagRef]: `registry.example.test:5000/other@${resolvedDigest}` } },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_CONFLICT/u);
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage, resolvedImageDigests: { [pinnedImage]: resolvedDigest } },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_CONFLICT/u);
    // Rejects repository mismatch even when the digest itself matches an already-pinned image ref.
    expect(() => compileApplicationEksProductPlan(outputs, neutralProductSpec({
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage, resolvedImageDigests: { [pinnedImage]: `registry.example.test/other@${pinnedDigest}` } },
    }))).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_CONFLICT/u);
    // Ignores inherited prototype keys cleanly via Object.hasOwn.
    expect(() => resolvePinnedContainerImageDigest('toString', 'jobRuntime.image', {})).toThrow(/KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED/u);
  });
});
