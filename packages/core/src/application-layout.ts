// Profile-selected layouts (production layouts L2, with least-privilege placement).
//
// A layout is plain data a profile selects with `profile.defaults({ layout })`. It places
// the application's execution units into a few groups per kind without changing source:
// workflow worker groups merge into one Hatchet worker, command processors merge into one
// processor, stream processors join one process group (members keep their own role), and
// a gateway partition moves listed queries off an authored gateway into its own workload,
// whose role then holds only those queries' read grants. With no layout nothing changes.
import { canonicalJsonV1String } from './canonical-json.js';
import type {
  ApplicationGatewayNode,
  ApplicationGraph,
  ApplicationGraphEdge,
  ApplicationGraphNode,
  ApplicationProcessorNode,
  ApplicationProviderBindingContract,
  ApplicationProviderRequirement,
  ApplicationStreamProcessorNode,
  ApplicationWorkflowWorkerNode,
} from './application-graph.js';
import { normalizeApplicationGraphArtifact } from './application-graph-serialization.js';
import { withDerivedApplicationGraphFoundation } from './application-graph-foundation.js';

/** The closed set of reasons a group after the first of its kind may exist. */
export const applicationLayoutSplitReasons = /* @__PURE__ */ Object.freeze(['authority', 'load', 'failureDomain', 'cadence', 'runtime'] as const);
export type ApplicationLayoutSplitReason = typeof applicationLayoutSplitReasons[number];
export const applicationLayoutDatabaseEndpoints = /* @__PURE__ */ Object.freeze(['read-service', 'read-pooler'] as const);
export type ApplicationLayoutDatabaseEndpoint = typeof applicationLayoutDatabaseEndpoints[number];
export const applicationLayoutReadEndpointModes = /* @__PURE__ */ Object.freeze(['r', 'ro', 'prefer-ro'] as const);
export type ApplicationLayoutReadEndpointMode = typeof applicationLayoutReadEndpointModes[number];
export type ApplicationLayoutKind = 'workers' | 'commands' | 'streams' | 'http';

interface ApplicationLayoutGroupBase<TMember> {
  /** Lowercase DNS label; the group's workload is named by it. */
  readonly name: string;
  readonly members: readonly TMember[];
  /** Required on every group after the base group of its kind (per database for commands and streams). */
  readonly reason?: ApplicationLayoutSplitReason;
  /** One line (at most 160 characters) recording why; required with `reason`. */
  readonly note?: string;
}

/** Every unit of the kind on this database binding (a named member elsewhere wins). */
export interface ApplicationLayoutDatabaseMember { readonly database: string }
/** Every authored worker group not explicitly named by another worker layout group. */
export interface ApplicationLayoutRemainingMember { readonly remaining: true }

export interface ApplicationLayoutResourceOverrides {
  readonly requests?: { readonly cpu?: string; readonly memory?: string };
}

export interface ApplicationLayoutWorkerGroup extends ApplicationLayoutGroupBase<string | ApplicationLayoutRemainingMember> {
  readonly deployment?: {
    readonly replicas?: number;
    readonly taskSlots?: number;
    readonly durableSlots?: number;
    readonly workingSetMiB?: number;
    readonly memoryRequestMiB?: number;
    readonly resources?: ApplicationLayoutResourceOverrides;
  };
}
export interface ApplicationLayoutCommandGroup extends ApplicationLayoutGroupBase<string | ApplicationLayoutDatabaseMember> {
  readonly deployment?: {
    readonly replicas?: number;
    readonly concurrency?: number;
    readonly memoryRequestMiB?: number;
    readonly resources?: ApplicationLayoutResourceOverrides;
  };
}
export interface ApplicationLayoutStreamGroup extends ApplicationLayoutGroupBase<string | ApplicationLayoutDatabaseMember> {
  readonly deployment?: {
    readonly replicas?: number;
    readonly concurrency?: number;
    readonly memoryRequestMiB?: number;
    readonly resources?: ApplicationLayoutResourceOverrides;
  };
}
/** Moves explicit query ids, or every query declared public with anonymous access, into its own gateway. */
export interface ApplicationLayoutGatewayPartition { readonly gateway: string; readonly queries: readonly string[] | 'anonymous' }
/** Until HTTP server groups (P3), an HTTP group is exactly one gateway partition. */
export interface ApplicationLayoutHttpGroup extends ApplicationLayoutGroupBase<ApplicationLayoutGatewayPartition> {
  /**
   * Optional read-only database endpoint routing for this HTTP gateway partition:
   * `'read-service'` routes directly to CNPG's `<cluster>-r` Service; `'read-pooler'`
   * routes to an optional `type: 'ro'` PgBouncer Pooler (requires `instances >= 3`).
   */
  readonly databaseEndpoint?: ApplicationLayoutDatabaseEndpoint;
  /**
   * Optional endpoint selection mode when `databaseEndpoint` is `'read-service'`:
   * `'r'` (default) uses `<cluster>-r`; `'ro'` uses `<cluster>-ro` strictly (requires `instances >= 3`);
   * `'prefer-ro'` prefers `<cluster>-ro` with automatic fallback to `<cluster>-r`.
   */
  readonly readEndpointMode?: ApplicationLayoutReadEndpointMode;
  readonly deployment?: {
    readonly replicas?: number;
    readonly workingSetMiB?: number;
    readonly memoryRequestMiB?: number;
    readonly resources?: ApplicationLayoutResourceOverrides;
  };
}

export interface ApplicationLayout {
  readonly workers?: readonly ApplicationLayoutWorkerGroup[];
  readonly commands?: readonly ApplicationLayoutCommandGroup[];
  readonly streams?: readonly ApplicationLayoutStreamGroup[];
  readonly http?: readonly ApplicationLayoutHttpGroup[];
}

/** Carried on every node a layout placed, for the plan and `explain`. */
export interface ApplicationLayoutPlacement {
  readonly kind: ApplicationLayoutKind;
  readonly group: string;
  /** The authored unit names the group holds (the source gateway for a partition). */
  readonly members: readonly string[];
  readonly reason?: ApplicationLayoutSplitReason;
  readonly note?: string;
  readonly databaseEndpoint?: ApplicationLayoutDatabaseEndpoint;
  readonly readEndpointMode?: ApplicationLayoutReadEndpointMode;
}

const kinds: readonly ApplicationLayoutKind[] = ['workers', 'commands', 'streams', 'http'];
const groupName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function invalid(message: string): never {
  throw new Error(`LAYOUT_INVALID: ${message}`);
}

function layoutError(code: string, message: string): never {
  throw new Error(`${code}: ${message}`);
}

function record(value: unknown, label: string, keys: readonly string[]): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be an object.`);
  const extra = Object.keys(value).filter(key => !keys.includes(key));
  if (extra.length) invalid(`${label} has unknown field(s) ${extra.join(', ')}.`);
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > 253) invalid(`${label} must be a non-empty name.`);
  return value;
}

function positive(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 1) invalid(`${label} must be a positive integer.`);
  return value;
}

/**
 * Validates a layout's shape and returns a frozen canonical copy. Graph-dependent
 * refusals (unplaced, unknown names, mixed egress, spanning databases) happen when
 * the selected profile is compiled, in `applicationGraphWithLayout`.
 */
export function snapshotApplicationLayout(value: unknown): ApplicationLayout {
  const layout = record(value, 'layout', kinds);
  const names = new Set<string>();
  const result: Partial<Record<ApplicationLayoutKind, readonly object[]>> = {};
  for (const kind of kinds) {
    const groups = layout[kind];
    if (groups === undefined) continue;
    if (!Array.isArray(groups)) invalid(`layout.${kind} must be an array of groups.`);
    let workerRemainingCount = 0;
    result[kind] = Object.freeze(groups.map((entry: unknown, index: number) => {
      const label = `layout.${kind}[${index}]`;
      const groupKeys = kind === 'http'
        ? ['name', 'members', 'reason', 'note', 'deployment', 'databaseEndpoint', 'readEndpointMode']
        : ['name', 'members', 'reason', 'note', 'deployment'];
      const group = record(entry, label, groupKeys);
      const name = text(group.name, `${label}.name`);
      if (!groupName.test(name) || name.length > 52) invalid(`${label}.name ${JSON.stringify(name)} must be a lowercase DNS label of at most 52 characters.`);
      if (names.has(name)) invalid(`group name ${name} is used twice; group names are unique across the layout.`);
      names.add(name);
      if (!Array.isArray(group.members) || group.members.length === 0) invalid(`${label}.members must list at least one member.`);
      if (kind === 'http' && group.members.length !== 1) invalid(`${label} must hold exactly one gateway partition until HTTP server groups are supported.`);
      const members = group.members.map((member: unknown, position: number) => {
        const where = `${label}.members[${position}]`;
        if (kind === 'http') {
          const partition = record(member, where, ['gateway', 'queries']);
          const gateway = text(partition.gateway, `${where}.gateway`);
          if (partition.queries === 'anonymous') return Object.freeze({ gateway, queries: 'anonymous' });
          if (!Array.isArray(partition.queries) || partition.queries.length === 0) invalid(`${where}.queries must list at least one query id.`);
          const queries = partition.queries.map((query: unknown, at: number) => text(query, `${where}.queries[${at}]`));
          if (new Set(queries).size !== queries.length) invalid(`${where}.queries lists a query twice.`);
          return Object.freeze({ gateway, queries: Object.freeze(queries) });
        }
        if (typeof member === 'string') return text(member, where);
        if (kind === 'workers') {
          const selector = record(member, where, ['remaining']);
          if (selector.remaining !== true) invalid(`${where}.remaining must be true.`);
          workerRemainingCount += 1;
          if (workerRemainingCount > 1) invalid('layout.workers may use { remaining: true } at most once.');
          return Object.freeze({ remaining: true as const });
        }
        const selector = record(member, where, ['database']);
        return Object.freeze({ database: text(selector.database, `${where}.database`) });
      });
      const reason = group.reason;
      if (reason !== undefined && (typeof reason !== 'string' || !applicationLayoutSplitReasons.some(candidate => candidate === reason))) {
        invalid(`${label}.reason must be one of ${applicationLayoutSplitReasons.join(', ')}.`);
      }
      const note = group.note;
      if (note !== undefined && (typeof note !== 'string' || note.trim().length === 0 || note.length > 160 || /[\r\n]/u.test(note))) {
        invalid(`${label}.note must be one line of at most 160 characters.`);
      }
      if (reason !== undefined && note === undefined) invalid(`${label} gives reason ${String(reason)} without a one-line note.`);
      const databaseEndpoint = group.databaseEndpoint;
      if (databaseEndpoint !== undefined && (typeof databaseEndpoint !== 'string' || !applicationLayoutDatabaseEndpoints.some(candidate => candidate === databaseEndpoint))) {
        invalid(`${label}.databaseEndpoint must be one of ${applicationLayoutDatabaseEndpoints.join(', ')}.`);
      }
      const readEndpointMode = group.readEndpointMode;
      if (readEndpointMode !== undefined) {
        if (typeof readEndpointMode !== 'string' || !applicationLayoutReadEndpointModes.some(candidate => candidate === readEndpointMode)) {
          invalid(`${label}.readEndpointMode must be one of ${applicationLayoutReadEndpointModes.join(', ')}.`);
        }
        if (databaseEndpoint !== 'read-service') {
          invalid(`${label}.readEndpointMode requires ${label}.databaseEndpoint to be "read-service".`);
        }
      }
      let deployment: Readonly<Record<string, unknown>> | undefined;
      if (group.deployment !== undefined) {
        const keys = kind === 'workers'
          ? ['replicas', 'taskSlots', 'durableSlots', 'workingSetMiB', 'memoryRequestMiB', 'resources']
          : kind === 'http'
            ? ['replicas', 'workingSetMiB', 'memoryRequestMiB', 'resources']
            : ['replicas', 'concurrency', 'memoryRequestMiB', 'resources'];
        const settings = record(group.deployment, `${label}.deployment`, keys);
        const normalized: Record<string, unknown> = {};
        for (const [key, setting] of Object.entries(settings)) {
          if (setting === undefined) continue;
          if (key === 'resources') {
            const resources = record(setting, `${label}.deployment.resources`, ['requests']);
            if (resources.requests !== undefined) {
              const req = record(resources.requests, `${label}.deployment.resources.requests`, ['cpu', 'memory']);
              const nextReq: Record<string, string> = {};
              for (const [rk, rv] of Object.entries(req)) {
                if (rv === undefined) continue;
                if (typeof rv !== 'string' || !/^[+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+|[numkKMGTP]i?)?$/.test(rv.trim())) {
                  invalid(`${label}.deployment.resources.requests.${rk} must be a valid Kubernetes resource quantity.`);
                }
                nextReq[rk] = rv.trim();
              }
              if (Object.keys(nextReq).length > 0) normalized.resources = Object.freeze({ requests: Object.freeze(nextReq) });
            }
          } else {
            normalized[key] = positive(setting, `${label}.deployment.${key}`);
          }
        }
        deployment = Object.freeze(normalized);
      }
      return Object.freeze({ name, members: Object.freeze(members), ...(reason === undefined ? {} : { reason }),
        ...(note === undefined ? {} : { note }), ...(databaseEndpoint === undefined ? {} : { databaseEndpoint }),
        ...(readEndpointMode === undefined ? {} : { readEndpointMode }),
        ...(deployment === undefined ? {} : { deployment }) });
    }));
  }
  // typecast: each kind's groups were rebuilt above with exactly that kind's validated fields.
  return Object.freeze(result) as ApplicationLayout;
}

type Placement = ApplicationLayoutPlacement;

function placement(
  kind: ApplicationLayoutKind,
  group: ApplicationLayoutGroupBase<unknown> & {
    readonly databaseEndpoint?: ApplicationLayoutDatabaseEndpoint;
    readonly readEndpointMode?: ApplicationLayoutReadEndpointMode;
  },
  members: readonly string[],
): Placement {
  return Object.freeze({ kind, group: group.name, members: Object.freeze([...members]),
    ...(group.reason === undefined ? {} : { reason: group.reason }),
    ...(group.note === undefined ? {} : { note: group.note }),
    ...(group.databaseEndpoint === undefined ? {} : { databaseEndpoint: group.databaseEndpoint }),
    ...(group.readEndpointMode === undefined ? {} : { readEndpointMode: group.readEndpointMode }) });
}

/** The database binding a model command or stream processor belongs to (the key P1 groups by). */
function processorDatabases(nodes: ReadonlyMap<string, ApplicationGraphNode>, processor: ApplicationProcessorNode): ReadonlySet<string> {
  const databases = new Set<string>();
  for (const handler of processor.handlers) {
    const value = nodes.get(handler.nodeId);
    if (value?.kind !== 'commandHandler') continue;
    const model = nodes.get(value.model.nodeId);
    if (model?.kind === 'model') databases.add(model.runtime?.authorityName ?? model.runtime?.database ?? model.database.nodeId);
    else databases.add(value.model.nodeId);
  }
  return databases;
}

interface Unit { readonly id: string; readonly name: string; readonly databases: ReadonlySet<string> }

/**
 * Places the units of one kind. Named members first, then `{ database }` selectors over
 * what names left. Refuses unknown names, double placement, unplaced units, groups that
 * span databases, and later groups without a reason (counted per database when `perDatabase`).
 */
function placeUnits<TGroup extends ApplicationLayoutGroupBase<string | ApplicationLayoutDatabaseMember | ApplicationLayoutRemainingMember>>(kind: ApplicationLayoutKind,
  groups: readonly TGroup[], units: readonly Unit[], perDatabase: boolean): readonly { readonly group: TGroup; readonly units: readonly Unit[] }[] {
  const byName = new Map(units.map(unit => [unit.name, unit]));
  const placed = new Map<string, string>();
  const take = (unit: Unit, group: TGroup) => {
    const previous = placed.get(unit.id);
    if (previous !== undefined) layoutError('LAYOUT_UNIT_DOUBLE_PLACED', `${kind} unit ${unit.name} is placed in ${previous} and ${group.name}.`);
    placed.set(unit.id, group.name);
  };
  for (const group of groups) {
    for (const member of group.members) {
      if (typeof member !== 'string') continue;
      const unit = byName.get(member);
      if (!unit) layoutError('LAYOUT_UNKNOWN_NAME', `${kind} group ${group.name} names ${member}, which is not a ${kind} unit of this application (known: ${[...byName.keys()].sort().join(', ') || '<none>'}).`);
      take(unit, group);
    }
  }
  const named = new Set(placed.keys());
  for (const group of groups) {
    for (const member of group.members) {
      if (typeof member === 'string' || !('database' in member)) continue;
      const candidates = units.filter(unit => unit.databases.has(member.database));
      if (candidates.length === 0) layoutError('LAYOUT_UNKNOWN_NAME', `${kind} group ${group.name} selects database ${member.database}, which has no ${kind} unit.`);
      for (const unit of candidates) if (!named.has(unit.id)) take(unit, group);
    }
  }
  for (const group of groups) {
    for (const member of group.members) {
      if (typeof member === 'string' || !('remaining' in member)) continue;
      const remaining = units
        .filter(unit => !placed.has(unit.id))
        .sort((left, right) => left.name.localeCompare(right.name));
      for (const unit of remaining) take(unit, group);
    }
  }
  const unplaced = units.filter(unit => !placed.has(unit.id));
  if (unplaced.length) layoutError('LAYOUT_UNIT_UNPLACED', `the layout places ${kind} but not ${unplaced.map(unit => unit.name).sort().join(', ')}.`);
  const seen = new Set<string>();
  let first = true;
  return groups.map(group => {
    const members = units.filter(unit => placed.get(unit.id) === group.name);
    if (members.length === 0) layoutError('LAYOUT_UNKNOWN_NAME', `${kind} group ${group.name} holds no unit: every unit it selects is named by another group.`);
    const databases = new Set(members.flatMap(unit => [...unit.databases]));
    if (perDatabase && databases.size > 1) {
      layoutError('LAYOUT_GROUP_SPANS_DATABASES', `${kind} group ${group.name} spans databases ${[...databases].sort().join(', ')}; command and stream groups hold one database each.`);
    }
    const base = perDatabase ? [...databases].every(database => !seen.has(database)) : first;
    if (!base && group.reason === undefined) {
      layoutError('LAYOUT_SPLIT_REASON_REQUIRED', `${kind} group ${group.name} splits from an earlier group and needs a reason (${applicationLayoutSplitReasons.join(' | ')}) and a one-line note.`);
    }
    for (const database of databases) seen.add(database);
    first = false;
    return { group, units: members };
  });
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalJsonV1String(left) === canonicalJsonV1String(right);
}

/** The largest numeric value; refuses values that cannot be compared and differ. */
function workingSetOf(declared: number | undefined, members: readonly ApplicationWorkflowWorkerNode[]): { readonly workingSetMiB?: number } {
  if (declared !== undefined) return { workingSetMiB: declared };
  const sizes = members.map(node => node.deployment.workingSetMiB).filter((size): size is number => size !== undefined);
  return sizes.length === 0 ? {} : { workingSetMiB: Math.max(...sizes) };
}

function memoryRequestOf(declared: number | undefined, members: readonly ApplicationWorkflowWorkerNode[]): { readonly memoryRequestMiB?: number } {
  if (declared !== undefined) return { memoryRequestMiB: declared };
  const sizes = members.map(node => node.deployment.memoryRequestMiB).filter((size): size is number => size !== undefined);
  return sizes.length === 0 ? {} : { memoryRequestMiB: Math.max(...sizes) };
}

function largest<T>(values: readonly T[], label: string, group: string): T {
  const [first] = values;
  if (first === undefined) throw new Error('LAYOUT_INVALID: empty group.');
  if (values.every(value => typeof value === 'number')) return values.reduce((left, right) => Number(right) > Number(left) ? right : left);
  if (values.every(value => sameValue(value, first))) return first;
  return layoutError('LAYOUT_GROUP_DEPLOYMENT_MIXED', `group ${group} members have different ${label} values that cannot be compared; set it on the group.`);
}

interface Projection {
  readonly removed: Set<string>;
  readonly replaced: Map<string, ApplicationGraphNode>;
  readonly added: ApplicationGraphNode[];
  /** Member node id to group node id, for references elsewhere in the graph. */
  readonly renamed: Map<string, string>;
}

function projectWorkers(graph: ApplicationGraph, groups: readonly ApplicationLayoutWorkerGroup[], projection: Projection): void {
  const workers = graph.nodes.filter((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
  const placed = placeUnits('workers', groups, workers.map(node => ({ id: node.id, name: node.name, databases: new Set<string>() })), false);
  for (const { group, units } of placed) {
    const explicitNames = group.members.filter((member): member is string => typeof member === 'string');
    const explicitSet = new Set(explicitNames);
    const remainingUnits = units
      .filter(unit => !explicitSet.has(unit.name))
      .sort((left, right) => left.name.localeCompare(right.name));
    const ordered = [
      ...explicitNames.map(name => workers.find(node => node.name === name)),
      ...remainingUnits.map(unit => workers.find(node => node.id === unit.id)),
    ].filter((node): node is ApplicationWorkflowWorkerNode => node !== undefined);
    const [first] = ordered;
    if (!first || ordered.length !== units.length) throw new Error('LAYOUT_INVALID: worker group resolution failed.');
    const differs = (pick: (node: ApplicationWorkflowWorkerNode) => unknown) => ordered.some(node => !sameValue(pick(node), pick(first)));
    if (differs(node => node.deployment.egress)) {
      layoutError('LAYOUT_WORKER_GROUP_EGRESS_MIXED', `worker group ${group.name} mixes egress ${[...new Set(ordered.map(node => node.deployment.egress))].join(' and ')}; members of one worker share one network policy.`);
    }
    if (differs(node => node.deployment.scaling)) layoutError('LAYOUT_WORKER_GROUP_SCALING_MIXED', `worker group ${group.name} mixes scaling modes; members share one worker.`);
    if (differs(node => node.workflowEngine.nodeId)) layoutError('LAYOUT_WORKER_GROUP_ENGINE_MIXED', `worker group ${group.name} mixes workflow engines; one Hatchet worker serves one engine.`);
    const id = `workflow-worker.${group.name}`;
    if (graph.nodes.some(node => node.id === id && !ordered.some(member => member.id === node.id))) {
      layoutError('LAYOUT_GROUP_NAME_COLLISION', `worker group ${group.name} takes the name of a worker group it does not hold.`);
    }
    const handlers = [...new Map(ordered.flatMap(node => node.handlers).map(handler => [handler.nodeId, handler])).values()]
      .sort((left, right) => left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0);
    const deployment = group.deployment ?? {};
    const mergedTaskSlots = deployment.taskSlots ?? largest(ordered.map(node => node.deployment.taskSlots), 'taskSlots', group.name);
    if (typeof mergedTaskSlots === 'number') {
      const widened = remainingUnits
        .map(unit => workers.find(node => node.id === unit.id))
        .filter((node): node is ApplicationWorkflowWorkerNode =>
          node !== undefined
          && typeof node.deployment.taskSlots === 'number'
          && node.deployment.taskSlots < mergedTaskSlots);
      if (widened.length > 0) {
        const details = widened.map(node => `${node.name} (taskSlots=${node.deployment.taskSlots})`).join(', ');
        layoutError(
          'LAYOUT_WORKER_SLOT_CAP_WIDENED',
          `layout.workers group ${group.name} uses { remaining: true } and would silently widen authored concurrency caps for ${details} to taskSlots=${mergedTaskSlots}. Either isolate each bounded worker group in its own layout.workers entry or list it explicitly in ${group.name}.members to acknowledge merging its concurrency cap.`,
        );
      }
    }
    const merged: ApplicationWorkflowWorkerNode = {
      ...first, id, name: group.name, handlers,
      deployment: {
        ...first.deployment,
        replicas: deployment.replicas ?? largest(ordered.map(node => node.deployment.replicas), 'replicas', group.name),
        taskSlots: mergedTaskSlots,
        durableSlots: deployment.durableSlots ?? largest(ordered.map(node => node.deployment.durableSlots), 'durableSlots', group.name),
        gracefulShutdownSeconds: largest(ordered.map(node => node.deployment.gracefulShutdownSeconds), 'gracefulShutdownSeconds', group.name),
        // Members of a group share one process image, so it needs the largest working set among them unless the group declares one.
        ...workingSetOf(deployment.workingSetMiB, ordered),
        ...memoryRequestOf(deployment.memoryRequestMiB, ordered),
        ...(deployment.resources?.requests ? {
          resources: {
            ...first.deployment.resources,
            requests: {
              ...first.deployment.resources?.requests,
              ...deployment.resources.requests,
            },
          },
        } : {}),
      },
      layout: placement('workers', group, ordered.map(node => node.name)),
    };
    for (const node of ordered) {
      projection.removed.add(node.id);
      if (node.id !== id) projection.renamed.set(node.id, id);
    }
    projection.added.push(merged);
  }
  assertLayoutWorkersAcyclic(
    graph,
    workers,
    projection.added.filter((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker'),
  );
}

/**
 * Refuses `layout.workers` placements that merge acyclic authored workflow tiers
 * into a same-pool or multi-group child-workflow cycle (which can exhaust
 * `durableSlots` and self-deadlock). Pre-existing authored cycles that remain
 * inside a single authored worker group are left to compiler diagnostics so
 * unrelated layout edits are not blocked by untouched legacy groups.
 */
function assertLayoutWorkersAcyclic(
  graph: ApplicationGraph,
  authoredWorkers: readonly ApplicationWorkflowWorkerNode[],
  projectedWorkers: readonly ApplicationWorkflowWorkerNode[],
): void {
  const workflowNameById = new Map<string, string>();
  const handlerById = new Map<string, Extract<ApplicationGraphNode, { kind: 'workflowHandler' }>>();
  for (const node of graph.nodes) {
    if (node.kind === 'workflow') workflowNameById.set(node.id, node.name);
    else if (node.kind === 'workflowHandler') handlerById.set(node.id, node);
  }
  if (handlerById.size === 0) return;

  const authoredOwnerByWorkflow = new Map<string, string>();
  for (const worker of authoredWorkers) {
    for (const ref of worker.handlers) {
      const handler = handlerById.get(ref.nodeId);
      if (handler && handler.workflowEngine.nodeId === worker.workflowEngine.nodeId) {
        authoredOwnerByWorkflow.set(handler.workflow.nodeId, worker.id);
      }
    }
  }
  const authoredReachable = new Map<string, Set<string>>();
  for (const worker of authoredWorkers) authoredReachable.set(worker.id, new Set());
  for (const worker of authoredWorkers) {
    const targets = authoredReachable.get(worker.id);
    if (!targets) continue;
    for (const ref of worker.handlers) {
      const handler = handlerById.get(ref.nodeId);
      if (!handler || handler.workflowEngine.nodeId !== worker.workflowEngine.nodeId) continue;
      for (const childId of [...handler.childWorkflows.map(c => c.nodeId), ...handler.childWorkflowBindings.map(b => b.workflow.nodeId)]) {
        const owner = authoredOwnerByWorkflow.get(childId);
        if (owner) targets.add(owner);
      }
    }
  }
  const authoredCyclicEdge = (fromWorkerId: string, toWorkerId: string): boolean => {
    if (fromWorkerId === toWorkerId) return true;
    const seen = new Set<string>();
    const queue = [toWorkerId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      if (current === fromWorkerId) return true;
      for (const next of authoredReachable.get(current) ?? []) queue.push(next);
    }
    return false;
  };

  const projectedOwnerByWorkflow = new Map<string, ApplicationWorkflowWorkerNode>();
  for (const worker of projectedWorkers) {
    for (const ref of worker.handlers) {
      const handler = handlerById.get(ref.nodeId);
      if (handler && handler.workflowEngine.nodeId === worker.workflowEngine.nodeId) {
        projectedOwnerByWorkflow.set(handler.workflow.nodeId, worker);
      }
    }
  }

  const byEngine = new Map<string, ApplicationWorkflowWorkerNode[]>();
  for (const worker of projectedWorkers) {
    const list = byEngine.get(worker.workflowEngine.nodeId) ?? [];
    list.push(worker);
    byEngine.set(worker.workflowEngine.nodeId, list);
  }

  for (const [engineId, engineWorkers] of [...byEngine.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...engineWorkers].sort((a, b) => a.name.localeCompare(b.name));
    const workerById = new Map(sorted.map(worker => [worker.id, worker]));
    const adjacency = new Map<string, Map<string, { witnesses: Set<string>; introduced: boolean }>>();
    for (const worker of sorted) adjacency.set(worker.id, new Map());

    for (const worker of sorted) {
      const outgoing = adjacency.get(worker.id);
      if (!outgoing) continue;
      for (const ref of worker.handlers) {
        const handler = handlerById.get(ref.nodeId);
        if (!handler || handler.workflowEngine.nodeId !== engineId) continue;
        const parentName = workflowNameById.get(handler.workflow.nodeId) ?? handler.name;
        const authoredFrom = authoredOwnerByWorkflow.get(handler.workflow.nodeId);
        const childIds = new Set<string>([
          ...handler.childWorkflows.map(c => c.nodeId),
          ...handler.childWorkflowBindings.map(b => b.workflow.nodeId),
        ]);
        for (const childId of childIds) {
          const target = projectedOwnerByWorkflow.get(childId);
          if (!target) continue;
          const authoredTo = authoredOwnerByWorkflow.get(childId);
          const wasCyclic = authoredFrom !== undefined && authoredTo !== undefined && authoredCyclicEdge(authoredFrom, authoredTo);
          const childName = workflowNameById.get(childId) ?? childId;
          const entry = outgoing.get(target.id) ?? { witnesses: new Set<string>(), introduced: false };
          entry.witnesses.add(`${parentName} -> ${childName}`);
          if (!wasCyclic) entry.introduced = true;
          outgoing.set(target.id, entry);
        }
      }
    }

    // 1. Newly introduced same-group self-loops.
    for (const worker of sorted) {
      const selfEdge = adjacency.get(worker.id)?.get(worker.id);
      if (!selfEdge || !selfEdge.introduced) continue;
      layoutError(
        'LAYOUT_WORKER_POOL_CYCLE',
        `workers group ${worker.name} merges parent and awaited child workflow(s) (${[...selfEdge.witnesses].sort().join(', ')}) into one worker pool, which can exhaust durableSlots and self-deadlock.`,
      );
    }

    // 2. Newly introduced multi-group cycles.
    for (const start of sorted) {
      const queue: { readonly path: readonly string[]; readonly introduced: boolean }[] = [{ path: [start.id], introduced: false }];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const current = queue.shift();
        if (!current) break;
        const tail = current.path[current.path.length - 1];
        if (!tail) continue;
        const neighbors = [...(adjacency.get(tail)?.entries() ?? [])]
          .filter(([nextId]) => nextId !== tail)
          .sort(([a], [b]) => (workerById.get(a)?.name ?? a).localeCompare(workerById.get(b)?.name ?? b));
        for (const [nextId, edge] of neighbors) {
          const introduced = current.introduced || edge.introduced;
          if (nextId === start.id) {
            if (!introduced) continue;
            const cycleIds = [...current.path, start.id];
            const cycleNames = cycleIds.map(id => workerById.get(id)?.name ?? id);
            const witnesses = new Set<string>();
            for (let i = 0; i < cycleIds.length - 1; i += 1) {
              const fromId = cycleIds[i];
              const toId = cycleIds[i + 1];
              if (!fromId || !toId) continue;
              for (const witness of adjacency.get(fromId)?.get(toId)?.witnesses ?? []) witnesses.add(witness);
            }
            layoutError(
              'LAYOUT_WORKER_POOL_CYCLE',
              `layout.workers creates a child-workflow cycle (${cycleNames.join(' -> ')}) via ${[...witnesses].sort().join(', ')}, which can exhaust durableSlots and deadlock.`,
            );
          }
          if (visited.has(nextId)) continue;
          visited.add(nextId);
          queue.push({ path: [...current.path, nextId], introduced });
        }
      }
    }
  }
}

/** Renames the processor's own generated resources (Deployment, policies, source bundle, consumer) to the group. */
function renamedProcessorResources(resources: NonNullable<ApplicationProcessorNode['generatedResources']>, from: string, to: string): NonNullable<ApplicationProcessorNode['generatedResources']> {
  const workload = resources.find(resource => resource.role === 'workload');
  const previous = typeof workload?.resource?.name === 'string' ? workload.resource.name : undefined;
  if (!previous) return resources;
  const rename = (value: string): string => value === previous || value.startsWith(`${previous}-`) || value.startsWith(`${previous}.`)
    ? `${to}${value.slice(previous.length)}` : value;
  return resources.map(resource => {
    const own = resource.role !== 'providerDependency' || resource.resource?.kind === 'Consumer';
    const name = resource.resource?.name;
    const artifact = resource.artifact;
    return {
      ...resource,
      graphNode: { nodeId: resource.graphNode.nodeId === from ? `processor.${to}` : resource.graphNode.nodeId },
      ...(own && resource.resource && typeof name === 'string' ? { resource: { ...resource.resource, name: rename(name) } } : {}),
      ...(own && artifact && typeof artifact.name === 'string' ? { artifact: { ...artifact, name: rename(artifact.name) } } : {}),
    };
  });
}

function projectCommands(graph: ApplicationGraph, groups: readonly ApplicationLayoutCommandGroup[], projection: Projection): void {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const processors = graph.nodes.filter((node): node is ApplicationProcessorNode => node.kind === 'processor');
  const placed = placeUnits('commands', groups, processors.map(node => ({ id: node.id, name: node.name, databases: processorDatabases(nodes, node) })), true);
  for (const { group, units } of placed) {
    const ordered = units.map(unit => processors.find(node => node.id === unit.id)).filter((node): node is ApplicationProcessorNode => node !== undefined);
    const [first] = ordered;
    if (!first) throw new Error('LAYOUT_INVALID: command group resolution failed.');
    const overrides = group.deployment ?? {};
    const requestOverrides = overrides.resources?.requests;
    const deployment = (node: ApplicationProcessorNode) => ({ ...node.deployment,
      ...(overrides.replicas === undefined ? {} : { replicas: overrides.replicas }),
      ...(overrides.concurrency === undefined ? {} : { concurrency: overrides.concurrency }),
      ...(overrides.memoryRequestMiB !== undefined || requestOverrides ? {
        resources: {
          ...node.deployment.resources,
          requests: {
            ...node.deployment.resources.requests,
            ...(overrides.memoryRequestMiB !== undefined ? { memory: `${Math.ceil(overrides.memoryRequestMiB / 32) * 32}Mi` } : {}),
            ...(requestOverrides?.cpu !== undefined ? { cpu: requestOverrides.cpu } : {}),
            ...(requestOverrides?.memory !== undefined ? { memory: requestOverrides.memory } : {}),
          },
        },
      } : {}),
    });
    if (ordered.some(node => !sameValue(deployment(node), deployment(first)))) {
      layoutError('LAYOUT_GROUP_DEPLOYMENT_MIXED', `command group ${group.name} merges processors with different deployment policies (${ordered.map(node => node.name).join(', ')}); align them or set replicas and concurrency on the group.`);
    }
    if (ordered.some(node => node.runtimeImage !== first.runtimeImage) || ordered.some(node => node.eventLog?.nodeId !== first.eventLog?.nodeId)) {
      layoutError('LAYOUT_GROUP_DEPLOYMENT_MIXED', `command group ${group.name} merges processors with different images or event logs.`);
    }
    const id = `processor.${group.name}`;
    if (graph.nodes.some(node => node.id === id && !ordered.some(member => member.id === node.id))) {
      layoutError('LAYOUT_GROUP_NAME_COLLISION', `command group ${group.name} takes the name of a processor it does not hold.`);
    }
    const handlers = [...new Map(ordered.flatMap(node => node.handlers).map(handler => [handler.nodeId, handler])).values()];
    const merged: ApplicationProcessorNode = {
      ...first, id, name: group.name, handlers, deployment: deployment(first),
      ...(first.generatedResources === undefined ? {} : { generatedResources: renamedProcessorResources(first.generatedResources, first.id, group.name) }),
      layout: placement('commands', group, ordered.map(node => node.name)),
    };
    for (const node of ordered) {
      projection.removed.add(node.id);
      if (node.id !== id) projection.renamed.set(node.id, id);
    }
    projection.added.push(merged);
  }
}

function projectStreams(graph: ApplicationGraph, groups: readonly ApplicationLayoutStreamGroup[], projection: Projection): void {
  const streams = graph.nodes.filter((node): node is ApplicationStreamProcessorNode => node.kind === 'streamProcessor');
  const placed = placeUnits('streams', groups, streams.map(node => ({ id: node.id, name: node.name, databases: new Set([node.database.name]) })), true);
  for (const { group, units } of placed) {
    const members = units.map(unit => unit.name);
    const overrides = group.deployment;
    const requestOverrides = overrides?.resources?.requests;
    for (const unit of units) {
      const node = streams.find(candidate => candidate.id === unit.id);
      if (!node) throw new Error('LAYOUT_INVALID: stream group resolution failed.');
      projection.replaced.set(node.id, {
        ...node,
        processorGroup: group.name,
        ...(overrides ? {
          deployment: {
            ...node.deployment,
            ...(overrides.replicas === undefined ? {} : { replicas: overrides.replicas }),
            ...(overrides.concurrency === undefined ? {} : { concurrency: overrides.concurrency }),
            ...(overrides.memoryRequestMiB !== undefined || requestOverrides ? {
              resources: {
                ...node.deployment.resources,
                requests: {
                  ...node.deployment.resources.requests,
                  ...(overrides.memoryRequestMiB !== undefined ? { memory: `${Math.ceil(overrides.memoryRequestMiB / 32) * 32}Mi` } : {}),
                  ...(requestOverrides?.cpu !== undefined ? { cpu: requestOverrides.cpu } : {}),
                  ...(requestOverrides?.memory !== undefined ? { memory: requestOverrides.memory } : {}),
                },
              },
            } : {}),
          },
        } : {}),
        layout: placement('streams', group, members),
      });
    }
  }
}

interface Partition { readonly group: ApplicationLayoutHttpGroup; readonly gateway: ApplicationGatewayNode; readonly id: string; readonly queries: ReadonlySet<string> }

function projectHttp(graph: ApplicationGraph, groups: readonly ApplicationLayoutHttpGroup[], projection: Projection): readonly Partition[] {
  const gateways = graph.nodes.filter((node): node is ApplicationGatewayNode => node.kind === 'gateway');
  const moved = new Map<string, string>();
  const partitions: Partition[] = [];
  for (const group of groups) {
    const [member] = group.members;
    if (!member) throw new Error('LAYOUT_INVALID: empty HTTP group.');
    if (group.reason === undefined) {
      layoutError('LAYOUT_SPLIT_REASON_REQUIRED', `http group ${group.name} splits queries off gateway ${member.gateway} and needs a reason (${applicationLayoutSplitReasons.join(' | ')}) and a one-line note.`);
    }
    const gateway = gateways.find(node => node.name === member.gateway);
    if (!gateway) layoutError('LAYOUT_UNKNOWN_NAME', `http group ${group.name} names gateway ${member.gateway}, which this application does not declare (known: ${gateways.map(node => node.name).sort().join(', ') || '<none>'}).`);
    const served = new Set(gateway.queries.map(query => query.nodeId));
    const selected = member.queries === 'anonymous'
      ? graph.nodes.flatMap(node => node.kind === 'query' && served.has(node.id)
        && node.authority?.classification === 'public' && node.authority.anonymousAccess === true ? [node.id.slice('query.'.length)] : [])
      : member.queries;
    if (selected.length === 0) layoutError('LAYOUT_GATEWAY_PARTITION_EMPTY', `gateway ${gateway.name} serves no anonymous queries for ${group.name}.`);
    const queries = new Set<string>();
    for (const query of selected) {
      const nodeId = `query.${query}`;
      if (!served.has(nodeId)) layoutError('LAYOUT_UNKNOWN_NAME', `http group ${group.name} moves query ${query}, which gateway ${gateway.name} does not serve.`);
      const previous = moved.get(nodeId);
      if (previous !== undefined) layoutError('LAYOUT_UNIT_DOUBLE_PLACED', `query ${query} is placed in ${previous} and ${group.name}.`);
      moved.set(nodeId, group.name);
      queries.add(nodeId);
    }
    const id = `gateway.${group.name}`;
    if (graph.nodes.some(node => node.id === id)) layoutError('LAYOUT_GROUP_NAME_COLLISION', `http group ${group.name} takes the name of an existing gateway.`);
    partitions.push({ group, gateway, id, queries });
  }
  for (const gateway of gateways) {
    const own = partitions.filter(partition => partition.gateway.id === gateway.id);
    if (own.length === 0) continue;
    const remaining = gateway.queries.filter(query => !moved.has(query.nodeId));
    if (remaining.length + gateway.commands.length + gateway.subscriptions.length === 0) {
      layoutError('LAYOUT_GATEWAY_PARTITION_EMPTY', `the layout moves every operation off gateway ${gateway.name}; keep at least one there or move fewer.`);
    }
    projection.replaced.set(gateway.id, { ...gateway, queries: remaining });
    for (const partition of own) {
      const {
        commandAuthorizationSource: _source, commandAuthorizationDependencies: _dependencies,
        commandAuthorizationLocation: _location, commandAuthorizationUnresolved: _unresolved, ...shared
      } = gateway;
      const overrides = partition.group.deployment;
      const deployment = shared.deployment && overrides ? {
        ...shared.deployment,
        ...(overrides.replicas === undefined ? {} : { replicas: overrides.replicas }),
        ...(overrides.workingSetMiB === undefined ? {} : { workingSetMiB: overrides.workingSetMiB }),
        ...(overrides.memoryRequestMiB === undefined ? {} : { memoryRequestMiB: overrides.memoryRequestMiB }),
        ...(overrides.resources?.requests ? {
          resources: {
            ...shared.deployment.resources,
            requests: {
              ...shared.deployment.resources?.requests,
              ...overrides.resources.requests,
            },
          },
        } : {}),
      } : shared.deployment;
      projection.added.push({ ...shared, id: partition.id, name: partition.group.name,
        ...(deployment ? { deployment } : {}),
        queries: gateway.queries.filter(query => partition.queries.has(query.nodeId)), commands: [], subscriptions: [],
        layout: placement('http', partition.group, [gateway.name]) });
    }
  }
  return partitions;
}

/** Rewrites `{ nodeId }` references to merged members; returns the same object when nothing changed. */
function rewriteReferences<T>(value: T, renamed: ReadonlyMap<string, string>): T {
  if (renamed.size === 0 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(entry => { const rewritten = rewriteReferences(entry, renamed); if (rewritten !== entry) changed = true; return rewritten; });
    // typecast: the rewritten array has the same element shapes, with only node ids replaced.
    return (changed ? next : value) as T;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const rewritten = key === 'nodeId' && typeof entry === 'string' && renamed.has(entry) ? renamed.get(entry) : rewriteReferences(entry, renamed);
    if (rewritten !== entry) changed = true;
    next[key] = rewritten;
  }
  // typecast: the rewritten record has the same fields, with only node ids replaced.
  return (changed ? next : value) as T;
}

function uniqueBy<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...new Map(values.map(value => [key(value), value])).values()];
}

/**
 * Applies a profile's layout to its selected graph. Without a layout this returns the
 * graph unchanged (the same object), so compiled output stays byte for byte as before.
 */
export function applicationGraphWithLayout(graph: ApplicationGraph, layout: ApplicationLayout | undefined): ApplicationGraph {
  if (layout === undefined) return graph;
  const checked = snapshotApplicationLayout(layout);
  const projection: Projection = { removed: new Set(), replaced: new Map(), added: [], renamed: new Map() };
  if (checked.workers) projectWorkers(graph, checked.workers, projection);
  if (checked.commands) projectCommands(graph, checked.commands, projection);
  if (checked.streams) projectStreams(graph, checked.streams, projection);
  const partitions = checked.http ? projectHttp(graph, checked.http, projection) : [];
  const { renamed } = projection;
  const nodes = [
    ...graph.nodes.filter(node => !projection.removed.has(node.id)).map(node => rewriteReferences(projection.replaced.get(node.id) ?? node, renamed)),
    ...projection.added.map(node => rewriteReferences(node, renamed)),
  ];
  // A partition takes its queries' exposure edges and a copy of every other edge of its gateway.
  const partitionEdges = (edge: ApplicationGraphEdge): readonly ApplicationGraphEdge[] => {
    const out: ApplicationGraphEdge[] = [];
    let keep = true;
    for (const partition of partitions) {
      const gateway = partition.gateway.id;
      if (edge.from.nodeId === gateway && partition.queries.has(edge.to.nodeId)) {
        keep = false;
        out.push({ ...edge, from: { nodeId: partition.id } });
      } else if (edge.from.nodeId === gateway && edge.relationship !== 'exposes') out.push({ ...edge, from: { nodeId: partition.id } });
      else if (edge.to.nodeId === gateway) out.push({ ...edge, to: { nodeId: partition.id } });
    }
    return keep ? [edge, ...out] : out;
  };
  const edges = uniqueBy(graph.edges.flatMap(partitionEdges).map(edge => rewriteReferences(edge, renamed))
    .filter(edge => edge.from.nodeId !== edge.to.nodeId), edge => `${edge.from.nodeId}\u0000${edge.relationship}\u0000${edge.to.nodeId}`);
  // Requirements and bindings named for a merged member move to the group; a partition copies its gateway's.
  const renameRequirement = (id: string): string => {
    for (const [from, to] of renamed) if (id.startsWith(`requirement.${from}.`)) return `requirement.${to}.${id.slice(`requirement.${from}.`.length)}`;
    return id;
  };
  const requirementCopies = (requirement: ApplicationProviderRequirement): readonly ApplicationProviderRequirement[] => [requirement,
    ...partitions.filter(partition => requirement.consumer.nodeId === partition.gateway.id).map(partition => ({ ...requirement,
      id: requirement.id.split(partition.gateway.id).join(partition.id), consumer: { nodeId: partition.id } }))];
  const renameText = (value: string): string => [...renamed].reduce((current, [from, to]) => current.split(from).join(to), value);
  const providerRequirements = uniqueBy(graph.providerRequirements.flatMap(requirementCopies)
    .map(requirement => rewriteReferences({ ...requirement, id: renameRequirement(requirement.id),
      ...(requirement.consumer.nodeId !== (renamed.get(requirement.consumer.nodeId) ?? requirement.consumer.nodeId) ? { diagnostics: {
        missing: renameText(requirement.diagnostics.missing), ambiguous: renameText(requirement.diagnostics.ambiguous) } } : {}) }, renamed)),
  requirement => requirement.id);
  const bindingCopies = (binding: ApplicationProviderBindingContract): readonly ApplicationProviderBindingContract[] => {
    const requirement = graph.providerRequirements.find(candidate => candidate.id === binding.requirement);
    return [binding, ...partitions.filter(partition => requirement?.consumer.nodeId === partition.gateway.id)
      .map(partition => ({ ...binding, requirement: binding.requirement.split(partition.gateway.id).join(partition.id) }))];
  };
  const providerBindings = uniqueBy(graph.providerBindings.flatMap(bindingCopies)
    .map(binding => rewriteReferences({ ...binding, requirement: renameRequirement(binding.requirement) }, renamed)), binding => binding.requirement);
  const { foundation, ...rest } = normalizeApplicationGraphArtifact({ ...graph, nodes, edges, providerRequirements, providerBindings });
  return foundation ? withDerivedApplicationGraphFoundation(rest) : rest;
}

/** The groups a projected graph carries, for plans, `explain` and reports. */
export function applicationLayoutGroups(graph: ApplicationGraph): readonly (ApplicationLayoutPlacement & { readonly nodeIds: readonly string[] })[] {
  const groups = new Map<string, ApplicationLayoutPlacement & { nodeIds: string[] }>();
  for (const node of graph.nodes) {
    if (!node.layout) continue;
    const key = `${node.layout.kind}/${node.layout.group}`;
    const entry = groups.get(key) ?? { ...node.layout, nodeIds: [] };
    entry.nodeIds.push(node.id);
    groups.set(key, entry);
  }
  return [...groups.values()].sort((left, right) => kinds.indexOf(left.kind) - kinds.indexOf(right.kind) || (left.group < right.group ? -1 : 1));
}
