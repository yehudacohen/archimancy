import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import * as Output from 'alchemy/Output';
import type * as Plan from 'alchemy/Plan';
import type { ResourceState } from 'alchemy/State';
import { KroResource, type KubernetesEffectDecision, type KubernetesEffectMutation } from 'typekro/alchemy';
import { orderApplicationRevisionNodes } from './application-revision.js';

type KubernetesIdentity = { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace: string };
type AppliedState = Extract<ResourceState, { status: 'created' | 'updated' }>;

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

function identity(value: unknown): KubernetesIdentity | undefined {
  const apiVersion = field(value, 'apiVersion'), kind = field(value, 'kind'), metadata = field(value, 'metadata');
  const name = field(metadata, 'name'), namespace = field(metadata, 'namespace');
  // A Deployment has readiness-gated revision replacement behind a retained
  // name. Mutable or stateful infrastructure needs its own recovery authority.
  if (apiVersion === 'apps/v1' && kind === 'Deployment' && typeof name === 'string' && name
    && typeof namespace === 'string' && namespace) return { apiVersion, kind, name, namespace };
  return undefined;
}

function sameIdentity(current: KubernetesIdentity | undefined, expected: KubernetesIdentity): boolean {
  return current?.apiVersion === expected.apiVersion && current.kind === expected.kind
    && current.namespace === expected.namespace && current.name === expected.name;
}

/** Retain the exact last applied props for reversible direct workload updates.
 * The effect gate records attempts because a response can be lost after a
 * Kubernetes write. An inverse plan never includes unrelated nodes or deletes. */
export function createTypeKroApplyRollback(options: {
  readonly previousOutput: unknown;
  readonly owns: (id: string) => boolean;
  readonly assertCurrent: () => Promise<void>;
  readonly read: (resource: KubernetesIdentity) => Promise<unknown>;
}) {
  type Entry = { readonly row: AppliedState; readonly target: KubernetesIdentity; readonly uid: string; readonly node: Plan.Update };
  const byId = new Map<string, Entry>();
  const touched = new Set<Entry>();
  const previousOutput = options.previousOutput;
  const kubernetes = field(previousOutput, 'kubernetes');
  const previous = previousOutput && typeof previousOutput === 'object' && kubernetes && typeof kubernetes === 'object'
    ? { ...previousOutput, kubernetes } : undefined;
  let restoring = false;
  return {
    capture(plan: Plan.Plan) {
      if (!previous) return;
      for (const node of Object.values(plan.resources)) {
        if (node.action !== 'update' || node.adopting || node.renamedFrom?.length || node.bindings.length
          || node.resource.Type !== KroResource.Type || !options.owns(node.resource.LogicalId)) continue;
        const row = node.state;
        if (row.status !== 'created' && row.status !== 'updated') continue;
        const sensitive = field(row.props, 'sensitiveBindings');
        if (row.bindings.length || row.props.deploymentStrategy !== 'direct' || row.attr.ready !== true
          || (sensitive && typeof sensitive === 'object' && Object.keys(sensitive).length !== 0)) continue;
        const live = field(row.attr, 'deployedResource'), target = identity(live);
        const uid = field(field(live, 'metadata'), 'uid');
        const accepted = field(previous.kubernetes, node.resource.LogicalId);
        if (!target || typeof uid !== 'string' || !uid || !accepted
          || !sameIdentity(identity(field(row.props, 'resource')), target)
          || !sameIdentity(identity(field(node.props, 'resource')), target)
          || field(node.props, 'deploymentStrategy') !== 'direct'
          || digestApplicationDeploymentValue(accepted) !== digestApplicationDeploymentValue(row.attr)) continue;
        byId.set(node.resource.LogicalId, { row, target, uid, node });
      }
    },
    async beforeEffect(id: string | undefined, mutation: KubernetesEffectMutation): Promise<KubernetesEffectDecision> {
      const entry = id && byId.get(id);
      if (!restoring && !entry) return;
      if (!entry || !sameIdentity(identity(mutation.resource), entry.target)
        || (mutation.method !== 'patch' && mutation.method !== 'replace')) {
        if (restoring) throw new Error('KUBERNETES_WORKLOAD_ROLLBACK_SCOPE_CHANGED');
        return;
      }
      if (!restoring) {
        touched.add(entry);
        return;
      }
      await options.assertCurrent();
      const live = await options.read(entry.target);
      const metadata = field(live, 'metadata');
      const resourceVersion = field(metadata, 'resourceVersion');
      if (!sameIdentity(identity(live), entry.target) || field(metadata, 'uid') !== entry.uid
        || typeof resourceVersion !== 'string' || !resourceVersion || field(metadata, 'deletionTimestamp')) {
        throw new Error('KUBERNETES_WORKLOAD_REVISION_IDENTITY_CHANGED');
      }
      await options.assertCurrent();
      return { operation: 'update', uid: entry.uid, resourceVersion };
    },
    async inverse(readState: (fqn: string) => Promise<ResourceState | undefined>): Promise<Plan.Plan | undefined> {
      if (!previous || !touched.size) return;
      await options.assertCurrent();
      const resources: Plan.Plan['resources'] = Object.create(null);
      const restored: Record<string, unknown> = { ...previous.kubernetes };
      const entries = [...touched];
      const ordered = orderApplicationRevisionNodes(entries.map(entry => {
        const upstream = entries.filter(({ row }) => row.downstream.includes(entry.row.fqn)).map(({ node }) => node.resource);
        return { id: entry.row.fqn, entry, upstream, prerequisites: upstream.map(resource => resource.FQN) };
      }));
      for (const { entry: { row, node }, upstream } of ordered) {
        const persisted = await readState(row.fqn);
        if (!persisted || persisted.instanceId !== row.instanceId || persisted.resourceType !== row.resourceType
          || (persisted.status !== 'created' && persisted.status !== 'updated' && persisted.status !== 'updating')) {
          throw new Error('KUBERNETES_WORKLOAD_ROLLBACK_STATE_CHANGED');
        }
        // Retain the resolved historical inputs while Alchemy waits for any
        // affected prerequisites to return to Ready.
        const props = upstream.length
          ? Output.map(Output.all(...upstream.map(resource => Output.of(resource))), () => row.props)
          : row.props;
        resources[row.fqn] = { ...node, props, state: persisted, downstream: row.downstream };
        restored[node.resource.LogicalId] = Output.of(node.resource);
      }
      restoring = true;
      return { resources, actions: {}, deletions: {}, actionDeletions: {},
        output: { ...previous, kubernetes: restored }, cycleMembers: new Set() };
    },
  };
}
