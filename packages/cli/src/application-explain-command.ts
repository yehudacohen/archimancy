// typecast-file-boundary: compiler-owned graph/catalog/deployment JSON is discriminator-checked before explanation rendering.
import { constants } from 'node:fs';
import { access, open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  ApplicationGraph,
  ApplicationGraphNode,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
} from '@archimancy/core';
import { validateApplicationGraph } from '@archimancy/core';
import { applicationRedundantStaticGrants, compileApplicationWorkloadAuthority } from '@archimancy/compiler';
import {
  decodeApplicationDeploymentGraph,
  type ApplicationDeploymentGraph,
} from '@archimancy/deployment-contract';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command.js';

const compileCachePhases = new Set(['compile-cache-hit', 'compile-cache-miss', 'compile-cache-disabled',
  'web-build-cache-hit', 'web-build-cache-miss', 'web-build-cache-disabled', 'web-build-cache-entry-corrupt',
  'web-build-cache-source-changed', 'web-build-cache-nondeterministic', 'web-build-cache-unavailable',
  'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT', 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED',
  'LOCAL_COMPILE_CACHE_NONDETERMINISTIC', 'LOCAL_COMPILE_CACHE_UNAVAILABLE']);

export function localCompileCacheDecisions(phases: readonly unknown[]): string[] {
  return phases.flatMap(row => {
    const phase: unknown = row && typeof row === 'object' ? Object.getOwnPropertyDescriptor(row, 'phase')?.value : undefined;
    return typeof phase === 'string' && compileCachePhases.has(phase) ? [phase] : [];
  });
}

/** An explicit owner observation, never a new compile or a launch proof. */
export async function explainLocalCompile(directory: string, io: ApplicationDeploymentCommandIo, json?: boolean): Promise<number> {
  try {
    const file = await open(resolve(io.cwd, directory, 'latest.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let source: unknown;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > 128 * 1024) {
        throw new Error('invalid Local observation');
      }
      const bytes = Buffer.alloc(stat.size + 1);
      let count = 0;
      while (count < bytes.length) {
        const { bytesRead } = await file.read(bytes, count, bytes.length - count, count);
        if (bytesRead === 0) break;
        count += bytesRead;
      }
      const after = await file.stat();
      if (count !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
        throw new Error('changed Local observation');
      }
      source = JSON.parse(bytes.subarray(0, count).toString('utf8'));
    } finally { await file.close(); }
    if (!source || typeof source !== 'object' || Reflect.get(source, 'apiVersion') !== 'archimancy.localNativeAdmissionObservation/v1alpha1') {
      throw new Error('invalid Local observation');
    }
    const observation: unknown = Reflect.get(source, 'observation');
    if (!observation || typeof observation !== 'object') throw new Error('invalid Local observation');
    const phases: unknown = Reflect.get(observation, 'phases'), elapsedMs: unknown = Reflect.get(observation, 'elapsedMs');
    if (!Array.isArray(phases) || typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new Error('invalid Local observation');
    }
    const recorded = localCompileCacheDecisions(phases);
    if (json) io.stdout(JSON.stringify({ elapsedMs, compileCache: recorded }));
    else {
      io.stdout(`Local admission took ${(elapsedMs / 1000).toFixed(2)} seconds.`);
      io.stdout(recorded.length ? recorded.join('\n') : 'No compile cache decision was recorded.');
    }
    return 0;
  } catch {
    io.stderr('A readable Local admission observation is required.');
    return 1;
  }
}

export interface ApplicationExplainCommandOptions {
  readonly outDir: string;
  readonly json?: boolean;
}

export async function explainCompiledApplicationOperation(
  query: string,
  options: ApplicationExplainCommandOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const directory = resolve(io.cwd, options.outDir, 'typekro');
  const graph = await readApplicationGraph(
    resolve(directory, 'application-graph.json'),
  );
  const catalog = await readOperationCatalog(
    resolve(directory, 'operation-catalog.json'),
  );
  const operation = resolveOperation(catalog, query);
  const sourceGraphDigest = await readSourceGraphDigest(
    resolve(directory, 'typekro-composition.json'),
  );
  const deployment = await optionalDeploymentGraph(
    resolve(directory, 'application-deployment-graph.json'),
    sourceGraphDigest,
  );
  const report = applicationOperationExplanation(
    graph,
    catalog,
    operation,
    deployment,
    query,
  );
  if (options.json) {
    io.stdout(JSON.stringify(report));
    return 0;
  }
  renderHumanExplanation(report, io);
  return 0;
}

function applicationOperationExplanation(
  graph: ApplicationGraph,
  catalog: ApplicationOperationCatalog,
  operation: ApplicationOperationDescriptor,
  deployment: ApplicationDeploymentGraph | undefined,
  query: string,
) {
  const seedIds = new Set<string>([operation.placement.nodeId]);
  if (operation.target) {
    const target = graph.nodes.find(
      (node) =>
        (node.kind === 'model' || node.kind === 'crd')
        && node.name === operation.target?.model,
    );
    if (target) seedIds.add(target.id);
  }
  for (const node of graph.nodes) {
    if (
      (node.kind === 'command' || node.kind === 'event')
      && JSON.stringify(node).includes(operation.id)
    ) {
      seedIds.add(node.id);
    }
  }
  const relatedIds = graphNeighborhood(graph, seedIds, 2);
  const nodes = graph.nodes.filter((node) => relatedIds.has(node.id));
  const edges = graph.edges.filter(
    (edge) =>
      relatedIds.has(edge.from.nodeId) && relatedIds.has(edge.to.nodeId),
  );
  const requirements = graph.providerRequirements.filter((requirement) =>
    relatedIds.has(requirement.consumer.nodeId));
  const requirementIds = new Set(requirements.map((requirement) => requirement.id));
  const bindings = graph.providerBindings.filter((binding) =>
    requirementIds.has(binding.requirement));
  const providerIds = new Set(
    bindings.map((binding) => binding.provider.nodeId),
  );
  const providers = graph.nodes.filter(
    (node): node is Extract<ApplicationGraphNode, { readonly kind: 'provider' }> =>
      node.kind === 'provider'
      && (providerIds.has(node.id) || relatedIds.has(node.id)),
  );
  const workloadAuthority = compileApplicationWorkloadAuthority(
    graph,
    catalog,
  ).filter((envelope) => envelope.operationId === operation.id);
  const agents = graph.nodes.filter(
    (node) =>
      node.kind === 'aiAgent'
      && node.tools.some((tool) => tool.operationId === operation.id),
  );
  const deploymentNodes = deployment?.nodes.filter((node) =>
    node.source.semanticNodeId
      ? relatedIds.has(node.source.semanticNodeId)
      : false) ?? [];
  const deploymentIds = new Set(deploymentNodes.map((node) => node.id));
  const deploymentEdges = deployment?.edges.filter(
    (edge) =>
      deploymentIds.has(edge.from)
      || deploymentIds.has(edge.to),
  ) ?? [];
  const diagnostics = validateApplicationGraph(graph).filter((diagnostic) => {
    const serialized = JSON.stringify(diagnostic);
    return [...relatedIds].some((nodeId) => serialized.includes(nodeId));
  });
  return {
    apiVersion: 'archimancy.explanation/v1alpha1',
    query,
    application: {
      name: graph.metadata.name,
      namespace: graph.metadata.namespace,
      source: graph.metadata.sourceLocation,
      catalogRevision: catalog.revision,
    },
    operation,
    authority: {
      operation: operation.authority,
      maximumWorkloadEnvelopes: workloadAuthority,
      redundantStaticGrants: applicationRedundantStaticGrants(graph, catalog)
        .filter((grant) => grant.operationId === operation.id),
    },
    graph: {
      nodes,
      edges,
      providers,
      requirements,
      bindings,
      agents,
    },
    deployment: deployment
      ? {
          identity: deployment.metadata.identity,
          strategy: deployment.metadata.strategy,
          sourceGraphDigest: deployment.metadata.sourceGraphDigest,
          profileTransition: deployment.metadata.profileTransition,
          nodes: deploymentNodes,
          edges: deploymentEdges,
        }
      : {
          state: 'not-planned',
          warning:
            'Run archimancy plan to add concrete TypeKro/Alchemy lifecycle and resource evidence.',
        },
    diagnostics,
  } as const;
}

function resolveOperation(
  catalog: ApplicationOperationCatalog,
  query: string,
): ApplicationOperationDescriptor {
  const normalized = query.trim().toLowerCase();
  const candidates = catalog.operations.filter((operation) => {
    const modelName = operation.target?.model;
    const aliases = [
      operation.id,
      operation.name,
      operation.kind,
      modelName ? `${modelName}.${operation.name}` : undefined,
      modelName ? `${modelName}.${operation.kind.split('.').at(-1)}` : undefined,
    ].filter((candidate): candidate is string => Boolean(candidate));
    return aliases.some((candidate) => candidate.toLowerCase() === normalized);
  });
  if (candidates.length === 1) return candidates[0] as ApplicationOperationDescriptor;
  if (candidates.length === 0) {
    throw new Error(
      `Operation ${query} is absent from catalog ${catalog.revision}. Available operations: ${catalog.operations.map((operation) => operation.target?.model ? `${operation.target.model}.${operation.name}` : operation.id).join(', ')}.`,
    );
  }
  throw new Error(
    `Operation ${query} is ambiguous. Use one exact operation id: ${candidates.map((operation) => operation.id).join(', ')}.`,
  );
}

function graphNeighborhood(
  graph: ApplicationGraph,
  seeds: ReadonlySet<string>,
  maximumDepth: number,
): ReadonlySet<string> {
  const visited = new Set(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < maximumDepth && frontier.length > 0; depth += 1) {
    const next = new Set<string>();
    for (const edge of graph.edges) {
      if (frontier.includes(edge.from.nodeId) && !visited.has(edge.to.nodeId)) {
        next.add(edge.to.nodeId);
      }
      if (frontier.includes(edge.to.nodeId) && !visited.has(edge.from.nodeId)) {
        next.add(edge.from.nodeId);
      }
    }
    for (const id of next) visited.add(id);
    frontier = [...next];
  }
  return visited;
}

async function readApplicationGraph(path: string): Promise<ApplicationGraph> {
  const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (
    !value
    || typeof value !== 'object'
    || Reflect.get(value, 'kind') !== 'ApplicationGraph'
    || !Array.isArray(Reflect.get(value, 'nodes'))
    || !Array.isArray(Reflect.get(value, 'edges'))
  ) {
    throw new Error(`Compiled application graph ${path} is invalid.`);
  }
  return value as ApplicationGraph;
}

async function readOperationCatalog(
  path: string,
): Promise<ApplicationOperationCatalog> {
  const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (
    !value
    || typeof value !== 'object'
    || Reflect.get(value, 'apiVersion')
      !== 'archimancy.operationCatalog/v1alpha1'
    || !Array.isArray(Reflect.get(value, 'operations'))
  ) {
    throw new Error(`Compiled operation catalog ${path} is invalid.`);
  }
  return value as ApplicationOperationCatalog;
}

async function optionalDeploymentGraph(
  path: string,
  sourceGraphDigest: string,
): Promise<ApplicationDeploymentGraph | undefined> {
  if (!await access(path).then(() => true).catch(() => false)) return undefined;
  const graph = decodeApplicationDeploymentGraph(await readFile(path, 'utf8'));
  return graph.metadata.sourceGraphDigest === sourceGraphDigest
    ? graph
    : undefined;
}

async function readSourceGraphDigest(path: string): Promise<string> {
  const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
  const spec = value && typeof value === 'object'
    ? Reflect.get(value, 'spec')
    : undefined;
  const applicationGraph = spec && typeof spec === 'object'
    ? Reflect.get(spec, 'applicationGraph')
    : undefined;
  const digest = applicationGraph && typeof applicationGraph === 'object'
    ? Reflect.get(applicationGraph, 'digest')
    : undefined;
  if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)) {
    throw new Error(
      `Compiled TypeKro bundle ${path} has no source ApplicationGraph digest.`,
    );
  }
  return digest;
}

function renderHumanExplanation(
  report: ReturnType<typeof applicationOperationExplanation>,
  io: ApplicationDeploymentCommandIo,
): void {
  io.stdout(`${report.operation.id} (${report.operation.kind})`);
  io.stdout(
    `Catalog: ${report.application.catalogRevision}; input ${report.operation.input.digest}; output ${report.operation.output.digest}`,
  );
  io.stdout(
    `Authority: ${report.operation.authority.classification}; checks ${report.operation.authority.checks.join(', ')}`,
  );
  io.stdout(
    `Placement: ${report.operation.placement.runtime} at ${report.operation.placement.nodeId}`,
  );
  io.stdout(
    `Graph: ${report.graph.nodes.length} related nodes, ${report.graph.edges.length} dependencies, ${report.graph.providers.length} providers`,
  );
  for (const provider of report.graph.providers) {
    io.stdout(
      `  provider ${provider.interface}: ${provider.implementation} (${provider.id})`,
    );
  }
  io.stdout(
    `Workload authority: ${report.authority.maximumWorkloadEnvelopes.length} maximum envelope(s)`,
  );
  for (const grant of report.authority.redundantStaticGrants) {
    io.stdout(`  note: ${grant.note}`);
  }
  if (!('state' in report.deployment)) {
    io.stdout(
      `Deployment: ${report.deployment.strategy} via ${report.deployment.nodes.length} related TypeKro/Alchemy nodes`,
    );
    for (const node of report.deployment.nodes) {
      io.stdout(
        `  ${node.kind} ${node.id}: ${node.lifecycle.ownership}/${node.lifecycle.deletion}`,
      );
    }
  } else {
    io.stdout(`Deployment: ${report.deployment.state}. ${report.deployment.warning}`);
  }
  if (report.diagnostics.length === 0) {
    io.stdout('Diagnostics: none');
  } else {
    io.stdout(`Diagnostics: ${report.diagnostics.length}`);
    for (const diagnostic of report.diagnostics) {
      io.stdout(`  ${diagnostic.code}: ${diagnostic.message}`);
    }
  }
}
