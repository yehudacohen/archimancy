// typecast-file-boundary: the compile output's JSON files are the compiler's own emitted graph, plans and manifest, read back at this boundary.
// Per-workload PostgreSQL access of a compile output (docs/per-workload-postgres-roles.md), for tests and
// tools that run the generated workloads against their own database. It reads the compiled graph, the
// selected profile's plan and the runtime artifacts, and returns exactly what the Local lowering grants
// each workload's login role, so a test that provisions these roles (with the statements of
// `@archimancy/operations`' `applicationPostgresWorkloadRole*`) refuses an undeclared read as Local does.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import type { ApplicationLayoutDatabaseEndpoint, ApplicationLayoutReadEndpointMode } from '@archimancy/core/layout';
import { type ApplicationLocalWorkloadTableAccess, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { readLocalApplicationHostArtifact, readLocalRuntimeArtifacts } from './runtime-artifact-inventory.js';

export interface LocalWorkloadDatabaseAccess {
  /** `runtime:<artifact id>`, the workload that holds the connection. */
  readonly workloadIdentity: string;
  /** The name of the workload's compiled Deployment, StatefulSet or Job. */
  readonly workloadName: string;
  /** The process group member the connection belongs to (`process` for a whole workload); it names the member's own role. */
  readonly environmentScopeIdentity: string;
  /** The environment variable the workload reads its connection URL from. */
  readonly connectionEnvName: string;
  /** The selected database implementation; Local gives one login role per workload and implementation. */
  readonly implementationId: string;
  readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
  /** Functions in `public` the role may execute. */
  readonly functions: readonly string[];
  /** Stores that still create their schema at startup; Local keeps the shared runtime role for such a workload. */
  readonly deferredStores: readonly string[];
  /** Optional read-only endpoint routing selected by `layout.http[].databaseEndpoint`. */
  readonly databaseEndpoint?: ApplicationLayoutDatabaseEndpoint;
  /** Optional endpoint selection mode when `databaseEndpoint` is `'read-service'`. */
  readonly readEndpointMode?: ApplicationLayoutReadEndpointMode;
}

/**
 * Every Local workload database connection of one compile output with its login role's access. `manifestPath`
 * is the output's `typekro-composition.json` (the compile result's `artifacts.manifestJsonPath`); `buildRoot` is
 * the root its runtime artifacts were emitted under, which defaults to the manifest's folder.
 */
export async function readLocalWorkloadDatabaseAccess(manifestPath: string, buildRoot = dirname(manifestPath),
  /** The execution target the output was compiled for; a cluster deployment grants its workloads the same way. */
  target: 'local' | 'kubernetes' = 'local'): Promise<readonly LocalWorkloadDatabaseAccess[]> {
  const folder = dirname(manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { readonly spec?: { readonly selectedProfile?: unknown } };
  const profile = manifest.spec?.selectedProfile;
  if (typeof profile !== 'string') throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_PROFILE_MISSING');
  const graph = JSON.parse(await readFile(join(folder, 'application-graph.json'), 'utf8')) as ApplicationGraph;
  const plans = (JSON.parse(await readFile(join(folder, 'application-implementation-plans.json'), 'utf8')) as {
    readonly plans: readonly ApplicationImplementationPlan[];
  }).plans.filter(plan => plan.profile.id === profile);
  const [plan] = plans;
  if (!plan || plans.length !== 1) throw new Error('LOCAL_WORKLOAD_DATABASE_ACCESS_PLAN_AMBIGUOUS');
  const host = await readLocalApplicationHostArtifact(manifestPath, buildRoot);
  const artifacts = [...await readLocalRuntimeArtifacts(manifestPath, buildRoot, target), ...(host ? [host] : [])];
  const names = new Map(artifacts.map(artifact => [`runtime:${applicationRuntimeArtifactId(artifact)}`, artifact.name]));
  return Object.freeze(applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts }).map(connection => Object.freeze({
    workloadIdentity: connection.workloadIdentity, workloadName: names.get(connection.workloadIdentity) ?? connection.workloadIdentity,
    environmentScopeIdentity: connection.environmentScopeIdentity, connectionEnvName: connection.connectionEnvName,
    implementationId: connection.implementationId, tables: connection.tables, functions: connection.functions,
    deferredStores: connection.deferredStores,
    ...(connection.databaseEndpoint === undefined ? {} : { databaseEndpoint: connection.databaseEndpoint }),
    ...(connection.readEndpointMode === undefined ? {} : { readEndpointMode: connection.readEndpointMode }),
  })));
}
