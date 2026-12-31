import { app, EventLog, Queue } from '@archimancy/archimancy';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { describe, expect, it } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { AgenticPlatform, agenticProfilesWith } from '../src/profiles.js';

const pinnedImage = `registry.example.test/sample-jobs@sha256:${'a'.repeat(64)}`;

describe('aws-platform opt-in JobRuntime.kubernetes profile wiring', () => {
  it('omits JobRuntime by default and binds JobRuntime.kubernetes only when opted in', () => {
    const outputs = neutralPlatformOutputs();
    const { bindings: compiledBindings } = compileApplicationEksProductPlan(outputs, {
      product: 'entries',
      environment: 'staging',
      databases: [{ id: 'primary' }],
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: {
        name: 'entries-job-runner',
        serviceAccount: 'entries-job-runner',
        jobServiceAccount: 'entries-job-worker',
        image: pinnedImage,
      },
    });
    const bindings = {
      ...compiledBindings,
      registry: {
        accountId: '123456789012',
        region: 'us-east-1',
        repositoryPrefix: 'entries',
      },
    };

    const withoutJobRuntime = app('entries', { namespace: bindings.namespace });
    withoutJobRuntime.include(agenticProfilesWith({ platform: { bindings } }));
    const baselinePlan = withoutJobRuntime.implementationPlan('aws-platform');
    expect(
      baselinePlan.implementations.some((row) => row.identity.capability.interface === 'JobRuntime@v1alpha1'),
    ).toBe(false);

    const events = EventLog.jetStream({
      name: 'entries-events',
      namespace: bindings.namespace,
    });
    const withJobRuntime = app('entries', { namespace: bindings.namespace });
    withJobRuntime.include(agenticProfilesWith({
      platform: {
        bindings,
        jobRuntime: (platform) => platform.jobRuntime({
          queue: Queue.jetStream({ eventLog: events }),
          events,
          maximumConcurrency: 4,
        }),
      },
    }));
    const optedInPlan = withJobRuntime.implementationPlan('aws-platform');
    const jobRuntimeImpl = optedInPlan.implementations.find(
      (row) => row.identity.capability.interface === 'JobRuntime@v1alpha1',
    );
    expect(jobRuntimeImpl).toMatchObject({
      runtimeAdapter: '@archimancy/runtime-kubernetes/job-runtime',
      deploymentContributor: '@archimancy/deployment-compiler/providers/job-runtime-kubernetes',
      configuration: {
        kind: 'kubernetes-job-runtime',
        namespace: bindings.namespace,
        maximumConcurrency: 4,
      },
    });
  });

  it('fails closed when bindings.jobRuntime or bindings.registry is missing', () => {
    const outputs = neutralPlatformOutputs();
    const { bindings: noJobsBindings } = compileApplicationEksProductPlan(outputs, {
      product: 'entries',
      environment: 'staging',
      databases: [{ id: 'primary' }],
    });
    const events = EventLog.jetStream({
      name: 'entries-events',
      namespace: noJobsBindings.namespace,
    });
    expect(() =>
      AgenticPlatform.jobRuntime(
        noJobsBindings,
        { application: 'entries', namespace: noJobsBindings.namespace },
        { queue: Queue.jetStream({ eventLog: events }), events },
      ),
    ).toThrow(/PRODUCT_JOB_RUNTIME_BINDING_UNRESOLVED/u);

    const { bindings: withJobsBindings } = compileApplicationEksProductPlan(outputs, {
      product: 'entries',
      environment: 'staging',
      databases: [{ id: 'primary' }],
      uses: { jobRuntime: 'kubernetes' },
      jobRuntime: { image: pinnedImage },
    });
    const { registry: _omitted, ...withoutRegistry } = withJobsBindings;
    expect(() =>
      AgenticPlatform.jobRuntime(
        withoutRegistry,
        { application: 'entries', namespace: withJobsBindings.namespace },
        { queue: Queue.jetStream({ eventLog: events }), events },
      ),
    ).toThrow(/PRODUCT_REGISTRY_BINDING_UNRESOLVED/u);
  });
});
