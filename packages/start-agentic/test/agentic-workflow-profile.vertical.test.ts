// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app } from '@archimancy/archimancy';
import { discoverApplicationGraph } from '@archimancy/compiler';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationWorkflows } from '../../compiler/src/application-workflows/index.js';
import { workflowContract } from '../../compiler/src/application-workflows/contracts.js';

const profiles = ['starter', 'developer', 'dedicated', 'external'] as const;

describe('Agentic workflow profile lowering', () => {
  it('lowers the real Agentic pack onto Rivet workflows for starter, developer, and dedicated profiles', async () => {
    const selection = app('c214-selection', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    selection.include(agenticProfilesWith({}) as never);
    for (const profile of profiles) expect(() => selection.implementationPlan(profile)).not.toThrow();
    expect(() => selection.implementationPlan('unknown' as never)).toThrow();
    for (const profile of ['starter', 'developer', 'dedicated'] as const) {
      const workflowProvider = selection.implementationPlan(profile).implementations.find(
        implementation => implementation.identity.provider.export === 'WorkflowEngine.rivet',
      );
      expect(workflowProvider).toMatchObject({
        configuration: {
          kind: 'rivet-workflows',
          pool: 'workflows',
        },
      });
    }

    const dir = await mkdtemp(join(tmpdir(), 'archimancy-agentic-workflow-rivet-profile-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
const application = app('c214-profile', {
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});
application.include(agenticProfilesWith({}));
const Run = workflow('c214.profile-check.v1', {
  input: type({ id: 'string' }),
  output: type({ done: 'boolean' }),
});
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`);
      const discovered = await discoverApplicationGraph(entrypoint, 'application');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;
      const provider = discovered.value.nodes.find(
        node => node.kind === 'provider'
          && node.id === 'provider.workflow-engine.v1alpha1.primary',
      );
      expect(provider?.kind).toBe('provider');
      if (provider?.kind !== 'provider') return;
      const profile = provider.config?.profile;
      expect(profile).toMatchObject({ selectedBy: 'schema.spec.profile', descriptor: { variants: profiles } });
      const branches = profile && typeof profile === 'object' && !Array.isArray(profile)
        ? Reflect.get(profile, 'branches')
        : undefined;
      expect(branches).toHaveLength(profiles.length);
      expect((branches as readonly Record<string, unknown>[]).map(branch => branch.variant).sort())
        .toEqual([...profiles].sort());
      expect((branches as readonly Record<string, unknown>[]).every(branch => branch.provenance === 'application')).toBe(true);
      for (const variant of ['starter', 'developer', 'dedicated'] as const) {
        const branch = (branches as readonly Record<string, unknown>[]).find(item => item.variant === variant);
        expect(branch?.config).toMatchObject({ kind: 'rivet-workflows', pool: 'workflows' });
      }

      const artifacts = await emitGeneratedApplicationWorkflows({
        graph: discovered.value,
        outDir: join(dir, 'dist'),
        entrypoint,
      });
      expect(artifacts).toHaveLength(1);
      const artifact = artifacts[0];
      const deployment = artifact?.resources.find(resource => resource.kind === 'Deployment');
      expect(deployment).toBeDefined();
      const spec = deployment?.spec as Record<string, unknown> | undefined;
      const template = spec?.template as Record<string, unknown> | undefined;
      const pod = template?.spec as Record<string, unknown> | undefined;
      const initContainers = pod?.initContainers as readonly Record<string, unknown>[] | undefined;
      expect(initContainers ?? []).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('enforces exhaustive Hatchet profile and fail-closed runtime credential bindings when all variants use Hatchet', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-agentic-workflow-profile-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { AgenticExternal } from '@archimancy/start-agentic';
import { type } from 'arktype';
const application = app('c214-profile', {
  spec: type({
    name: 'string',
    profile: "'starter' | 'developer' | 'dedicated' | 'external'",
    'providers?': type({
      'workflows?': type({
        hostPort: 'string',
        apiUrl: 'string',
        tokenSecretName: 'string',
        'tokenKey?': 'string',
      }),
    }),
  }),
  status: type({ ready: 'boolean' }),
});
const profileContext = { application: 'c214-profile', namespace: 'c214-profile-system' };
const hatchetStarter = () => WorkflowEngine.hatchet({
  name: 'c214-profile-workflows',
  namespace: profileContext.namespace,
  provision: true,
  mode: 'stack',
  apiUrl: 'http://hatchet-api.c214-profile-system.svc:8080',
  tokenKey: 'HATCHET_CLIENT_TOKEN',
  worker: { replicas: 1, scaling: { mode: 'fixed' } },
});
const hatchetDedicated = () => WorkflowEngine.hatchet({
  name: 'c214-profile-workflows',
  namespace: profileContext.namespace,
  provision: true,
  mode: 'ha',
  apiUrl: 'http://hatchet-api.c214-profile-system.svc:8080',
  tokenKey: 'HATCHET_CLIENT_TOKEN',
  worker: { replicas: 2, scaling: { mode: 'fixed' } },
});
const ApplicationWorkflows = WorkflowEngine.named('primary');
const deployment = application.profile(application.installation.spec, 'profile', {
  variants: ['starter', 'developer', 'dedicated', 'external'] as const,
});
deployment
  .provide(ApplicationWorkflows)
  .starter(hatchetStarter)
  .developer(hatchetStarter)
  .dedicated(hatchetDedicated)
  .external(spec => AgenticExternal.workflows(spec.providers.workflows, profileContext))
  .exhaustive();
application.provide(WorkflowEngine, application.inject(ApplicationWorkflows));
const Run = workflow('c214.profile-check.v1', {
  input: type({ id: 'string' }),
  output: type({ done: 'boolean' }),
});
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`);
      const discovered = await discoverApplicationGraph(entrypoint, 'application');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;
      const provider = discovered.value.nodes.find(
        node => node.kind === 'provider'
          && node.id === 'provider.workflow-engine.v1alpha1.primary',
      );
      expect(provider?.kind).toBe('provider');
      if (provider?.kind !== 'provider') return;
      const profile = provider.config?.profile;
      expect(profile).toMatchObject({ selectedBy: 'schema.spec.profile', descriptor: { variants: profiles } });
      const branches = profile && typeof profile === 'object' && !Array.isArray(profile)
        ? Reflect.get(profile, 'branches')
        : undefined;
      expect(branches).toHaveLength(profiles.length);
      expect((branches as readonly Record<string, unknown>[]).map(branch => branch.variant).sort())
        .toEqual([...profiles].sort());
      expect((branches as readonly Record<string, unknown>[]).every(branch => branch.provenance === 'application')).toBe(true);

      const artifacts = await emitGeneratedApplicationWorkflows({
        graph: discovered.value,
        outDir: join(dir, 'dist'),
        entrypoint,
      });
      expect(artifacts).toHaveLength(1);
      const artifact = artifacts[0];
      const deployment = artifact?.resources.find(resource => resource.kind === 'Deployment');
      expect(deployment).toBeDefined();
      const spec = deployment?.spec as Record<string, unknown> | undefined;
      const template = spec?.template as Record<string, unknown> | undefined;
      const pod = template?.spec as Record<string, unknown> | undefined;
      const initContainers = pod?.initContainers as readonly Record<string, unknown>[] | undefined;
      const containers = pod?.containers as readonly Record<string, unknown>[] | undefined;
      const init = initContainers?.[0];
      const worker = containers?.[0];
      const initEnv = (init?.env ?? []) as readonly Record<string, unknown>[];
      const workerEnv = (worker?.env ?? []) as readonly Record<string, unknown>[];
      expect(initEnv).toEqual(expect.arrayContaining([
        { name: 'ARCHIMANCY_PROFILE_VARIANT', value: '$' + '{schema.spec.profile}' },
      ]));
      expect(workerEnv).toEqual(expect.arrayContaining([
        { name: 'ARCHIMANCY_PROFILE_VARIANT', value: '$' + '{schema.spec.profile}' },
      ]));
      const serialized = JSON.stringify(artifact?.resources);
      expect(serialized).toContain('schema.spec.providers.workflows.hostPort');
      expect(serialized).toContain('schema.spec.providers.workflows.apiUrl');
      expect(serialized).not.toContain('starter-secret-value');
      expect(serialized).not.toContain('dedicated-secret-value');
      const source = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'), 'utf8');
      expect(source).toContain('requires a supported ARCHIMANCY_PROFILE_VARIANT before provider use');

      const workflowWorkerNode = discovered.value.nodes.find(node => node.kind === 'workflowWorker');
      const workflowProvider = discovered.value.nodes.find(node => node.kind === 'provider' && node.id === 'provider.workflow-engine');
      const profileProvider = discovered.value.nodes.find(node => node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary');
      expect(workflowWorkerNode?.kind).toBe('workflowWorker');
      expect(workflowProvider?.kind).toBe('provider');
      expect(profileProvider?.kind).toBe('provider');
      if (workflowWorkerNode?.kind !== 'workflowWorker' || workflowProvider?.kind !== 'provider' || profileProvider?.kind !== 'provider') return;
      const profileConfig = profileProvider.config?.profile as Record<string, unknown>;
      const profileBranches = profileConfig.branches as readonly Record<string, unknown>[];
      const mutate = (change: (providerConfig: Record<string, unknown>, profileConfig: Record<string, unknown>) => void) => {
        const mutatedProfileConfig = { ...profileConfig, branches: profileBranches.map(branch => ({ ...branch })) };
        const providerConfig = { ...workflowProvider.config } as Record<string, unknown>;
        change(providerConfig, mutatedProfileConfig);
        return {
          ...discovered.value,
          nodes: discovered.value.nodes.map(node => node.id === workflowProvider.id
            ? { ...node, config: providerConfig }
            : node.id === profileProvider.id
              ? { ...node, config: { ...profileProvider.config, profile: mutatedProfileConfig } }
              : node),
        } as typeof discovered.value;
      };
      const replaceProfileSelector = (value: unknown): unknown => {
        if (typeof value === 'string') return value.replaceAll('schema.spec.profile', 'schema.spec.other');
        if (Array.isArray(value)) return value.map(replaceProfileSelector);
        if (value && typeof value === 'object') {
          return Object.fromEntries(Object.entries(value).map(([key, candidate]) => [key, replaceProfileSelector(candidate)]));
        }
        return value;
      };
      const nonCanonicalTokenKeyFallback = '$' + '{(schema.spec.profile) == "starter" ? ("HATCHET_CLIENT_TOKEN") : ((schema.spec.profile) == "developer" ? ("HATCHET_CLIENT_TOKEN") : ((schema.spec.profile) == "dedicated" ? ("HATCHET_CLIENT_TOKEN") : ((schema.spec.profile) == "external" ? (dyn(schema.spec.providers.workflows.tokenKey)) : (dyn(schema.spec.providers.workflows.tokenKey)))))}';
      const attacks: readonly ((providerConfig: Record<string, unknown>, profileConfig: Record<string, unknown>) => void)[] = [
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.selectedBy = 'schema.spec.other'; },
        (providerConfig, mutatedProfileConfig) => {
          mutatedProfileConfig.selectedBy = 'schema.spec.other';
          Object.assign(providerConfig, replaceProfileSelector(providerConfig));
        },
        (providerConfig, mutatedProfileConfig) => {
          const descriptor = mutatedProfileConfig.descriptor as Record<string, unknown>;
          const otherDescriptor = {
            ...descriptor,
            discriminator: 'other',
            id: `profile:${String(descriptor.application)}:other`,
          };
          mutatedProfileConfig.descriptor = otherDescriptor;
          mutatedProfileConfig.profileId = otherDescriptor.id;
          mutatedProfileConfig.selectedBy = 'schema.spec.other';
          Object.assign(providerConfig, replaceProfileSelector(providerConfig));
        },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, apiVersion: 'archimancy.profile/wrong' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, id: 'profile:other:profile' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, application: 'other' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, discriminator: 'other' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, schemaRevision: 'v2' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, installationIdentity: 'installation:other' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.qualification = { ...(profileConfig.qualification as Record<string, unknown>), capability: 'Other' }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.inactiveBranches = 'runtime'; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.transitions = []; },
        (_provider, mutatedProfileConfig) => {
          const transitions = profileConfig.transitions as readonly Record<string, unknown>[];
          mutatedProfileConfig.transitions = [...transitions, transitions[0]];
        },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.transitions = (profileConfig.transitions as readonly Record<string, unknown>[]).map((transition, index) => index === 0 ? { ...transition, to: 'unknown' } : { ...transition }); },
        (providerConfig) => { providerConfig.tokenKey = nonCanonicalTokenKeyFallback; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, variants: profiles.slice(0, 3) }; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.branches = profileBranches.map((branch, index) => index === 3 ? { ...branch, variant: 'starter' } : { ...branch }); },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.branches = profileBranches.map((branch, index) => index === 0 ? { ...branch, provenance: 'target' } : { ...branch }); },
        (_provider, mutatedProfileConfig) => {
          mutatedProfileConfig.branches = profileBranches.map((branch, index) => index === 3
            ? {
                ...branch,
                config: {
                  ...(branch.config as Record<string, unknown>),
                  workerTokenSecret: {
                    ...(branch.config as Record<string, unknown>).workerTokenSecret as Record<string, unknown>,
                    value: 'forbidden-secret-value',
                  },
                },
              }
            : { ...branch });
        },
        (providerConfig) => {
          providerConfig.workerTokenSecret = {
            ...(providerConfig.workerTokenSecret as Record<string, unknown>),
            value: 'forbidden-secret-value',
          };
        },
        (providerConfig) => { providerConfig.tokenKey = '$' + '{schema.spec.other.tokenKey}'; },
        (providerConfig) => { providerConfig.tokenKey = 'WRONG_TOKEN'; },
        (_provider, mutatedProfileConfig) => { mutatedProfileConfig.branches = profileBranches.map((branch, index) => index === 3 ? { ...branch, config: { ...(branch.config as Record<string, unknown>), tokenKey: ' ' } } : { ...branch }); },
        (providerConfig) => { providerConfig.workerTokenSecret = { ...(providerConfig.workerTokenSecret as Record<string, unknown>), apiVersion: '$' + '{schema.spec.profile}' }; },
        (providerConfig) => { providerConfig.workerTokenSecret = { ...(providerConfig.workerTokenSecret as Record<string, unknown>), kind: '$' + '{schema.spec.profile}' }; },
        (providerConfig) => { providerConfig.workerTokenSecret = { ...(providerConfig.workerTokenSecret as Record<string, unknown>), name: '$' + '{schema.spec.other.tokenSecretName}' }; },
        (providerConfig) => { providerConfig.workerTokenSecret = { ...(providerConfig.workerTokenSecret as Record<string, unknown>), namespace: '$' + '{schema.spec.other.namespace}' }; },
      ];
      for (const attack of attacks) {
        const graph = mutate(attack);
        const mutatedWorker = graph.nodes.find(node => node.kind === 'workflowWorker');
        if (mutatedWorker?.kind !== 'workflowWorker') throw new Error('Missing mutated workflow worker.');
        expect(() => workflowContract(graph, mutatedWorker)).toThrow();
      }
      const targetedAttacks: readonly [
        (providerConfig: Record<string, unknown>, profileConfig: Record<string, unknown>) => void,
        string,
      ][] = [
        [
          (providerConfig, mutatedProfileConfig) => {
            mutatedProfileConfig.selectedBy = 'schema.spec.other';
            Object.assign(providerConfig, replaceProfileSelector(providerConfig));
          },
          'application-owned authority',
        ],
        [
          (_provider, mutatedProfileConfig) => {
            mutatedProfileConfig.descriptor = { ...profileConfig.descriptor as Record<string, unknown>, apiVersion: 'archimancy.profile/wrong' };
          },
          'application-owned authority',
        ],
        [
          (_provider, mutatedProfileConfig) => { mutatedProfileConfig.transitions = []; },
          'application-owned authority',
        ],
        [
          (providerConfig) => { providerConfig.tokenKey = nonCanonicalTokenKeyFallback; },
          'application-owned authority',
        ],
        [
          (_provider, mutatedProfileConfig) => {
            mutatedProfileConfig.branches = profileBranches.map((branch, index) => index === 3
              ? {
                  ...branch,
                  config: {
                    ...(branch.config as Record<string, unknown>),
                    workerTokenSecret: {
                      ...(branch.config as Record<string, unknown>).workerTokenSecret as Record<string, unknown>,
                      value: 'forbidden-secret-value',
                    },
                  },
                }
              : { ...branch });
          },
          'application-owned authority',
        ],
        [
          (providerConfig) => {
            providerConfig.workerTokenSecret = {
              ...(providerConfig.workerTokenSecret as Record<string, unknown>),
              value: 'forbidden-secret-value',
            };
          },
          'must reference a named Kubernetes Secret',
        ],
      ];
      for (const [attack, expected] of targetedAttacks) {
        const graph = mutate(attack);
        const mutatedWorker = graph.nodes.find(node => node.kind === 'workflowWorker');
        if (mutatedWorker?.kind !== 'workflowWorker') throw new Error('Missing targeted mutated workflow worker.');
        expect(() => workflowContract(graph, mutatedWorker)).toThrow(expected);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
