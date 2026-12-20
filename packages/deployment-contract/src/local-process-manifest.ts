// The Local process manifest (production layouts L6): which processes a Ready Local run spawned, which layout group
// and member units each one hosts, and the workload it runs. Footprint tools attribute RSS and CPU per process group
// and count processes from it. It holds no environment values, credentials or paths: a process is identified by its
// pid, its kind, its group, its units and its generated workload name.
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import type { ApplicationRuntimeArtifact } from './runtime-artifact.js';

/** File name of the manifest in a Local run's state directory. Written at Ready, replaced on every Ready after an update or restart, removed at close. */
export const applicationLocalProcessManifestFileName = 'process-manifest.json';

export const applicationLocalProcessManifestApiVersion = 'archimancy.localProcessManifest/v1alpha1';

export const applicationLocalProcessKinds = /* @__PURE__ */ Object.freeze([
  'http', 'worker', 'command-processor', 'stream-processor', 'scheduler', 'feed-consumer', 'search-indexer', 'projection',
  'actor', 'mcp', 'agent', 'job', 'operator', 'lakehouse', 'framework', 'other',
] as const);
export type ApplicationLocalProcessKind = typeof applicationLocalProcessKinds[number];

/** What a process hosts, known from the compiled graph before anything starts. */
export interface ApplicationLocalProcessManifestEntry {
  /** The Local process resource id, the same id the application's process outputs use. */
  readonly nodeId: string;
  readonly kind: ApplicationLocalProcessKind;
  /** The layout group, or the authored group or unit name when no layout placed this process. */
  readonly group: string;
  /** Present only when the selected profile's layout placed this process. */
  readonly layout?: Pick<ApplicationLayoutPlacement, 'kind' | 'reason' | 'note'>;
  /** The authored units the process hosts: the layout's members, a stream group's handlers, or the one authored unit. */
  readonly units: readonly string[];
  /** The generated workload the process runs. */
  readonly workload: { readonly name: string; readonly role: ApplicationRuntimeArtifact['role'] };
}

export interface ApplicationLocalProcessManifestProcess extends ApplicationLocalProcessManifestEntry {
  readonly pid: number;
}

export interface ApplicationLocalProcessManifest {
  readonly apiVersion: typeof applicationLocalProcessManifestApiVersion;
  readonly application: string;
  readonly profile: string;
  /** 1 for the first Ready of the run, then one more for each later Ready (update, host restart, reconcile). */
  readonly sequence: number;
  /** True when the profile's layout placed at least one process. */
  readonly layout: boolean;
  /** Sorted by process node id. */
  readonly processes: readonly ApplicationLocalProcessManifestProcess[];
}

type ApplicationLayoutPlacement = NonNullable<ApplicationGraphNode['layout']>;

interface ProcessInput { readonly nodeId: string; readonly artifact: Pick<ApplicationRuntimeArtifact, 'nodeId' | 'name' | 'role' | 'processGroupMembers'> }

function kindOfNode(node: ApplicationGraphNode | undefined): ApplicationLocalProcessKind | undefined {
  switch (node?.kind) {
    case 'gateway': case 'server': return 'http';
    case 'workflowWorker': return 'worker';
    case 'processor': return 'command-processor';
    case 'streamProcessor': return 'stream-processor';
    case 'schedule': return 'scheduler';
    case 'feed': return 'feed-consumer';
    case 'index': return 'search-indexer';
    case 'projection': return 'projection';
    case 'actor': return 'actor';
    case 'mcpServer': return 'mcp';
    case 'codeAgent': case 'aiAgent': return 'agent';
    case 'operator': return 'operator';
    case 'job': case 'workloadJob': return 'job';
    default: return undefined;
  }
}

function kindOfProcess(artifact: ProcessInput['artifact'], node: ApplicationGraphNode | undefined, application: string): ApplicationLocalProcessKind {
  if (artifact.processGroupMembers?.length) return 'stream-processor';
  if (artifact.nodeId === `schedule-control.${application}`) return 'scheduler';
  const byNode = kindOfNode(node);
  if (byNode) return byNode;
  if (artifact.nodeId.startsWith('framework.')) return 'framework';
  switch (artifact.role) {
    case 'http': return 'http';
    case 'workflow': return 'worker';
    case 'processor': return 'command-processor';
    case 'agent': return 'agent';
    case 'mcp': return 'mcp';
    case 'job': return 'job';
    case 'operator': return 'operator';
    case 'lakehouse': return 'lakehouse';
    case 'reactive': return 'other';
  }
}

/**
 * Describes each Local process from the compiled graph (the profile-selected one, so a layout is already applied)
 * and the runtime artifacts it runs. Pure: no pid, no environment, no path.
 */
export function applicationLocalProcessManifestEntries(
  graph: Pick<ApplicationGraph, 'metadata' | 'nodes'> | undefined,
  processes: readonly ProcessInput[],
): readonly ApplicationLocalProcessManifestEntry[] {
  const byId = new Map((graph?.nodes ?? []).map(node => [node.id, node] as const));
  const application = graph?.metadata.name ?? '';
  return Object.freeze(processes.map(process => {
    const { artifact } = process;
    const members = (artifact.processGroupMembers ?? []).flatMap(member => { const node = byId.get(member.nodeId); return node ? [node] : []; });
    const node = byId.get(artifact.nodeId) ?? members[0];
    const placement = node?.layout;
    const memberGroup = members[0]?.kind === 'streamProcessor' ? members[0].processorGroup : undefined;
    const group = placement?.group ?? memberGroup ?? node?.name ?? artifact.name;
    const units = placement ? [...placement.members]
      : members.length ? members.map(member => member.name).sort() : [node?.name ?? artifact.name];
    return Object.freeze({ nodeId: process.nodeId, kind: kindOfProcess(artifact, node, application), group,
      ...(placement ? { layout: Object.freeze({ kind: placement.kind, ...(placement.reason ? { reason: placement.reason } : {}),
        ...(placement.note ? { note: placement.note } : {}) }) } : {}),
      units: Object.freeze(units), workload: Object.freeze({ name: artifact.name, role: artifact.role }) });
  }).sort((left, right) => left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0));
}

/**
 * Joins the entries with the live pids at Ready. Refuses when a live process has no entry or an entry has no live
 * process, so the manifest never lists a process that is not running nor omits one that is.
 */
export function applicationLocalProcessManifest(input: {
  readonly application: string;
  readonly profile: string;
  readonly sequence: number;
  readonly entries: readonly ApplicationLocalProcessManifestEntry[];
  readonly live: readonly { readonly nodeId: string; readonly pid: number }[];
}): ApplicationLocalProcessManifest {
  const pids = new Map(input.live.map(value => [value.nodeId, value.pid] as const));
  if (pids.size !== input.live.length || pids.size !== input.entries.length) throw new Error('LOCAL_PROCESS_MANIFEST_PROCESSES_MISMATCH');
  const processes = input.entries.map(entry => {
    const pid = pids.get(entry.nodeId);
    if (pid === undefined || !Number.isSafeInteger(pid) || pid < 1) throw new Error('LOCAL_PROCESS_MANIFEST_PROCESSES_MISMATCH');
    return Object.freeze({ ...entry, pid });
  }).sort((left, right) => left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0);
  return Object.freeze({ apiVersion: applicationLocalProcessManifestApiVersion, application: input.application, profile: input.profile,
    sequence: input.sequence, layout: processes.some(process => process.layout !== undefined), processes: Object.freeze(processes) });
}
