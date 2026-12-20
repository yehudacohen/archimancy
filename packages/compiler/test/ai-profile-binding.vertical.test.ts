// typecast-file-boundary: Generated contract extraction parses only compiler-produced JSON before executing the bounded provider-selection bootstrap.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { AI, AIBackend } from '@archimancy/ai';
import { app, applicationGraphFor, config, EventLog, IdentityProvider } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { materializeInstallationValue } from '@archimancy/deployment-compiler/installation-materialization';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';

it.each([undefined, 'inference'] as const)('emits profile-only AI (%s) without ambient assembly selection', async qualification => {
  const application = app('profile-only-agent', { namespace: 'profile-only-agent' });
  const inference = qualification ? AI.named(qualification) : AI;
  application.profile('development', profile => profile.provide(inference, AI.envoy({
    provision: false,
    versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: { assistant: { fallback: 'disabled', backends: [AIBackend.openAICompatible('local', {
      endpoint: config.env.url('PROFILE_AI_ENDPOINT'), model: config.env('PROFILE_AI_MODEL'), allowInsecureHttp: true,
    })] } },
  })));
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'profile-only-agent', subject: 'test', audience: ['profile-only-agent'],
    catalogRevision: 'test', authorityRevision: 'test',
  }));
  application.provide(EventLog, EventLog.jetStream({
    name: 'profile-only-events', provision: false, servers: ['nats://events.example.test:4222'],
  }));
  const records = pgTable('profile_agent_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('application', { schema: { records }, migrations: { path: './drizzle' } });
  const Record = application.model(records, { name: 'Record', database });
  const identity = application.serviceIdentity('assistant');
  identity.can(Record.create);
  application.gateway('tools', { commands: [Record.create], authorizeCommand: async () => true, deployment: { namespace: 'profile-only-agent', cursorSecret: { name: 'profile-agent-cursor', key: 'key' } } });
  application.agent('assistant', {
    identity, model: AI.model('assistant', { capabilities: [AI.chat], ...(qualification ? { inference: AI.named(qualification) } : {}) }),
    instructions: 'Return the admitted answer.', tools: [Record.create],
  }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
  const authored = applicationGraphFor(application);
  if (!authored) throw new Error('Missing authored graph');
  const unchanged = JSON.stringify(authored);
  const plan = application.implementationPlan('development');
  const authoredAgent = authored.nodes.find(node => node.kind === 'aiAgent');
  if (authoredAgent?.kind !== 'aiAgent') throw new Error('Missing authored agent');
  expect(() => applicationDeploymentGraphForImplementationPlan({ ...authored,
    nodes: [...authored.nodes, { ...authoredAgent, id: authoredAgent.inference.nodeId }],
  }, plan)).toThrow('collides with semantic node');
  if (qualification) {
    expect(() => applicationDeploymentGraphForImplementationPlan(authored, { ...plan,
      bindings: plan.bindings.map(binding => ({ ...binding, capability: { ...binding.capability, interface: 'AI' } })),
    })).toThrow('requires a versioned interface');
  }
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan, {
    configuration: { PROFILE_AI_ENDPOINT: 'http://127.0.0.1:8017/v1', PROFILE_AI_MODEL: 'qualified-local-model' },
  });
  const agent = graph.nodes.find(node => node.kind === 'aiAgent');
  if (agent?.kind !== 'aiAgent') throw new Error('Missing agent');
  expect(graph.nodes.find(node => node.id === agent.inference.nodeId)).toMatchObject({
    kind: 'provider', interface: 'AI', implementation: 'envoy-ai-gateway',
  });
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-profile-agent-'));
  try {
    const [artifact] = await emitGeneratedApplicationAgents({ graph, outDir, entrypoint: import.meta.filename });
    if (!artifact) throw new Error('Missing agent artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    const hoisted = [...source.matchAll(/^const __archimancyJson\d+ = .+;$/gmu)].map(match => match[0]).join('\n');
    const contractJson = source.match(/^const contract = (.+);$/mu)?.[1];
    if (!contractJson) throw new Error('Missing generated contract');
    const contract = runInNewContext(`${hoisted}\n(${contractJson})`);
    const start = source.indexOf('function selectedProviderValue(');
    const end = source.indexOf('const runtimeQueries =', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const selected = runInNewContext(`${source.slice(start, end)}\n({ selectedProvider, selectedBackend, selectedRoute });`, {
      contract, materializeDeploymentInstallationValue: materializeInstallationValue,
      requiredEnv(name: string) { throw new Error(`Unexpected ambient assembly dependency: ${name}`); },
    });
    expect(selected.selectedProvider.provision).toBe(false);
    expect(selected.selectedBackend).toMatchObject({ endpoint: 'http://127.0.0.1:8017/v1', model: 'qualified-local-model' });
    expect(selected.selectedRoute.concreteModel).toBe('qualified-local-model');
    expect(JSON.stringify(artifact.resources)).not.toContain('ARCHIMANCY_AI_GATEWAY_MANAGED_URL');
    expect(JSON.stringify(authored)).toBe(unchanged);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 60_000);
