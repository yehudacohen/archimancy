// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deriveApplicationGraphFoundation, type ApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { applicationWorkflowGatewayRuntimeBinding } from '../src/application-workflow-gateway-provider.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('v0.8 function-native schedule discovery', () => {
	it('lowers a transparent workflow callback to the canonical durable-start target', async () => {
		const discovered = await discoverApplicationGraphWithExports(
			new URL('./fixtures/v08-schedule-durable-pass-through.ts', import.meta.url).pathname,
			'scheduleDurablePassThrough',
		);
		expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
		if (!discovered.ok) return;
		const node = discovered.value.graph.nodes.find(
			(candidate) =>
				candidate.kind === 'schedule'
				&& candidate.definition.id === 'workspace.refresh-schedule.v1',
		);
		expect(node).toMatchObject({
			kind: 'schedule',
			target: {
				kind: 'durableStart',
				durable: {
					kind: 'workflow',
					nodeId: 'workflow.workspace.refresh.v1',
				},
				contract: {
					name: 'workspace.refresh',
					version: 'v1',
				},
				input: { kind: 'scheduleInput' },
			},
		});
		expect(node && node.kind === 'schedule' ? node.handler : undefined).toBeUndefined();
		const kubernetesGraph = {
			...discovered.value.graph,
			nodes: [...discovered.value.graph.nodes, {
				id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
				interface: 'WorkflowGateway', implementation: 'kubernetes-workflow-gateway', config: { kind: 'kubernetes-workflow-gateway' },
			}],
		} as ApplicationGraph;
		const gateway = generatedApplicationFetchGatewayModules(
			kubernetesGraph,
			{ surface: 'schedules' },
		);
		expect(gateway?.files['gateway.generated.ts']).toContain('startScheduledWorkflow');
		const source = gateway?.files['gateway.generated.ts'] ?? '';
		const localGraph = {
			...discovered.value.graph,
			nodes: [...discovered.value.graph.nodes, {
				id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
				interface: 'WorkflowGateway', implementation: 'local-workflow-gateway', config: { kind: 'local-workflow-gateway' },
			}],
		} as ApplicationGraph;
		const localWorkflowGateway = applicationWorkflowGatewayRuntimeBinding(localGraph);
		expect(localWorkflowGateway).toBeDefined();
		if (!localWorkflowGateway) {
			throw new Error('Expected the local workflow gateway provider binding.');
		}
		const localSource = generatedApplicationFetchGatewayModules(localGraph, {
			surface: 'schedules',
			workflowGateway: localWorkflowGateway,
		})?.files['gateway.generated.ts'] ?? '';
		expect(localSource).toContain("return requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN')");
		expect(localSource).toContain("resolveArchimancyLocalWorkflowGatewayEndpoint(endpoint, requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'))");
		expect(localSource).not.toContain("ARCHIMANCY_DEPLOYMENT_TARGET === 'local' || process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local'");
		expect(localSource).not.toContain('ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE');
		expect(source).toContain('ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE');
		expect(source).not.toContain("resolveArchimancyLocalWorkflowGatewayEndpoint(endpoint, requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'))");
		expect(source).not.toContain('const hatchetScheduleRuntimes');
		// Execute the emitted cleanup with controlled handles for the declared
		// runtimes. An absent provider must not produce an unbound disposer.
		const cleanup = source.slice(source.lastIndexOf('export async function closeArchimancyGateway()'));
		// static-import-exception: Evaluate freshly emitted gateway cleanup with controlled runtime handles; a static module would bypass generated cleanup.
		const module = await import(`data:text/javascript,${encodeURIComponent(`
export const closed = [];
const disposeAwsScheduleRuntime = undefined;
const disposeKubernetesScheduleRuntime = undefined;
const awsScheduleRunner = undefined;
const awsScheduleRuntime = undefined;
const kubernetesScheduleRuntime = undefined;
const localScheduleRuntime = { async stop() { closed.push('local'); } };
${cleanup}`)}`);
		await expect(module.closeArchimancyGateway()).resolves.toBeUndefined();
		expect(module.closed).toEqual(['local']);
		// A Local target declares no AWS or Kubernetes scheduler disposers, so its cleanup must not name them: the
		// cleanup runs here with exactly the names the Local gateway source declares.
		const localTarget = generatedApplicationFetchGatewayModules(localGraph, {
			surface: 'schedules', executionTarget: 'local', workflowGateway: localWorkflowGateway,
		})?.files['gateway.generated.ts'] ?? '';
		expect(localTarget).not.toContain('disposeAwsScheduleRuntime');
		expect(localTarget).not.toContain('disposeKubernetesScheduleRuntime');
		const localCleanup = localTarget.slice(localTarget.lastIndexOf('export async function closeArchimancyGateway()'));
		// static-import-exception: Evaluate freshly emitted Local gateway cleanup with the names its source declares.
		const localModule = await import(`data:text/javascript,${encodeURIComponent(`
export const closed = [];
const awsScheduleRunner = undefined;
const awsScheduleRuntime = undefined;
const kubernetesScheduleRuntime = undefined;
const localScheduleRuntime = { async stop() { closed.push('local'); } };
${localCleanup}`)}`);
		await expect(localModule.closeArchimancyGateway()).resolves.toBeUndefined();
		expect(localModule.closed).toEqual(['local']);
		expect(Object.keys(gateway?.files ?? {})).not.toEqual(
			expect.arrayContaining([expect.stringMatching(/^schedule-.*\.generated\.ts$/u)]),
		);
	}, 30_000);

  it('publishes reachable schedules with qualified scheduler dependencies', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      new URL('./fixtures/v08-schedule-app.ts', import.meta.url).pathname,
      'scheduleProof',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    expect(discovered.value.scheduleExports).toEqual([
      { name: 'Cleanup', id: 'evidence.cleanup.v1' },
			{ name: 'DefaultPoll', id: 'source.default-poll.v1' },
      { name: 'PollSource', id: 'source.poll.v1' },
    ]);
    expect(discovered.value.actorExports).toEqual([
      { name: 'Workspace', actorId: 'workspace.v1' },
    ]);
    expect(discovered.value.graph.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'schedule.evidence.cleanup.v1',
        kind: 'schedule',
        scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
        providerBindings: [
          expect.objectContaining({
            provider: expect.objectContaining({
              interface: 'AcquisitionProvider',
              nodeId: 'provider.acquisition-provider.v1alpha1.primary',
            }),
            operation: expect.objectContaining({
              member: 'acquire',
              runtime: expect.objectContaining({
                module: '@archimancy/notifications/runtime',
                export: 'deliverApplicationNotification',
              }),
            }),
          }),
        ],
      }),
      expect.objectContaining({
        id: 'schedule.source.poll.v1',
        kind: 'schedule',
        scheduler: {
          interface: 'Scheduler',
          nodeId: 'provider.scheduler.v1alpha1.source-polling',
        },
        providerBindings: [
          expect.objectContaining({
            provider: expect.objectContaining({
              interface: 'AcquisitionProvider',
              nodeId: 'provider.acquisition-provider.v1alpha1.primary',
            }),
            operation: expect.objectContaining({ member: 'acquire' }),
          }),
        ],
      }),
			expect.objectContaining({
				id: 'schedule.source.default-poll.v1',
				kind: 'schedule',
				definition: expect.objectContaining({
					overlapBy: expect.objectContaining({ source: expect.stringContaining('sourceBindingId') }),
				}),
			}),
      expect.objectContaining({
        id: 'provider.scheduler',
        kind: 'provider',
        implementation: 'target-selected',
      }),
      expect.objectContaining({
        id: 'provider.scheduler.v1alpha1.source-polling',
        kind: 'provider',
        implementation: 'hatchet-scheduler',
      }),
      expect.objectContaining({
        id: 'actor.workspace.v1',
        kind: 'actor',
        providerBindings: [
          expect.objectContaining({
            provider: expect.objectContaining({
              interface: 'AcquisitionProvider',
              nodeId: 'provider.acquisition-provider.v1alpha1.primary',
            }),
          }),
        ],
      }),
      expect.objectContaining({
        id: 'streamProcessor.reconcile-source-polling',
        kind: 'streamProcessor',
        applicationScheduleBindings: [{
          identifier: 'PollSource',
          schedule: { nodeId: 'schedule.source.poll.v1' },
          scheduler: {
            interface: 'Scheduler',
            nodeId: 'provider.scheduler.v1alpha1.source-polling',
          },
        }],
      }),
    ]));
    expect(discovered.value.graph.providerRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({ consumer: { nodeId: 'schedule.evidence.cleanup.v1' }, interface: 'Scheduler' }),
      expect.objectContaining({ consumer: { nodeId: 'schedule.source.poll.v1' }, interface: 'Scheduler' }),
    ]));
    expect(discovered.value.graph.edges).toContainEqual({
      from: { nodeId: 'provider.acquisition-provider.v1alpha1.primary' },
      to: { nodeId: 'schedule.evidence.cleanup.v1' },
      relationship: 'provides',
    });
    expect(discovered.value.graph.edges).toEqual(expect.arrayContaining([
      {
        from: { nodeId: 'streamProcessor.reconcile-source-polling' },
        to: { nodeId: 'schedule.source.poll.v1' },
        relationship: 'dependsOn',
      },
      {
        from: { nodeId: 'provider.scheduler.v1alpha1.source-polling' },
        to: { nodeId: 'streamProcessor.reconcile-source-polling' },
        relationship: 'provides',
      },
    ]));
    expect(deriveApplicationGraphFoundation(discovered.value.graph).runtimeAccess).toEqual(expect.arrayContaining([
      expect.objectContaining({
        consumer: expect.objectContaining({ nodeId: 'streamProcessor.reconcile-source-polling' }),
        target: expect.objectContaining({
          operation: 'schedule.configure',
          capabilityId: 'provider.scheduler.v1alpha1.source-polling',
          scope: { kind: 'resource', resourceId: 'schedule.source.poll.v1' },
        }),
      }),
      expect.objectContaining({
        consumer: expect.objectContaining({ nodeId: 'streamProcessor.reconcile-source-polling' }),
        target: expect.objectContaining({
          operation: 'schedule.unschedule',
          capabilityId: 'provider.scheduler.v1alpha1.source-polling',
        }),
      }),
      expect.objectContaining({
        consumer: expect.objectContaining({ nodeId: 'streamProcessor.reconcile-source-polling' }),
        target: {
          operation: 'network.connect',
          capabilityId: 'framework.schedule-control.schedule-proof',
          scope: { kind: 'resource', resourceId: 'schedule-control.schedule-proof' },
        },
      }),
    ]));
    const artifacts = await emitGeneratedApplicationReactive({
      graph: discovered.value.graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-schedule-callback-')),
      entrypoint: new URL('./fixtures/v08-schedule-app.ts', import.meta.url).pathname,
      executionTarget: 'kubernetes',
    });
    const processorArtifact = artifacts.find(
      (artifact) => artifact.kind === 'streamProcessorWorker',
    );
    expect(processorArtifact).toMatchObject({ name: 'schedule-proof-reconcile-source-polling' });
    const processorSource = await readFile(
      join(dirname(processorArtifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );
    expect(processorSource).toContain('createRemoteApplicationScheduleHandle');
    expect(processorSource).toContain('generated:source.poll.v1.input');
    expect(processorSource).toContain('installApplicationInvocationAdmissionResolver');
    expect(processorSource).toContain('handle: invokeAdmittedHandler');
    expect(processorSource).toContain("requiredEnv('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT')");
    expect(processorSource).toContain('source.poll.v1');
    expect(processorSource).not.toContain('.profile(');
    expect(processorSource).not.toContain('.provide(');
    const processorResources = JSON.stringify(processorArtifact?.resources);
    expect(processorResources).toContain('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT');
    expect(processorResources).toContain('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
    expect(discovered.value.graph.edges).toContainEqual({
      from: { nodeId: 'provider.acquisition-provider.v1alpha1.primary' },
      to: { nodeId: 'actor.workspace.v1' },
      relationship: 'provides',
    });
    const gateway = generatedApplicationFetchGatewayModules(discovered.value.graph);
    expect(gateway?.files['gateway.generated.ts']).toContain("installLocalApplicationScheduleRuntime");
    expect(gateway?.files['gateway.generated.ts']).toContain("ARCHIMANCY_DEPLOYMENT_TARGET === 'local'");
    expect(gateway?.files['gateway.generated.ts']).not.toContain('createKubernetesApplicationScheduleRuntime');
    expect(gateway?.files['gateway.generated.ts']).not.toContain('createAwsApplicationScheduleRuntime');
    expect(gateway?.files['gateway.generated.ts']).not.toContain('@archimancy/runtime-kubernetes');
    expect(gateway?.files['gateway.generated.ts']).not.toContain('@archimancy/runtime-aws');
    expect(gateway?.files['gateway.generated.ts']).toContain('installApplicationInvocationAdmissionResolver');
    expect(gateway?.files['gateway.generated.ts']).toContain('admissionRunner: scheduleAdmissionRunner');
    expect(gateway?.files['gateway.generated.ts']).toContain('createApplicationAdmissionObservationV1');
    expect(gateway?.files['gateway.generated.ts']).toContain("event: 'archimancy-schedule-admission'");
    expect(gateway?.files['gateway.generated.ts']).toContain("transport: 'schedule'");
    expect(gateway?.files['gateway.generated.ts']).not.toContain('evidence: { admission }');
    expect(gateway?.files['gateway.generated.ts']).not.toContain('/__archimancy/v1/internal/schedules/occurrences');
    expect(gateway?.files['gateway.generated.ts']).not.toContain("requiredEnv('ARCHIMANCY_SCHEDULE_DATABASE_URL')");
    expect(gateway?.files['gateway.generated.ts']).not.toContain('disposeAwsScheduleRuntime');
    expect(gateway?.files['gateway.generated.ts']).toContain('evidence.cleanup.v1');
    expect(gateway?.files['gateway.generated.ts']).toContain('source.poll.v1');
    expect(gateway?.files['gateway.generated.ts']).not.toContain('createHatchetApplicationScheduleRuntime');
    expect(gateway?.files['gateway.generated.ts']).toContain('provider.scheduler.v1alpha1.source-polling');
    expect(gateway?.files['gateway.generated.ts']).toContain("schedulerNodeId === 'provider.scheduler'");
    const generatedSources = Object.values(gateway?.files ?? {}).join('\n');
    expect(generatedSources).toContain('overlapBy: createCallback_schedule_overlap_key_');
    expect(generatedSources).toContain('sourceBindingId');
    expect(generatedSources).toContain('@archimancy/notifications/runtime');
    expect(generatedSources).toContain('deliverApplicationNotification');
    expect(generatedSources).not.toContain('.profile(');
    expect(generatedSources).not.toContain('.provide(');
    expect(generatedSources).not.toContain('.inject(');
    expect(generatedSources).not.toContain('platform.installation.spec');
    expect(generatedSources).toContain('binding.on["acquire"]');
    // typecast: negative graph fixture removes runtime metadata after validation.
    const missingRuntimeGraph = {
      ...discovered.value.graph,
      nodes: discovered.value.graph.nodes.map((node) =>
        node.kind !== 'schedule' || node.id !== 'schedule.evidence.cleanup.v1'
          ? node
          : {
              ...node,
              providerBindings: node.providerBindings?.map((binding) => ({
                ...binding,
                ...(binding.operation
                  ? { operation: { member: binding.operation.member } }
                  : {}),
              })),
            }),
    } as ApplicationGraph;
    expect(() => generatedApplicationFetchGatewayModules(missingRuntimeGraph))
      .toThrow(/Application schedule evidence\.cleanup\.v1 provider binding acquire has no public static runtime operation/);
    // typecast: negative graph fixture removes the operation after validation.
    const operationLessGraph = {
      ...missingRuntimeGraph,
      nodes: missingRuntimeGraph.nodes.map((node) =>
        node.kind !== 'schedule' || node.id !== 'schedule.evidence.cleanup.v1'
          ? node
          : {
              ...node,
              providerBindings: node.providerBindings?.map(
                ({ operation: _operation, ...binding }) => binding,
              ),
            }),
    } as ApplicationGraph;
    expect(() => generatedApplicationFetchGatewayModules(operationLessGraph))
      .toThrow(/Application schedule evidence\.cleanup\.v1 provider binding acquire has no public static runtime operation/);
  }, 60_000);
});
