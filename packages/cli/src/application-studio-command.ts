import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  assertBranchName,
  buildRedactionSqlStatements,
  type DatabaseBranchPlan,
  type DatabaseBranchRedactionPolicy,
  executeLocalDatabaseBranchPlan,
  normalizeSqlIdentifier,
  quoteSqlIdentifier,
  type SqlBranchQueryRunner,
} from '@archimancy/runtimes';
import {
  createLiveTelemetryStreamer,
  createStudioMount,
  createStudioWorkbench,
  defineStudioWorkspace,
  loadAdmissionObservations,
  loadProcessStartupObservations,
  readStudioWorkspace,
  type StudioProcessStartupObservation,
  type StudioWarmEditComparison,
  type StudioWarmEditWaterfall,
  type StudioWorkspaceManifest,
} from '@archimancy/studio';
import postgres from 'postgres';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command.js';

export interface ApplicationStudioBannerOptions {
  readonly daemonOrigin: string;
  readonly sessionToken: string;
  readonly appOrigin?: string;
}

/** Formats the loopback `/__studio` URL and session token banner for `archimancy dev` startup. */
export function formatDevStudioBanner(options: ApplicationStudioBannerOptions): string {
  const studioUrl = `${options.daemonOrigin.replace(/\/+$/u, '')}/__studio`;
  const lines = [
    `Archimancy Studio: ${studioUrl}`,
    `Studio session token: ${options.sessionToken}`,
  ];
  if (options.appOrigin) {
    lines.push(`Studio preview target: ${options.appOrigin}`);
  }
  return lines.join('\n');
}

export interface CreateLocalDevStudioMountOptions {
  readonly projectName: string;
  readonly workspaceRoot: string;
  readonly observationsDir?: string;
  readonly startupObservationsPath?: string;
  readonly publishEvent?: Parameters<typeof createLiveTelemetryStreamer>[0]['publishEvent'];
}

/**
 * Creates a ready-to-mount local `@archimancy/studio` workbench + live telemetry
 * reader for `archimancy dev` without requiring external runners at startup.
 */
export async function createLocalDevStudioMount(options: CreateLocalDevStudioMountOptions) {
  const root = resolve(options.workspaceRoot);
  const manifestPath = join(root, 'studio.workspace.json');
  const workspace: StudioWorkspaceManifest = existsSync(manifestPath)
    ? await readStudioWorkspace(manifestPath)
    : defineStudioWorkspace({
        name: options.projectName,
        rootDir: root,
        repos: [{ id: 'app', path: '.', kind: 'archimancy', defaultSelected: true }],
      });

  const observationsDir = resolve(
    options.observationsDir ?? join(root, '.archimancy', 'local-build', 'owner-diagnostics', 'admission-observations'),
  );
  const streamer = createLiveTelemetryStreamer({
    observationsDir,
    ...(options.startupObservationsPath ? { startupObservationsPath: options.startupObservationsPath } : {}),
    ...(options.publishEvent ? { publishEvent: options.publishEvent } : {}),
  });

  const workbench = createStudioWorkbench({
    workspace,
    agentRunner: {
      id: 'local-dev-author',
      async run() {
        throw new Error(
          'STUDIO_AGENT_RUNNER_NOT_CONFIGURED: Configure an agentRunner (or start archimancy dev --agent) to run autonomous Workbench edits.',
        );
      },
    },
    isolatedReviewer: {
      id: 'local-dev-reviewer',
      async review() {
        throw new Error(
          'STUDIO_ISOLATED_REVIEWER_NOT_CONFIGURED: Configure an isolatedReviewer to review Workbench runs.',
        );
      },
    },
    ...(options.publishEvent
      ? {
          onRunUpdated: (run) => {
            options.publishEvent?.('workbench-run-updated', { run });
          },
        }
      : {}),
  });

  const mount = createStudioMount({
    workbench,
    getTelemetry: async () => (await streamer.syncOnce()).latestWaterfall,
  });

  return Object.freeze({ mount, workbench, streamer, workspace });
}

export interface ApplicationStudioStatusOptions {
  readonly portalPort?: number;
  readonly daemonOrigin?: string;
  readonly workspace?: string;
  readonly observationsDir?: string;
  readonly startupObservationsPath?: string;
  readonly json?: boolean;
  /** Injectable fetch for deterministic loopback health checks in tests. */
  readonly fetchImpl?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
}

export interface ApplicationStudioStatusReport {
  readonly apiVersion: 'archimancy.studioStatus/v1alpha1';
  readonly studioUrl: string;
  readonly daemonReachable: boolean;
  readonly workspace: {
    readonly name: string;
    readonly manifestPath?: string;
    readonly repoCount: number;
    readonly repoIds: readonly string[];
  };
  readonly telemetry: {
    readonly observationsDir: string;
    readonly runCount: number;
    readonly latestWaterfall?: StudioWarmEditWaterfall;
    readonly latestComparison?: StudioWarmEditComparison;
    readonly startupObservations: readonly StudioProcessStartupObservation[];
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateLoopbackUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`STUDIO_CLI_URL_INVALID: Invalid ${label} URL ${JSON.stringify(rawUrl)}.`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `STUDIO_CLI_NON_LOOPBACK_FORBIDDEN: ${label} must target a loopback host (127.0.0.1, localhost, or [::1]); received ${JSON.stringify(parsed.hostname)}.`,
    );
  }
  return parsed;
}

/** Runs `archimancy studio status` — inspects workspace, loopback Studio daemon, and latest warm-edit telemetry. */
export async function runApplicationStudioStatus(
  options: ApplicationStudioStatusOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const cwd = resolve(io.cwd);
  const daemonOrigin = options.daemonOrigin
    ? validateLoopbackUrl(options.daemonOrigin, 'daemonOrigin').origin
    : `http://127.0.0.1:${options.portalPort ?? 4388}`;
  const studioUrl = `${daemonOrigin}/__studio`;

  const explicitManifest = options.workspace ? resolve(cwd, options.workspace) : join(cwd, 'studio.workspace.json');
  const hasManifest = existsSync(explicitManifest);
  const workspace = hasManifest
    ? await readStudioWorkspace(explicitManifest)
    : defineStudioWorkspace({
        name: basename(cwd) || 'archimancy-workspace',
        rootDir: cwd,
        repos: [{ id: 'app', path: '.', kind: 'archimancy', defaultSelected: true }],
      });

  const observationsDir = resolve(
    cwd,
    options.observationsDir ?? join('.archimancy', 'local-build', 'owner-diagnostics', 'admission-observations'),
  );
  const [runs, startupObservations] = await Promise.all([
    loadAdmissionObservations(observationsDir),
    options.startupObservationsPath
      ? loadProcessStartupObservations(resolve(cwd, options.startupObservationsPath))
      : Promise.resolve(Object.freeze([])),
  ]);

  let daemonReachable = false;
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(studioUrl, { method: 'GET', signal: AbortSignal.timeout(1_500) });
    daemonReachable = response.status >= 200 && response.status < 500;
  } catch {
    daemonReachable = false;
  }

  const streamer = createLiveTelemetryStreamer({
    observationsDir,
    ...(options.startupObservationsPath ? { startupObservationsPath: resolve(cwd, options.startupObservationsPath) } : {}),
  });
  const liveSnapshot = await streamer.syncOnce();

  const report: ApplicationStudioStatusReport = Object.freeze({
    apiVersion: 'archimancy.studioStatus/v1alpha1' as const,
    studioUrl,
    daemonReachable,
    workspace: Object.freeze({
      name: workspace.name,
      ...(hasManifest ? { manifestPath: explicitManifest } : {}),
      repoCount: workspace.repos.length,
      repoIds: Object.freeze(workspace.repos.map((repo) => repo.id)),
    }),
    telemetry: Object.freeze({
      observationsDir,
      runCount: runs.length,
      ...(liveSnapshot.latestWaterfall ? { latestWaterfall: liveSnapshot.latestWaterfall } : {}),
      ...(liveSnapshot.latestComparison ? { latestComparison: liveSnapshot.latestComparison } : {}),
      startupObservations,
    }),
  });

  if (options.json) {
    io.stdout(JSON.stringify(report, null, 2));
    return 0;
  }

  io.stdout(`Archimancy Studio URL: ${report.studioUrl} (${report.daemonReachable ? 'online' : 'offline'})`);
  io.stdout(`Workspace: ${report.workspace.name} (${report.workspace.repoIds.join(', ')})`);
  if (report.telemetry.latestWaterfall) {
    io.stdout(
      `Telemetry: ${report.telemetry.latestWaterfall.badgeLabel} (${report.telemetry.latestWaterfall.phases.length} phases, ${report.telemetry.runCount} run(s))`,
    );
    if (report.telemetry.latestComparison) {
      io.stdout(`Warm-edit diff: ${report.telemetry.latestComparison.summary}`);
    }
  } else {
    io.stdout(`Telemetry: no admission observations found in ${report.telemetry.observationsDir}`);
  }
  if (report.telemetry.startupObservations.length > 0) {
    io.stdout(`Startup observations: ${report.telemetry.startupObservations.length} record(s)`);
  }
  return 0;
}

export interface ApplicationStudioBranchOptions {
  readonly name: string;
  readonly from?: string;
  readonly database?: string;
  readonly ownerRole?: string;
  readonly sourceUrl?: string;
  readonly redactMode?: DatabaseBranchRedactionPolicy['mode'];
  readonly ttl?: string;
  readonly execute?: boolean;
  readonly json?: boolean;
  /** Injectable SQL runner for deterministic sandbox execution tests. */
  readonly runner?: SqlBranchQueryRunner;
}

export interface ApplicationStudioBranchResult {
  readonly apiVersion: 'archimancy.studioBranchResult/v1alpha1';
  readonly executed: boolean;
  readonly plan: DatabaseBranchPlan;
}

/** Builds a local PostgreSQL template COW branch plan using `@archimancy/runtimes` invariants. */
export function buildLocalStudioDatabaseBranchPlan(
  options: Pick<ApplicationStudioBranchOptions, 'name' | 'from' | 'database' | 'ownerRole' | 'redactMode' | 'ttl'>,
): DatabaseBranchPlan {
  const safeBranch = assertBranchName(options.name);
  const sourceEnv = (options.from ?? 'local').trim() || 'local';
  const databaseId = (options.database ?? 'application').trim() || 'application';
  const sourceDatabase = normalizeSqlIdentifier(databaseId, 'source database');
  const targetDatabase = normalizeSqlIdentifier(`${databaseId}_${safeBranch}`, 'target branch database');
  const ownerRole = normalizeSqlIdentifier(options.ownerRole ?? 'archimancy', 'owner role');
  const redactPolicy: DatabaseBranchRedactionPolicy = {
    mode: options.redactMode ?? 'none',
  };
  const redactionSql = buildRedactionSqlStatements(redactPolicy);
  const sqlStatements = Object.freeze([
    `CREATE DATABASE ${quoteSqlIdentifier(targetDatabase)} WITH TEMPLATE ${quoteSqlIdentifier(sourceDatabase)} OWNER ${quoteSqlIdentifier(ownerRole)};`,
    ...redactionSql,
  ]);

  return Object.freeze({
    apiVersion: 'archimancy.databaseBranch/v1alpha1' as const,
    name: safeBranch,
    sourceEnvironment: sourceEnv,
    databaseId,
    backend: 'postgres-template' as const,
    strategy: 'postgres-create-database-template' as const,
    createdBranchDatabaseName: targetDatabase,
    redactPolicy,
    ...(options.ttl ? { ttl: options.ttl } : {}),
    localTemplate: Object.freeze({
      sourceDatabase,
      targetDatabase,
      ownerRole,
      sqlStatements,
    }),
  });
}

/** Runs `archimancy studio branch` — plans or executes a local PostgreSQL template COW branch. */
export async function runApplicationStudioBranch(
  options: ApplicationStudioBranchOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const plan = buildLocalStudioDatabaseBranchPlan(options);
  let executed = false;

  if (options.execute) {
    if (options.runner) {
      await executeLocalDatabaseBranchPlan(plan, options.runner);
      executed = true;
    } else {
      const sourceUrl = options.sourceUrl;
      if (!sourceUrl) {
        io.stderr('STUDIO_BRANCH_SOURCE_URL_REQUIRED: Pass --source-url <postgres://127.0.0.1:...> or set ARCHIMANCY_STUDIO_SOURCE_URL when using --execute.');
        return 1;
      }
      const parsed = validateLoopbackUrl(sourceUrl, 'sourceUrl');
      if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
        io.stderr(`STUDIO_BRANCH_SOURCE_URL_INVALID: Expected postgres:// or postgresql:// URL, received ${parsed.protocol}`);
        return 1;
      }
      const sql = postgres(sourceUrl, { max: 1, idle_timeout: 5, connect_timeout: 5 });
      try {
        await executeLocalDatabaseBranchPlan(plan, {
          query: (statement) => sql.unsafe(statement),
        });
        executed = true;
      } finally {
        await sql.end({ timeout: 5 });
      }
    }
  }

  const result: ApplicationStudioBranchResult = Object.freeze({
    apiVersion: 'archimancy.studioBranchResult/v1alpha1' as const,
    executed,
    plan,
  });

  if (options.json) {
    io.stdout(JSON.stringify(result, null, 2));
    return 0;
  }

  io.stdout(
    `Database branch "${plan.name}" (${plan.backend}) -> ${plan.createdBranchDatabaseName} [${executed ? 'EXECUTED' : 'DRY-RUN'}]`,
  );
  for (const statement of plan.localTemplate?.sqlStatements ?? []) {
    io.stdout(`  SQL: ${statement}`);
  }
  return 0;
}
