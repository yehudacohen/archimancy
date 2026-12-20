// typecast-file-boundary: Negative fixtures deliberately cross the public
// EventLog server contract to prove construction rejects non-string sources.
import {
  type ApplicationProviderConfigString,
  app,
  applicationGraphFor,
  command,
  config,
  EventLog,
  secret,
} from '@archimancy/archimancy';
import { entity, type } from '@archimancy/archimancy/dsl';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applicationModelCommandRegistrar } from '../src/application-models.js';

const eventLogAdapter = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@archimancy/runtime-nats/event-log', () => ({
  async createJetStreamEventLog(options: unknown) {
    eventLogAdapter.calls.push(options);
    return {
      async verify() {},
      async publish(envelope: { readonly id: string }) {
        return {
          stream: 'CONFIGURED_EVENTS',
          sequence: 1,
          duplicate: false,
          subject: 'configured.commands',
          messageId: envelope.id,
        };
      },
      async consumerLag() { return { pending: 0, ackPending: 0, redelivered: 0 }; },
      async drain() {},
    };
  },
}));

const ConfiguredRecord = entity('ConfiguredRecord', {
  spec: type({ workspaceId: 'string' }),
  status: type({ phase: 'string?' }),
});
const RecordConfigured = command('configured.record.create.v1', {
  input: type({ workspaceId: 'string' }),
  output: type({ accepted: 'boolean' }),
});

afterEach(() => {
  eventLogAdapter.calls.length = 0;
  vi.unstubAllEnvs();
});

describe('application EventLog configuration', () => {
  it('retains and materializes a required typed JetStream server source', () => {
    const application = app('configured-event-log', { namespace: 'application' });
    const configuredEventLog = EventLog.jetStream({
      name: 'configured-events',
      provision: false,
      servers: [config.env('EVENT_LOG_SERVER')],
      streamOwnership: 'application',
      streamRetentionPolicy: 'delete',
    });
    application.provide(EventLog, configuredEventLog);
    application.profile('starter', (profile) => {
      profile.provide(EventLog, configuredEventLog);
    });

    const plan = application.implementationPlan('starter');
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored application graph.');
    const implementation = plan.implementations.find(
      ({ identity }) => identity.capability.interface === 'EventLog@v1alpha1',
    );
    expect(implementation?.configuration).toMatchObject({
      kind: 'nats-jetstream',
      servers: [{
        apiVersion: 'archimancy.configurationBinding/v1alpha1',
        kind: 'config',
        reference: 'EVENT_LOG_SERVER',
        required: true,
        source: 'environment',
        valueType: 'string',
      }],
      streamOwnership: 'application',
      streamRetentionPolicy: 'delete',
    });
    expect(JSON.stringify(plan)).not.toContain('nats://127.0.0.1:31422');
    expect(authored.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'EventLog',
    )).toMatchObject({
      config: {
        servers: [{
          apiVersion: 'archimancy.configurationBinding/v1alpha1',
          kind: 'config',
          reference: 'EVENT_LOG_SERVER',
          required: true,
          source: 'environment',
          valueType: 'string',
        }],
      },
    });

    expect(() => applicationDeploymentGraphForImplementationPlan(
      authored,
      plan,
      { configuration: {} },
    )).toThrow(/Required application configuration EVENT_LOG_SERVER is not set/u);

    const selected = applicationDeploymentGraphForImplementationPlan(
      authored,
      plan,
      { configuration: { EVENT_LOG_SERVER: 'nats://127.0.0.1:31422' } },
    );
    const provider = selected.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'EventLog',
    );
    expect(provider).toMatchObject({
      config: {
        kind: 'nats-jetstream',
        servers: ['nats://127.0.0.1:31422'],
        streamOwnership: 'application',
        streamRetentionPolicy: 'delete',
      },
    });
    expect(JSON.stringify(selected)).not.toContain('EVENT_LOG_SERVER');
  });

  it('selects and materializes only the active profile server array', async () => {
    const application = app('profiled-event-log', { namespace: 'application' });
    application.profile('starter', (profile) => {
      profile.provide(EventLog, EventLog.jetStream({
        provision: false,
        servers: [config.env('STARTER_EVENT_LOG_SERVER')],
      }));
    });
    application.profile('dedicated', (profile) => {
      profile.provide(EventLog, EventLog.jetStream({
        provision: false,
        servers: [
          config.env('DEDICATED_EVENT_LOG_SERVER_A'),
          config.env('DEDICATED_EVENT_LOG_SERVER_B'),
        ],
      }));
    });
    const Record = application.model(ConfiguredRecord, {
      schema: { transactions: 'required' },
    });
    const register = applicationModelCommandRegistrar(Record);
    if (!register) throw new Error('Expected profiled model command registrar.');
    const commandBinding = register(
      RecordConfigured,
      { key: ({ workspaceId }) => workspaceId },
      async () => ({ accepted: true }),
    );
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected profiled authored graph.');

    const starter = applicationDeploymentGraphForImplementationPlan(
      authored,
      application.implementationPlan('starter'),
      { configuration: { STARTER_EVENT_LOG_SERVER: 'nats://starter.example.test:4222' } },
    );
    expect(selectedEventLogRuntimeServers(starter)).toEqual([
      'nats://starter.example.test:4222',
    ]);
    vi.stubEnv(
      'ARCHIMANCY_NATS_SERVERS',
      selectedEventLogRuntimeEnvironment(starter),
    );
    await expect(commandBinding.send(
      { workspaceId: 'workspace-1' },
      { id: 'profiled-command-1' },
    )).resolves.toMatchObject({
      messageId: 'profiled-command-1',
      phase: 'transportAcknowledged',
    });
    expect(eventLogAdapter.calls).toEqual([expect.objectContaining({
      servers: ['nats://starter.example.test:4222'],
    })]);

    const dedicated = applicationDeploymentGraphForImplementationPlan(
      authored,
      application.implementationPlan('dedicated'),
      { configuration: {
        DEDICATED_EVENT_LOG_SERVER_A: 'nats://dedicated-a.example.test:4222',
        DEDICATED_EVENT_LOG_SERVER_B: 'nats://dedicated-b.example.test:4222',
      } },
    );
    expect(selectedEventLogRuntimeServers(dedicated)).toEqual([
      'nats://dedicated-a.example.test:4222',
      'nats://dedicated-b.example.test:4222',
    ]);

    expect(() => applicationDeploymentGraphForImplementationPlan(
      authored,
      application.implementationPlan('dedicated'),
      { configuration: { DEDICATED_EVENT_LOG_SERVER_A: 'nats://dedicated-a.example.test:4222' } },
    )).toThrow(/Required application configuration DEDICATED_EVENT_LOG_SERVER_B is not set/u);
  });

  it('uses only the materialized runtime server for direct model-command publication', async () => {
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', '["nats://127.0.0.1:31422"]');
    const binding = configuredCommandBinding();

    await expect(binding.send(
      { workspaceId: 'workspace-1' },
      { id: 'command-1' },
    )).resolves.toMatchObject({ messageId: 'command-1', phase: 'transportAcknowledged' });

    expect(eventLogAdapter.calls).toEqual([expect.objectContaining({
      servers: ['nats://127.0.0.1:31422'],
    })]);
    expect(JSON.stringify(eventLogAdapter.calls)).not.toContain('EVENT_LOG_SERVER');
  });

  it('preserves authored literal servers for direct model-command publication', async () => {
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', '');
    const binding = configuredCommandBinding(['nats://authored.example.test:4222']);

    await binding.send(
      { workspaceId: 'workspace-1' },
      { id: 'command-1' },
    );

    expect(eventLogAdapter.calls).toEqual([expect.objectContaining({
      servers: ['nats://authored.example.test:4222'],
    })]);
  });

  it.each([
    ['', /Missing required event-log binding ARCHIMANCY_NATS_SERVERS/u],
    [JSON.stringify([config.env('EVENT_LOG_SERVER')]), /must be a JSON array of non-empty URLs/u],
  ])('fails closed before a direct publish effect for runtime server value %j', async (runtimeServers, error) => {
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', runtimeServers);
    const binding = configuredCommandBinding();

    const sent = binding.send(
      { workspaceId: 'workspace-1' },
      { id: 'command-1' },
    );
    await expect(sent).rejects.toThrow(error);
    // A workload with a broken binding cannot publish until it is redeployed: a permanent refusal.
    await expect(sent).rejects.toMatchObject({ code: 'archimancy-eventlog-binding-invalid', retryable: false });
    expect(eventLogAdapter.calls).toHaveLength(0);
  });

  it.each([
    ['portable CEL', ['$', '{schema.spec.eventLogServer}'].join('')],
    ['serialized TypeKro', '__KUBERNETES_REF___schema___spec.eventLogServer__'],
  ])('does not forward a %s installation reference as a direct server', async (_label, portableServer) => {
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', '');
    const binding = configuredCommandBinding([portableServer]);

    await expect(binding.send(
      { workspaceId: 'workspace-1' },
      { id: 'command-1' },
    )).rejects.toThrow(/Missing required event-log binding ARCHIMANCY_NATS_SERVERS/u);
    expect(eventLogAdapter.calls).toHaveLength(0);
  });

  it.each([
    ['portable CEL', ['$', '{schema.spec.eventLogServer}'].join('')],
    ['serialized TypeKro', '__KUBERNETES_REF___schema___spec.eventLogServer__'],
  ])('preserves a %s installation reference under selected graph authority but rejects its runtime environment', async (_label, portableServer) => {
    const application = app('portable-selected-event-log');
    const configuredEventLog = EventLog.jetStream({
      provision: false,
      servers: [portableServer],
    });
    application.provide(EventLog, configuredEventLog);
    application.profile('starter', (profile) => {
      profile.provide(EventLog, configuredEventLog);
    });
    const Record = application.model(ConfiguredRecord, {
      schema: { transactions: 'required' },
    });
    const register = applicationModelCommandRegistrar(Record);
    if (!register) throw new Error('Expected portable-reference model command registrar.');
    register(
      RecordConfigured,
      { key: ({ workspaceId }) => workspaceId },
      async () => ({ accepted: true }),
    );
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected portable-reference authored graph.');

    const selected = applicationDeploymentGraphForImplementationPlan(
      authored,
      application.implementationPlan('starter'),
      { configuration: {} },
    );

    expect(selectedEventLogRuntimeServers(selected)).toEqual([portableServer]);
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', selectedEventLogRuntimeEnvironment(selected));
    const binding = configuredCommandBinding();
    await expect(binding.send({ workspaceId: 'workspace-1' }, { id: 'selected-symbolic-command' }))
      .rejects.toThrow(/ARCHIMANCY_NATS_SERVERS/u);
    expect(eventLogAdapter.calls).toHaveLength(0);
  });

  it.each([
    '${schema.spec.eventLogServer}', '__KUBERNETES_REF___schema___spec.eventLogServer__',
  ])('rejects a selected typed configuration materialized to %s before publication', async (server) => {
    const application = app('selected-marker-configuration');
    const eventLog = EventLog.jetStream({ provision: false, servers: [config.env('EVENT_SERVER')] });
    application.provide(EventLog, eventLog);
    application.profile('starter', (profile) => { profile.provide(EventLog, eventLog); });
    const Record = application.model(ConfiguredRecord, { schema: { transactions: 'required' } });
    const register = applicationModelCommandRegistrar(Record);
    if (!register) throw new Error('Expected configured command registrar.');
    const binding = register(RecordConfigured, { key: ({ workspaceId }) => workspaceId }, async () => ({ accepted: true }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph.');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('starter'), {
      configuration: { EVENT_SERVER: server },
    });
    expect(selectedEventLogRuntimeServers(selected)).toEqual([server]);
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', selectedEventLogRuntimeEnvironment(selected));
    await expect(binding.send({ workspaceId: 'workspace-1' }, { id: 'configured-marker-command' }))
      .rejects.toThrow(/ARCHIMANCY_NATS_SERVERS/u);
    expect(eventLogAdapter.calls).toHaveLength(0);
  });

  it('does not treat an authored profile fallback as direct runtime authority', async () => {
    const application = app('literal-profiled-event-log');
    const PrimaryEventLog = EventLog.named('primary');
    application.profile('starter', (profile) => {
      profile.provide(PrimaryEventLog, EventLog.jetStream({
        provision: false,
        servers: ['nats://starter.example.test:4222'],
      }));
    });
    application.profile('dedicated', (profile) => {
      profile.provide(PrimaryEventLog, EventLog.jetStream({
        provision: false,
        servers: [
          'nats://dedicated-a.example.test:4222',
          'nats://dedicated-b.example.test:4222',
        ],
      }));
    });
    application.defaults({ eventLog: application.inject(PrimaryEventLog) });
    const Record = application.model(ConfiguredRecord, {
      schema: { transactions: 'required' },
    });
    const register = applicationModelCommandRegistrar(Record);
    if (!register) throw new Error('Expected literal-profile model command registrar.');
    const binding = register(
      RecordConfigured,
      { key: ({ workspaceId }) => workspaceId },
      async () => ({ accepted: true }),
    );
    vi.stubEnv('ARCHIMANCY_NATS_SERVERS', '');

    await expect(binding.send(
      { workspaceId: 'workspace-1' },
      { id: 'command-1' },
    )).rejects.toThrow(/Missing required event-log binding ARCHIMANCY_NATS_SERVERS/u);
    expect(eventLogAdapter.calls).toHaveLength(0);
  });

  it('rejects empty, typed non-string and Secret JetStream server sources', () => {
    expect(() => EventLog.jetStream({ servers: [] }))
      .toThrow(/must be a non-empty array/u);
    expect(() => EventLog.jetStream({
      servers: [config.env('EVENT_LOG_SERVER', {
        kubernetes: {
          configMapKeyRef: {
            name: 'event-log-runtime',
            namespace: 'application',
            key: 'servers',
          },
        },
      })],
    })).not.toThrow();
    for (const server of [
      '',
      config.env.integer('EVENT_LOG_PORT'),
      config.env.url('EVENT_LOG_URL'),
      config.env.optional('EVENT_LOG_OPTIONAL_SERVER'),
      secret.env('EVENT_LOG_CREDENTIAL'),
    ]) {
      expect(() => EventLog.jetStream({ servers: [server as never] }))
        .toThrow(/EventLog\.jetStream\(\{ servers \}\) entry 0/u);
    }
  });

  it('rejects malformed raw EventLog providers at token and app admission', () => {
    const invalidServers = [
      [],
      [''],
      [config.env.optional('OPTIONAL_EVENT_LOG_SERVER')],
      [config.env.integer('EVENT_LOG_PORT')],
      [secret.env('EVENT_LOG_CREDENTIAL')],
      [{
        apiVersion: 'archimancy.configurationBinding/v1alpha1',
        kind: 'config',
        source: 'not-environment',
        reference: 'EVENT_LOG_SERVER',
        valueType: 'string',
        required: true,
      }],
      [{
        apiVersion: 'archimancy.configurationBinding/v1alpha1',
        kind: 'config',
        source: 'environment',
        reference: '',
        valueType: 'string',
        required: true,
      }],
      [{
        apiVersion: 'archimancy.configurationBinding/v1alpha1',
        kind: 'config',
        source: 'environment',
        reference: 'EVENT_LOG_SERVER',
        valueType: 'string',
        required: true,
        default: 'nats://ambient-fallback.example.test:4222',
      }],
      [{
        apiVersion: 'archimancy.configurationBinding/v1alpha1',
        kind: 'config',
        source: 'environment',
        reference: 'EVENT_LOG_SERVER',
        valueType: 'string',
        required: true,
        kubernetes: { configMapKeyRef: { name: '', key: '' } },
      }],
    ];
    for (const servers of invalidServers) {
      const provider = { kind: 'nats-jetstream', servers };
      expect(EventLog.accepts?.(provider)).toBe(false);
      const application = app('invalid-raw-event-log');
      expect(() => application.provide(EventLog, provider as never))
        .toThrow(/does not match the bounded v0\.3 Kubernetes-native provider contract/u);
      const defaultApplication = app('invalid-default-event-log');
      expect(() => defaultApplication.defaults({ eventLog: provider as never }))
        .toThrow(/requires a NATS JetStream EventLog provider or qualified binding/u);
      const profileApplication = app('invalid-profile-event-log');
      expect(() => profileApplication.provide(EventLog, {
        kind: 'application-provider-selection',
        selector: 'deployment.profile',
        cases: { invalid: provider },
        default: {
          kind: 'nats-jetstream',
          servers: ['nats://valid.example.test:4222'],
        },
      } as never)).toThrow(/profile EventLog branches must each satisfy the event-log contract/u);
    }
  });
});

function selectedEventLogRuntimeServers(
  graph: NonNullable<ReturnType<typeof applicationGraphFor>>,
): readonly string[] {
  return JSON.parse(selectedEventLogRuntimeEnvironment(graph)) as readonly string[];
}

function selectedEventLogRuntimeEnvironment(
  graph: NonNullable<ReturnType<typeof applicationGraphFor>>,
): string {
  const requirement = graph.providerRequirements.find(
    (candidate) => candidate.purpose === 'eventLog',
  );
  const binding = graph.providerBindings.find(
    (candidate) => candidate.requirement === requirement?.id,
  );
  const servers = binding?.runtime.env?.ARCHIMANCY_NATS_SERVERS;
  if (!servers) throw new Error('Expected selected EventLog runtime servers.');
  return servers;
}

function configuredCommandBinding(
  servers: readonly ApplicationProviderConfigString[] = [config.env('EVENT_LOG_SERVER')],
) {
  const application = app('configured-command-event-log', { namespace: 'application' });
  application.provide(EventLog, EventLog.jetStream({
    name: 'configured-events',
    provision: false,
    servers,
    streamOwnership: 'application',
    streamRetentionPolicy: 'delete',
  }));
  const Record = application.model(ConfiguredRecord, {
    schema: { transactions: 'required' },
  });
  const register = applicationModelCommandRegistrar(Record);
  if (!register) throw new Error('Expected configured model command registrar.');
  return register(
    RecordConfigured,
    { key: ({ workspaceId }) => workspaceId },
    async () => ({ accepted: true }),
  );
}
