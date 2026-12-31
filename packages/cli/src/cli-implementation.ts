#!/usr/bin/env node
// typecast-file-boundary: CLI arguments, generated manifests, and deployment observations are validated before command-specific typed dispatch.
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import { LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT, parseLocalRuntimeMaxParallelism, resolveLocalRuntimeListenerHostPolicy } from '@archimancy/compiler';
import { resolveApplicationBuildPackage, resolveApplicationProjectRoot } from './application-build-package.js';
import type { ApplicationDeployStateOptions } from './application-deployment-command-contract.js';
import type {
  ApplicationDeleteCommandOptions,
  ApplicationDeployCommandOptions,
  ApplicationDeploymentCommandIo,
  ApplicationStatusCommandOptions,
} from './application-deployment-command.js';
import { readExplicitApplicationInstallationSpec } from './application-deployment-instance-files.js';
import { loadApplicationEnvironmentFile } from './application-environment-file.mjs';
import {
  type ApplicationProjectConfiguration,
  hasApplicationSatellites,
  readApplicationProjectConfiguration,
  resolveApplicationContext,
  resolveApplicationEntrypoint,
} from './application-project-config.js';
import {
  type ApplicationSizeCommandOptions,
  runApplicationSizeCommand,
} from './application-size-command.js';
import {
  applyApplicationStartUpdate,
  checkApplicationStartUpdate,
} from './application-start-update-command.js';

interface CliIo extends ApplicationDeploymentCommandIo {}

interface BuildCommandOptions {
  readonly outDir?: string;
  readonly outputRetention?: 'ephemeral' | 'retained';
  readonly retainedOutputBudgetBytes?: number;
  readonly operatorName?: string;
  readonly typekro?: boolean;
  readonly compositionName?: string;
  readonly connectionBindings?: string;
  readonly production?: boolean;
  /** Internal local-supervisor compile mode; not exposed by the build CLI. */
  readonly localDevelopment?: boolean;
  /** Internal: `archimancy dev --verbose` keeps TypeKro's own log level for its build. */
  readonly verbose?: boolean;
  /** Internal compiler target used to emit target-specific runtime artifacts. */
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  /** Assembly profile used to specialize physical runtime artifacts. */
  readonly profile?: string;
  /** Concrete authored installation manifest used for instance-aware profile compilation. */
  readonly instance?: string;
  /** Internal authored installation path used for instance-aware compilation. */
  readonly installationSpecPath?: string;
}

interface ApplicationDeployCliOptions
  extends Omit<ApplicationDeployCommandOptions, 'context'> {
  readonly context?: string;
  readonly platformOutputs?: string;
  readonly peerProducts?: readonly string[];
  readonly recordPlanFixture?: string;
  readonly target?: 'kubernetes' | 'aws';
  readonly environment?: string;
  readonly region?: string;
  readonly accountId?: string;
  readonly availabilityZone?: readonly string[];
  readonly hostedZone?: readonly string[];
  readonly imageUri?: string;
  readonly endpoint?: string;
  readonly awsProfile?: string;
  readonly stateBucket?: string;
  readonly statePrefix?: string;
  readonly breakLock?: string;
}

interface ApplicationPlanCliOptions extends ApplicationDeployCliOptions {
  readonly admitOnly?: boolean;
  readonly target?: 'kubernetes' | 'aws';
  readonly environment?: string;
  readonly region?: string;
  readonly accountId?: string;
  readonly availabilityZone?: readonly string[];
  readonly format?: 'text' | 'json' | 'graph';
  readonly diff?: string;
}

interface ApplicationDeleteCliOptions
  extends Omit<ApplicationDeleteCommandOptions, 'context'> {
  readonly context?: string;
  /** Refused: the profile is the only selector. */
  readonly target?: string;
  readonly planOnly?: boolean;
  readonly skipFinalBackup?: boolean;
  readonly environment?: string;
  readonly endpoint?: string;
  readonly awsProfile?: string;
  readonly region?: string;
  readonly accountId?: string;
  readonly stateBucket?: string;
  readonly statePrefix?: string;
  readonly breakLock?: string;
  readonly imageUri?: string;
  readonly yes?: boolean;
  readonly namespace?: readonly string[];
}

interface ApplicationStatusCliOptions
  extends Omit<ApplicationStatusCommandOptions, 'context'> {
  readonly context?: string;
  /** Refused: the profile is the only selector. */
  readonly target?: string;
  readonly environment?: string;
  readonly endpoint?: string;
  readonly awsProfile?: string;
  readonly region?: string;
  readonly accountId?: string;
  readonly stateBucket?: string;
  readonly statePrefix?: string;
  readonly breakLock?: string;
  readonly imageUri?: string;
}

interface ExplainCommandOptions {
  readonly entrypoint?: string;
  readonly outDir?: string;
  readonly compositionName?: string;
  readonly connectionBindings?: string;
  readonly skipAppBuild?: boolean;
  readonly json?: boolean;
}

interface DoctorCommandOptions {
  readonly context?: string;
  readonly json?: boolean;
}

interface AuditCommandOptions {
  readonly outDir?: string;
  readonly requireRls?: boolean;
  readonly allowGlobalModel?: readonly string[];
  readonly allowPublicRead?: readonly string[];
  readonly strictPublicReads?: boolean;
  readonly json?: boolean;
}

interface StartUpdateCommandOptions {
  readonly check?: boolean;
  readonly apply?: boolean;
  readonly json?: boolean;
}

interface LocalDevelopmentCliOptions {
  readonly admitOnly?: boolean;
  readonly devTier?:'qualification'|'query-body';
  readonly excludeNativePort?: readonly number[];
  readonly maxParallelism?: number;
  readonly protectedCredentialSources?: string;
  readonly protectedCredentialFile?: string;
  readonly target?: 'local' | 'aws-local';
  readonly profile?: string;
  readonly outDir?: string;
  readonly compositionName?: string;
  readonly status?: boolean;
  readonly reset?: boolean;
  readonly discardFailedStart?: boolean;
  readonly confirmDiscardRetained?: boolean;
  readonly retainOnlyTransition?: string;
  readonly json?: boolean;
  readonly portalPort?: number;
  readonly portal?: boolean;
  readonly studio?: boolean;
  readonly agent?: boolean;
  readonly agentExecutable?: string;
  readonly allowDockerSocket?: boolean;
  readonly verbose?: boolean;
}

interface OperatorIdentityCommandOptions {
  readonly issuer: string;
  readonly subject: string;
  readonly identityId?: string;
  readonly kind?: 'human' | 'service' | 'external';
  readonly reason: string;
  readonly outDir?: string;
  readonly json?: boolean;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly application?: string;
}

interface OperatorBreakGlassCommandOptions extends OperatorIdentityCommandOptions {
  readonly incident: string;
  readonly expiresIn: string;
  readonly acknowledge: string;
}

interface OutboxRetryRefusedCommandOptions {
  readonly databaseUrl?: string;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly dryRun?: boolean;
  readonly apply?: boolean;
  readonly transientOnly?: boolean;
  readonly reasonContains?: string;
  readonly partitionKey?: string;
  readonly limit?: string;
  readonly json?: boolean;
}

interface OutboxDismissUnrecoverableCommandOptions {
  readonly databaseUrl?: string;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly dryRun?: boolean;
  readonly apply?: boolean;
  readonly reasonContains?: string;
  readonly partitionKey?: string;
  readonly reason?: string;
  readonly includeHeldOrphans?: boolean;
  readonly limit?: string;
  readonly json?: boolean;
}

interface ChildProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly stdio?: 'inherit' | 'ignore';
}

export async function runCli(args: readonly string[], io: CliIo = defaultIo()): Promise<number> {
  const admissionPreview = (args[0] === 'dev' || args[0] === 'plan') && args.includes('--admit-only');
  // Commander may repeat an invalid raw argument. The preview uses the same
  // bounded one-line result for syntax and option errors.
  const program = createProgram(admissionPreview ? { ...io, stderr() {} } : io);
  try {
    await program.parseAsync(args, { from: 'user' });
    return 0;
  } catch (cause) {
    if (cause instanceof CommanderError) {
      if (admissionPreview && cause.exitCode !== 0 && cause.code.startsWith('commander.')) return localAdmissionPreviewUsage(io);
      return cause.exitCode;
    }
    io.stderr(cause instanceof Error ? cause.message : String(cause));
    return 1;
  }
}

function localAdmissionPreviewUsage(io: CliIo): number {
  io.stdout(JSON.stringify({ ok: false, code: 'LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID', phase: 'usage', ms: 0 }));
  return 2;
}

async function runLocalAdmissionCli(entrypoint: string | undefined, options: LocalDevelopmentCliOptions | ApplicationPlanCliOptions,
  io: CliIo): Promise<void> {
  // static-import-exception: only an explicit preview opens a disposable Local controller.
  const { runLocalAdmissionPreview } = await import('./local-admission-command.js');
  const code = await runLocalAdmissionPreview(entrypoint, options, io);
  if (code !== 0) throw new CommanderError(code, 'archimancy.admissionPreview', 'Local admission check refused.');
}

function createProgram(io: CliIo): Command {
  const program = new Command();
  program
    .name('archimancy')
    .description('Build, run, plan and deploy Archimancy applications.')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (message) => io.stdout(trimTrailingNewline(message)),
      writeErr: (message) => io.stderr(trimTrailingNewline(message)),
    });

  const start = program
    .command('start')
    .description('Check for and apply updates to the Agentic Start this project was created from.');
  start
    .command('update')
    .description('Compare the code the Agentic Start generated in this project with the current Start.')
    .option('--check', 'report the available update without changing any file')
    .option('--apply', 'apply the update when it has no conflicts, leaving the code you own unchanged')
    .option('--json', 'print the machine-readable update report')
    .action(async (options: StartUpdateCommandOptions) => {
      if (options.check === options.apply) {
        throw new Error('Choose exactly one of --check or --apply.');
      }
      if (options.apply) {
        const result = await applyApplicationStartUpdate(io.cwd);
        if (options.json) {
          io.stdout(JSON.stringify(result, null, 2));
        } else {
          io.stdout(
            `Applied Agentic Start ${result.report.availableVersion}: ${result.applied.length} updated, ${result.removed.length} removed, ${result.preserved.length} application-owned paths preserved${
              result.commands.length > 0 ? `; ran ${result.commands.map(command => [command.executable, ...command.arguments].join(' ')).join(', ')}` : ''
            }.`,
          );
        }
        return;
      }
      const report = await checkApplicationStartUpdate(io.cwd);
      if (options.json) {
        io.stdout(JSON.stringify(report, null, 2));
      } else {
        io.stdout(
          report.updateAvailable
            ? `Agentic Start ${report.availableVersion} has template changes (${report.paths.filter(({ state }) => state !== 'unchanged').length} paths; ${report.conflicts ? 'conflicts require review' : 'no conflicts'}).`
            : `Agentic Start ${report.installedVersion} is current; application-owned modifications are preserved.`,
        );
        for (const change of report.moduleChanges) {
          const objects = [...change.tables, ...change.types];
          io.stdout(
            `module ${change.change.padEnd(18)} ${change.module}${objects.length > 0 ? ` (${objects.join(', ')})` : ''}${
              change.change === 'retained' || change.change === 'retirement-pending'
                ? ': tables kept until dataDispositions records an approved disposition'
                : change.change === 'retired'
                  ? `: ${change.disposition?.disposition} approved by ${change.disposition?.approvedBy}`
                  : ''
            }`,
          );
        }
        for (const path of report.paths.filter(({ state }) => state !== 'unchanged')) {
          io.stdout(
            `${path.state.padEnd(20)} ${path.path}${path.securityRelevant ? ' [security]' : ''}${path.compatibilityChanging ? ' [compatibility]' : ''}`,
          );
        }
      }
    });

  const operator = program
    .command('operator')
    .description('Grant or revoke the application operator role for one identity verified by your identity provider.');
  const identityOptions = (command: Command): Command => command
    .requiredOption('--issuer <issuer>', 'exact identity-provider issuer; email addresses are not accepted as identity')
    .requiredOption('--subject <subject>', 'exact provider-verified subject')
    .option('--identity-id <id>', 'provider-normalized identity id; deterministically derived when omitted')
    .option('--kind <kind>', 'identity kind: human, service, or external', 'human')
    .requiredOption('--reason <reason>', 'non-empty reason retained in the authority audit')
    .option('--out-dir <dir>', 'compiled deployment artifact directory', '.archimancy/deploy')
    .option('--context <context>', 'kubeconfig context for automatic database tunneling when DATABASE_URL is omitted')
    .option('--namespace <namespace>', 'Kubernetes namespace of the application and its database Secret when local artifacts are absent')
    .option('--cluster-namespace <namespace>', 'Kubernetes namespace containing the CloudNativePG cluster pods (defaults to --namespace)')
    .option('--database-secret <name>', 'Kubernetes Secret name holding the database URI (defaults to <cluster>-app)')
    .option('--secret-key <key>', 'key inside the database Secret holding the connection URI (defaults to uri)')
    .option('--application <name>', 'application name in archimancy_authority_records when local artifacts are absent or multiple applications share the database')
    .option('--json', 'print the machine-readable authority result');
  identityOptions(operator.command('bootstrap')
    .description('Grant the operator role to its first holder; does nothing once another identity has held the role.'))
    .action(async (options: OperatorIdentityCommandOptions) => {
      // static-import-exception: canonical authority and PostgreSQL load only for explicit operator administration.
      const { bootstrapApplicationOperator } = await import('./application-operator-authority-command.js');
      await bootstrapApplicationOperator(options, io);
    });
  identityOptions(operator.command('revoke')
    .description('Revoke every active grant that gives one identity the operator role.'))
    .action(async (options: OperatorIdentityCommandOptions) => {
      // static-import-exception: canonical authority and PostgreSQL load only for explicit operator administration.
      const { revokeApplicationOperator } = await import('./application-operator-authority-command.js');
      await revokeApplicationOperator(options, io);
    });
  identityOptions(operator.command('break-glass')
    .description('Grant the operator role for a limited time in an emergency; the grant is audited and expires.'))
    .requiredOption('--incident <id>', 'stable incident or recovery identifier')
    .requiredOption('--expires-in <duration>', 'bounded duration up to 24h, for example 30m or 4h')
    .requiredOption('--acknowledge <text>', 'explicit acknowledgement of exceptional production authority')
    .action(async (options: OperatorBreakGlassCommandOptions) => {
      // static-import-exception: canonical authority and PostgreSQL load only for explicit operator administration.
      const { breakGlassApplicationOperator } = await import('./application-operator-authority-command.js');
      await breakGlassApplicationOperator(options, io);
    });

  const outbox = program
    .command('outbox')
    .description('Inspect, requeue, or dismiss refused rows in archimancy_event_outbox.');
  outbox
    .command('retry-refused')
    .description('Inspect or boundedly requeue matching refused rows in archimancy_event_outbox.')
    .option('--database-url <url>', 'explicit PostgreSQL connection URL (mutually exclusive with --context)')
    .option('--context <context>', 'kubeconfig context for automatic CNPG primary database tunneling (mutually exclusive with DATABASE_URL)')
    .option('--namespace <namespace>', 'Kubernetes namespace of the application and its database Secret for --context tunneling')
    .option('--cluster-namespace <namespace>', 'Kubernetes namespace containing the CloudNativePG cluster pods (defaults to --namespace)')
    .option('--database-secret <name>', 'Kubernetes Secret name holding the database URI (defaults to <cluster>-app)')
    .option('--secret-key <key>', 'key inside the database Secret holding the connection URI (defaults to uri)')
    .option('--dry-run', 'inspect matching rows without modifying archimancy_event_outbox (default)')
    .option('--apply', 'clear refusal on matched rows and notify relays')
    .option('--transient-only', 'match refusals containing a known transient provider error key')
    .option('--reason-contains <substring>', 'match refusals whose message contains this literal substring (case-insensitive)')
    .option('--partition-key <key>', 'restrict matching and requeue to a single partition_key')
    .option('--limit <n>', 'maximum rows to requeue per run (1..10000)', '100')
    .option('--json', 'print the machine-readable retry result')
    .action(async (options: OutboxRetryRefusedCommandOptions) => {
      // static-import-exception: PostgreSQL and Kubernetes tunnel helpers load only for explicit outbox recovery.
      const { runOutboxRetryRefused } = await import('./application-outbox-command.js');
      await runOutboxRetryRefused(options, io);
    });
  outbox
    .command('dismiss-unrecoverable')
    .description('Inspect or boundedly dismiss provably unrecoverable refused pointer-only rows in archimancy_event_outbox.')
    .option('--database-url <url>', 'explicit PostgreSQL connection URL (mutually exclusive with --context)')
    .option('--context <context>', 'kubeconfig context for automatic CNPG primary database tunneling (mutually exclusive with DATABASE_URL)')
    .option('--namespace <namespace>', 'Kubernetes namespace of the application and its database Secret for --context tunneling')
    .option('--cluster-namespace <namespace>', 'Kubernetes namespace containing the CloudNativePG cluster pods (defaults to --namespace)')
    .option('--database-secret <name>', 'Kubernetes Secret name holding the database URI (defaults to <cluster>-app)')
    .option('--secret-key <key>', 'key inside the database Secret holding the connection URI (defaults to uri)')
    .option('--dry-run', 'inspect unrecoverable rows without modifying archimancy_event_outbox (default)')
    .option('--apply', 'settle matched unrecoverable rows while preserving their refusal metadata and notify relays')
    .option('--reason-contains <substring>', 'restrict dismissal to refusals whose message contains this literal substring (case-insensitive)')
    .option('--partition-key <key>', 'restrict matching and dismissal to a single partition_key')
    .option('--reason <text>', 'optional operator reason recorded on dismissed refusal metadata')
    .option('--include-held-orphans', 'also inspect or dismiss un-refused (held) pointer-only rows whose backing archimancy_public_stream_events row is missing')
    .option('--limit <n>', 'maximum rows to dismiss per run (1..10000)', '100')
    .option('--json', 'print the machine-readable dismissal result')
    .action(async (options: OutboxDismissUnrecoverableCommandOptions) => {
      // static-import-exception: PostgreSQL and Kubernetes tunnel helpers load only for explicit outbox recovery.
      const { runOutboxDismissUnrecoverable } = await import('./application-outbox-command.js');
      await runOutboxDismissUnrecoverable(options, io);
    });

  program
    .command('doctor')
    .description('Check project, environment-name, and Kubernetes deployment prerequisites without applying effects.')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--out-dir <dir>', 'compiled deployment artifact directory', '.archimancy/deploy')
    .option('--json', 'print the machine-readable doctor report')
    .action(async (options: DoctorCommandOptions) => {
      // static-import-exception: keep Kubernetes diagnostics out of CLI startup until doctor is selected.
      const { runApplicationDoctor } = await import('./application-doctor-command.js');
      const code = await runApplicationDoctor(options, io);
      if (code !== 0) {
        throw new CommanderError(code, 'archimancy.doctor.failed', 'Doctor found blocking prerequisites.');
      }
    });

  program
    .command('audit')
    .description('Audit compiled application authority, public-gateway read access, and PostgreSQL RLS principalScope enforcement.')
    .option('--out-dir <dir>', 'compiled deployment artifact directory', '.archimancy/deploy')
    .option('--require-rls', 'require postgres-rls enforcement on every non-exempt PostgreSQL model')
    .option('--allow-global-model <name>', 'allow a global PostgreSQL model without RLS (repeatable)', collectOption, [])
    .option('--allow-public-read <id>', 'allow a public/anonymous query or route read (repeatable)', collectOption, [])
    .option('--strict-public-reads', 'fail on any public/anonymous read not listed in --allow-public-read')
    .option('--json', 'print the machine-readable audit report')
    .action(async (options: AuditCommandOptions) => {
      // static-import-exception: keep graph audit loading out of CLI startup until audit is selected.
      const { runApplicationAudit } = await import('./application-audit-command.js');
      const code = await runApplicationAudit({
        ...(options.outDir !== undefined ? { outDir: options.outDir } : {}),
        ...(options.requireRls !== undefined ? { requireRls: options.requireRls } : {}),
        ...(options.allowGlobalModel ? { allowGlobalModels: options.allowGlobalModel } : {}),
        ...(options.allowPublicRead ? { allowPublicReads: options.allowPublicRead } : {}),
        ...(options.strictPublicReads !== undefined ? { strictPublicReads: options.strictPublicReads } : {}),
        ...(options.json !== undefined ? { json: options.json } : {}),
      }, io);
      if (code !== 0) {
        throw new CommanderError(code, 'archimancy.audit.failed', 'Audit found blocking authority or RLS violations.');
      }
    });

  const studioCommand = program
    .command('studio')
    .description('Inspect local Archimancy Studio status, warm-edit telemetry, and copy-on-write local Postgres branches.');

  studioCommand
    .command('status')
    .description('Show local Archimancy Studio URL, workspace repos, and latest warm-edit & startup telemetry.')
    .option('--portal-port <port>', 'loopback Builder/Studio daemon port', parseIntegerOption, 4388)
    .option('--workspace <path>', 'path to studio.workspace.json manifest')
    .option('--observations-dir <dir>', 'admission-observations directory to inspect')
    .option('--startup-observations <path>', 'process startup observations JSON/JSONL file or directory')
    .option('--json', 'print machine-readable Studio status')
    .action(async (options: {
      readonly portalPort?: number;
      readonly workspace?: string;
      readonly observationsDir?: string;
      readonly startupObservations?: string;
      readonly json?: boolean;
    }) => {
      // static-import-exception: keep Studio/telemetry loading out of CLI startup until studio is selected.
      const { runApplicationStudioStatus } = await import('./application-studio-command.js');
      const code = await runApplicationStudioStatus({
        ...(options.portalPort !== undefined ? { portalPort: options.portalPort } : {}),
        ...(options.workspace !== undefined ? { workspace: options.workspace } : {}),
        ...(options.observationsDir !== undefined ? { observationsDir: options.observationsDir } : {}),
        ...(options.startupObservations !== undefined ? { startupObservationsPath: options.startupObservations } : {}),
        ...(options.json !== undefined ? { json: options.json } : {}),
      }, io);
      if (code !== 0) {
        throw new CommanderError(code, 'archimancy.studio.status.failed', 'Studio status check failed.');
      }
    });

  studioCommand
    .command('branch')
    .description('Plan or execute a local copy-on-write PostgreSQL template branch for isolated Studio runs.')
    .requiredOption('--name <branch>', 'branch name (lowercase alphanumeric, underscores, hyphens)')
    .option('--from <env>', 'source environment label', 'local')
    .option('--database <id>', 'logical database identifier to branch', 'application')
    .option('--owner-role <role>', 'PostgreSQL owner role for the branched database', 'archimancy')
    .addOption(new Option('--source-url <url>', 'loopback PostgreSQL connection URL of the source database; required with --execute').env('ARCHIMANCY_STUDIO_SOURCE_URL'))
    .option('--redact-mode <mode>', 'optional PII redaction mode: none, mask-pii, or synthetic', 'none')
    .option('--ttl <duration>', 'advisory branch retention window (for example 24h)')
    .option('--execute', 'execute the CREATE DATABASE ... WITH TEMPLATE plan against the loopback Postgres instance')
    .option('--json', 'print machine-readable branch plan and execution result')
    .action(async (options: {
      readonly name: string;
      readonly from?: string;
      readonly database?: string;
      readonly ownerRole?: string;
      readonly sourceUrl?: string;
      readonly redactMode?: 'none' | 'mask-pii' | 'synthetic';
      readonly ttl?: string;
      readonly execute?: boolean;
      readonly json?: boolean;
    }) => {
      // static-import-exception: keep Studio/Postgres branching out of CLI startup until studio branch is selected.
      const { runApplicationStudioBranch } = await import('./application-studio-command.js');
      const code = await runApplicationStudioBranch({
        name: options.name,
        ...(options.from !== undefined ? { from: options.from } : {}),
        ...(options.database !== undefined ? { database: options.database } : {}),
        ...(options.ownerRole !== undefined ? { ownerRole: options.ownerRole } : {}),
        ...(options.sourceUrl !== undefined ? { sourceUrl: options.sourceUrl } : {}),
        ...(options.redactMode !== undefined ? { redactMode: options.redactMode } : {}),
        ...(options.ttl !== undefined ? { ttl: options.ttl } : {}),
        ...(options.execute !== undefined ? { execute: options.execute } : {}),
        ...(options.json !== undefined ? { json: options.json } : {}),
      }, io);
      if (code !== 0) {
        throw new CommanderError(code, 'archimancy.studio.branch.failed', 'Studio database branch failed.');
      }
    });

  program
    .command('dev')
    .option('--admit-only', 'compile a fresh Local application and print one JSON result without starting it')
    .option('--dev-tier <tier>', 'Local iteration tier: qualification (default) or experimental query-body')
    .option('--exclude-native-port <port>', 'a port the Local API host must not listen on (repeatable, at most 256); the port is not reserved', collectExcludedNativePort)
    .addOption(new Option('--max-parallelism <cores>', 'host core budget for parallel Local compile work; defaults to the available cores minus two')
      .env(LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT).argParser(parseLocalRuntimeMaxParallelism))
    .option('--protected-credential-sources <path>', 'Local-only private manifest of exact Secret references and protected file paths; never credential values')
    .option('--protected-credential-file <path>', 'Local-only owner-only (0600, in a 0700 directory) NAME=value file; supplies provider credentials declared with secret.env(NAME)')
    .description('Run the application on your machine with the Local runtime; its databases and other data are kept between runs.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .option('--target <target>', 'portable development target: local or aws-local', 'local')
    .option('--profile <profile>', 'application provider profile; defaults to the configured instance profile')
    .option('--out-dir <dir>', 'local compiler artifact directory', '.archimancy/local-build')
    .option('--retained-output-budget-bytes <bytes>', 'request a retained compiler output budget within the Local host limit', parseIntegerOption)
    .option('--composition-name <name>', 'application composition export name')
    .option('--status', 'read local supervisor state without starting the application')
    .option('--reset', 'remove stopped local processes, containers, credentials, and retained volumes')
    .option('--discard-failed-start', 'remove the containers, volumes and state of a Local start that never reached Ready, by its own claim labels')
    .option('--confirm-discard-retained', 'with --discard-failed-start, also remove data from a run that reached Ready or that no recorded start claims')
    // Legacy: kept only so dev refuses it with LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED.
    .addOption(new Option('--retain-only-transition <path>').hideHelp())
    .option('--json', 'print machine-readable status')
    .option('--portal-port <port>', 'independent Builder portal loopback port', parseIntegerOption, 4388)
    .option('--no-portal', 'disable the independent Builder portal for this invocation')
    .option('--studio', 'mount Archimancy Studio under /__studio and print its loopback URL and session token')
    .option('--no-studio', 'disable the Archimancy Studio mount on the Builder daemon')
    .option('--agent', 'enable the reviewed local OpenCode Builder preview')
    .option('--agent-executable <path>', 'OpenCode executable used by the local Builder', 'opencode')
    .option('--allow-docker-socket', 'grant aws-local MiniStack access to the host Docker socket for real database/compute data planes')
    .option('--verbose', 'print every resource transition, build artifact path and framework runtime log')
    .action(async (entrypoint: string | undefined, options: LocalDevelopmentCliOptions) => {
      if (options.admitOnly) {
        if (options.target !== 'local' || options.status || options.reset || options.discardFailedStart
          || options.confirmDiscardRetained || options.retainOnlyTransition || options.devTier || options.agent
          || options.allowDockerSocket || options.protectedCredentialFile || options.protectedCredentialSources
          || options.outDir !== '.archimancy/local-build' || options.portalPort !== 4388 || options.agentExecutable !== 'opencode') {
          throw new CommanderError(localAdmissionPreviewUsage(io), 'archimancy.admissionPreview', 'Invalid Local admission options.');
        }
        return runLocalAdmissionCli(entrypoint, options, io);
      }
      if (options.target !== undefined && options.target !== 'local' && options.target !== 'aws-local') {
        throw new Error(`archimancy dev --target must be "local" or "aws-local", received ${JSON.stringify(options.target)}.`);
      }
      await loadApplicationEnvironmentFile(io.cwd);
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      const resolvedEntrypoint = await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd);
      // static-import-exception: local supervision and Docker/process adapters load only for the selected dev command.
      const { runLocalDevelopmentCommand } = await import('./local-development-command.js');
      const code = await runLocalDevelopmentCommand(resolvedEntrypoint, options, io, { runBuild });
      if (code !== 0) throw new CommanderError(code, 'archimancy.com.failed', 'Local development failed.');
    });

  program
    .command('build')
    .description('Compile an operator or application entrypoint into Archimancy artifacts.')
    .argument('<entrypoint>', 'operator or application entrypoint module')
    .option('--out-dir <dir>', 'output directory')
    .option('--output-retention <mode>', 'retain deployable output or clean this run (qualification paths default to ephemeral)')
    .option('--retained-output-budget-bytes <bytes>', 'fail when measured retained bytes exceed this budget', parseIntegerOption)
    .option('--operator-name <name>', 'operator export name when the entrypoint exports more than one operator')
    .option('--typekro', 'compile an exported Archimancy TypeKro composition')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--connection-bindings <path>', 'JSON connection bindings')
    .option('--production', 'enforce production operation classification and release contracts')
    .option('--profile <profile>', 'specialize physical artifacts for one assembly profile')
    .option('--instance <path>', 'authored Application instance YAML for concrete profile configuration')
    .action(async (entrypoint: string, options: BuildCommandOptions) => {
      const code = await runBuild(entrypoint, {
        ...options,
        ...(options.instance
          ? { installationSpecPath: resolve(io.cwd, options.instance) }
          : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.build.failed', 'Build failed.');
    });

  program
    .command('plan')
    .description('Compile the application and show the deployment plan for a profile, without changing anything.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .option('--admit-only', 'preview the selected Local profile and its compile cache decisions as JSON')
    .option('--profile <profile>', 'profile to plan, as the program declares it (required)')
    .addOption(new Option('--target <target>').hideHelp())
    .option('--environment <environment>', 'environment name, such as staging or production; part of the deployment\'s identity, so keep it stable')
    .option('--region <region>', 'AWS region; defaults to AWS_REGION')
    .option('--account-id <accountId>', '12-digit AWS account id; defaults to ARCHIMANCY_AWS_ACCOUNT_ID')
    .option('--availability-zone <zone>', 'explicit AWS availability zone (repeat at least twice)', collectOption, [])
    .option('--hosted-zone <suffix=zoneId>', 'Route53 hosted-zone binding for managed exposure (repeatable)', collectOption, [])
    .option('--format <format>', 'plan rendering: text, json, or graph', 'text')
    .option('--diff <path>', 'compare with the application plan file an earlier plan wrote')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--strategy <strategy>', 'root TypeKro deployment strategy: kro or direct', 'kro')
    .option('--out-dir <dir>', 'output directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--connection-bindings <path>', 'JSON operator-to-alias connection bindings')
    .option('--instance <path>', 'explicit Application instance YAML')
    .option('--skip-app-build', 'skip the application package build')
    .option('--state-bucket <bucket>', 'keep Alchemy state in this S3 bucket so more than one host can apply; defaults to package.json archimancy.stateBucket')
    .option('--state-prefix <prefix>', 'key prefix of this application and environment in the state bucket; defaults to package.json archimancy.statePrefix')
    .option('--break-lock <owner>', 'take the S3 writer lock from the named holder (reported stale or live) instead of refusing')
    .option('--migrate-from <release>', 'upgrade a deployment made by an earlier release, named here; the only accepted release is 0.7.1')
    .option(
      '--acknowledge <token>',
      'accept one destructive provider change, by the token the plan prints (repeatable)',
      collectOption,
      [],
    )
    .action(async (entrypoint: string | undefined, options: ApplicationPlanCliOptions) => {
      if (options.admitOnly) {
        if (options.target || options.environment || options.region || options.accountId || options.availabilityZone?.length
          || options.hostedZone?.length || options.context || options.strategy !== 'kro' || options.outDir || options.diff
          || options.format === 'graph' || options.connectionBindings || options.instance || options.skipAppBuild
          || options.migrateFrom || options.acknowledge?.length) {
          throw new CommanderError(localAdmissionPreviewUsage(io), 'archimancy.admissionPreview', 'Invalid Local admission options.');
        }
        return runLocalAdmissionCli(entrypoint, options, io);
      }
      assertDeploymentStrategy(options.strategy);
      assertMigrationSourceRelease(options.migrateFrom);
      if (options.target !== undefined) {
        throw new Error('LEGACY_TARGET_SELECTOR_FORBIDDEN: archimancy plan selects implementations exclusively through --profile.');
      }
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      const resolvedEntrypoint = await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd);
      const profile = requiredAssemblyProfile(options.profile, 'plan');
      await loadApplicationEnvironmentFile(io.cwd);
      const deploymentFamily = await resolveProfileDeploymentFamily(
        resolvedEntrypoint,
        profile,
        {
          ...options,
          ...(options.instance ?? configuration.instance
            ? { instance: options.instance ?? configuration.instance }
            : {}),
        },
        options.compositionName ?? configuration.compositionName ?? 'app',
        io,
      );
      if (deploymentFamily === 'aws') {
        const environment = options.environment?.trim();
        // @environment user AWS_REGION: AWS region for `plan` and `deploy` of an AWS profile when `--region` is not
        //   passed.
        const region = options.region?.trim() || process.env.AWS_REGION?.trim();
        // @environment user ARCHIMANCY_AWS_ACCOUNT_ID: AWS account for `plan` and `deploy` of an AWS profile when
        //   `--account-id` is not passed.
        const accountId = options.accountId?.trim() || process.env.ARCHIMANCY_AWS_ACCOUNT_ID?.trim();
        if (!environment) throw new Error('archimancy plan --target aws requires --environment.');
        if (!region) throw new Error('archimancy plan --target aws requires --region or AWS_REGION.');
        if (!accountId) throw new Error('archimancy plan --target aws requires --account-id or ARCHIMANCY_AWS_ACCOUNT_ID.');
        if (options.format !== 'text' && options.format !== 'json' && options.format !== 'graph') throw new Error(`Unknown AWS plan format ${JSON.stringify(options.format)}.`);
        // @environment user ARCHIMANCY_AWS_HOSTED_ZONES: Route 53 hosted zones for `plan` and `deploy`, as a JSON
        //   object mapping DNS suffixes to zone ids. `--hosted-zone` takes precedence.
        const hostedZones = resolveAwsHostedZones(options.hostedZone, process.env.ARCHIMANCY_AWS_HOSTED_ZONES);
        // static-import-exception: target-selected AWS planning must not load Kubernetes deployment machinery.
        const { runApplicationTargetPlan } = await import('./application-target-plan-command.js');
        const code = await runApplicationTargetPlan(resolvedEntrypoint, {
          target: 'aws', environment, region, accountId,
          profile,
          ...(options.availabilityZone?.length ? { availabilityZones: options.availabilityZone } : {}),
          ...(Object.keys(hostedZones).length > 0 ? { hostedZones } : {}),
          outDir: options.outDir ?? '.archimancy/plans',
          compositionName: options.compositionName ?? configuration.compositionName ?? 'app',
          ...(options.connectionBindings ? { connectionBindings: options.connectionBindings } : {}),
          ...(options.instance ?? configuration.instance
            ? { instance: options.instance ?? configuration.instance }
            : {}),
          ...(options.skipAppBuild ? { skipAppBuild: true } : {}),
          ...(options.skipImageBuild ? { skipImageBuild: true } : {}),
          format: options.format,
          ...(options.diff ? { diff: options.diff } : {}),
        }, io, { runChild, runBuild });
        if (code !== 0) throw new CommanderError(code, 'archimancy.plan.failed', 'Plan failed.');
        if (options.format === 'text') await printSatellitePlan(entrypoint ?? configuration.entrypoint, io);
        return;
      }
      if (options.format !== 'text' && options.format !== 'json' && options.format !== 'graph') throw new Error(`Unknown Kubernetes plan format ${JSON.stringify(options.format)}.`);
      const resolved = await resolveDeployCommand(entrypoint, { ...options, planOnly: true }, io);
      const code = await runDeploy(resolved.entrypoint, {
        ...resolved.options,
        profile,
        planOnly: true,
        planFormat: options.format,
        ...(options.diff ? { planDiff: options.diff } : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.plan.failed', 'Plan failed.');
      if (options.format === 'text') await printSatellitePlan(entrypoint ?? configuration.entrypoint, io);
    });

  program
    .command('deploy')
    .description('Build the application, plan it for a profile and apply the plan to that profile\'s infrastructure.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .option('--profile <profile>', 'profile to deploy, as the program declares it (required)')
    .addOption(new Option('--target <target>').hideHelp())
    .option('--environment <environment>', 'environment name, such as staging or production; part of the deployment\'s identity, so keep it stable')
    .option('--region <region>', 'AWS region; defaults to AWS_REGION')
    .option('--account-id <accountId>', '12-digit AWS account id; defaults to ARCHIMANCY_AWS_ACCOUNT_ID')
    .option('--availability-zone <zone>', 'explicit AWS availability zone (repeat at least twice)', collectOption, [])
    .option('--hosted-zone <suffix=zoneId>', 'Route53 hosted-zone binding for managed exposure (repeatable)', collectOption, [])
    .option('--image-uri <uri>', 'immutable ApplicationHost image repository@sha256:... for AWS')
    .option('--endpoint <url>', 'explicit AWS-compatible endpoint; intended for qualified aws-local use')
    .option('--aws-profile <profile>', 'AWS credential profile')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--strategy <strategy>', 'root TypeKro deployment strategy: kro or direct', 'kro')
    .option('--out-dir <dir>', 'output directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--connection-bindings <path>', 'JSON operator-to-alias connection bindings')
    .option('--instance <path>', 'explicit Application instance YAML')
    .option('--skip-app-build', 'skip the application package build')
    .option('--skip-image-build', 'fail instead of building a container image')
    .option('--force-rebuild', 'rebuild and push container images even when content-addressed tags already exist')
    .option('--plan-only', 'show the plan and change nothing')
    .option('--platform-outputs <path>', 'a shared platform\'s published outputs document for a product profile')
    .option('--peer-products <paths...>', 'product definition modules that declare the other side of shared machine clients')
    .option('--record-plan-fixture <dir>', 'with --plan-only for a product: also write the plan inputs a framework plan check replays')
    .option(
      '--development',
      'run the graph-owned ApplicationHost from an allowlisted local source mount',
    )
    .option(
      '--allow-breaking-changes',
      'allow one reviewed TypeKro root-schema migration for this deployment only',
    )
    .option('--state-bucket <bucket>', 'keep Alchemy state in this S3 bucket so more than one host can apply; defaults to package.json archimancy.stateBucket')
    .option('--state-prefix <prefix>', 'key prefix of this application and environment in the state bucket; defaults to package.json archimancy.statePrefix')
    .option('--break-lock <owner>', 'take the S3 writer lock from the named holder (reported stale or live) instead of refusing')
    .option('--migrate-from <release>', 'upgrade a deployment made by an earlier release, named here; the only accepted release is 0.7.1')
    .option(
      '--acknowledge <token>',
      'accept one destructive provider change, by the token the plan prints (repeatable)',
      collectOption,
      [],
    )
    // Internal: the prebuilt application module the CLI passes to itself when it hands deploy to Node.
    .addOption(new Option('--runtime-entrypoint <path>').hideHelp())
    .addOption(new Option('--plan-format <format>').hideHelp())
    .addOption(new Option('--plan-diff <path>').hideHelp())
    .action(async (entrypoint: string | undefined, options: ApplicationDeployCliOptions) => {
      assertDeploymentStrategy(options.strategy);
      assertMigrationSourceRelease(options.migrateFrom);
      if (options.target !== undefined) {
        throw new Error('LEGACY_TARGET_SELECTOR_FORBIDDEN: archimancy deploy selects implementations exclusively through --profile.');
      }
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      // A platform application: its definition module maps each profile to a platform spec.
      if (entrypoint === undefined && configuration.platform) {
        const profile = requiredAssemblyProfile(options.profile, 'deploy');
        // static-import-exception: the platform path loads only the deployment compiler.
        const { runApplicationAwsPlatformDeploy } = await import('./application-aws-platform-command.js');
        const code = await runApplicationAwsPlatformDeploy({ module: resolve(io.cwd, configuration.platform), profile, planOnly: options.planOnly === true }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.deploy.failed', 'Platform deploy did not run.');
        return;
      }
      // A product deployed onto a shared platform: its definition module maps the profile to a product spec.
      if (configuration.product && await definesApplicationEksProductProfile(resolve(io.cwd, configuration.product), options.profile)) {
        const profile = requiredAssemblyProfile(options.profile, 'deploy');
        const productEntrypoint = entrypoint ?? configuration.entrypoint;
        const compositionName = options.compositionName ?? configuration.compositionName;
        const deployState = resolveDeployState(
          {
            ...(options.stateBucket !== undefined ? { stateBucket: options.stateBucket } : {}),
            ...(options.statePrefix !== undefined ? { statePrefix: options.statePrefix } : {}),
            ...(options.awsProfile !== undefined ? { awsProfile: options.awsProfile } : {}),
            ...(options.region !== undefined ? { region: options.region } : {}),
            ...(options.accountId !== undefined ? { accountId: options.accountId } : {}),
            // Break-lock for a platform product deploy may apply to the platform-derived S3 state even without --state-bucket.
            ...(options.breakLock !== undefined && !options.awsProfile ? { breakLock: options.breakLock } : {}),
          },
          configuration,
        );
        const scope = options.awsProfile && options.context ? { awsProfile: options.awsProfile, context: options.context } : undefined;
        const productOutDir = resolve(io.cwd, options.outDir ?? join('.archimancy', 'product', profile));
        if (!options.planOnly && options.skipImageBuild) throw new Error('PRODUCT_IMAGE_PUBLICATION_REQUIRED: product deploy requires immutable images.');
        // static-import-exception: the product path loads only the deployment compiler until it compiles the application.
        const { runApplicationEksProductDeploy, writeApplicationEksProductWebBuildTarget } = await import('./application-eks-product-command.js');
        const code = await runApplicationEksProductDeploy({
          module: resolve(io.cwd, configuration.product),
          profile,
          planOnly: options.planOnly === true,
          ...(options.skipAppBuild ? { skipAppBuild: true } : {}),
          ...(options.platformOutputs ? { platformOutputs: resolve(io.cwd, options.platformOutputs) } : {}),
          ...(options.peerProducts ? { peerProducts: options.peerProducts.map(path => resolve(io.cwd, path)) } : {}),
          ...(productEntrypoint ? { entrypoint: resolve(io.cwd, productEntrypoint) } : {}),
          ...(options.instance ? { instance: resolve(io.cwd, options.instance) } : {}),
          ...(options.recordPlanFixture ? { recordPlanFixture: resolve(io.cwd, options.recordPlanFixture) } : {}),
          ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}),
          ...(options.breakLock ? { breakLock: options.breakLock } : {}),
          ...(deployState ? { state: deployState } : {}),
          outDir: productOutDir,
        }, io, {
          compile: ({ entrypoint: application, profile: selected, outDir, bindings, buildTarget, installationSpecPath }) => withProductBindings(bindings, async () => {
            if (!options.planOnly && !options.skipAppBuild) {
              const built = await runChild({ command: 'bun', args: ['run', 'build'], cwd: io.cwd });
              if (built !== 0) throw new Error('PRODUCT_APPLICATION_BUILD_FAILED: the application build failed.');
              if (buildTarget) {
                const projectRoot = await resolveApplicationProjectRoot(application);
                await writeApplicationEksProductWebBuildTarget([projectRoot, io.cwd], buildTarget);
              }
            }
            const compiled = await runBuildForDiagnostic(application, {
              profile: selected, outDir, typekro: true, production: true, executionTarget: 'kubernetes', outputRetention: 'retained',
              ...(compositionName ? { compositionName } : {}),
              ...(installationSpecPath ? { installationSpecPath } : {}),
            }, io);
            if (compiled.exitCode !== 0) {
              const cause = compiled.diagnostic ? ` with ${compiled.diagnostic.code}: ${compiled.diagnostic.message}` : '';
              throw new Error(`PRODUCT_APPLICATION_COMPILE_FAILED: the application's ${selected} compile failed${cause}`, compiled.diagnostic ? { cause: compiled.diagnostic } : undefined);
            }
          }),
          ...(scope ? { apply: ({ entrypoint: application, profile: selected, bindings, planOnly, state: resolvedState, ...artifacts }) => withProductBindings(bindings, async () => {
            const { runApplicationDeploy } = await loadApplicationDeploymentCommands();
            const effectiveState = resolvedState ?? deployState;
            return runApplicationDeploy(application, {
              profile: selected, context: scope.context, strategy: 'direct', outDir: join(productOutDir, 'application'),
              ...(planOnly ? { planOnly: true } : {}),
              ...(options.forceRebuild ? { forceRebuild: true } : {}),
              ...(effectiveState ? { state: effectiveState } : {}),
              ...(compositionName ? { compositionName } : {}),
            }, io, {
              runChild, runBuild, eksProduct: { ...artifacts, awsProfile: scope.awsProfile },
            });
          }) } : {}),
        });
        if (code !== 0) throw new CommanderError(code, 'archimancy.deploy.failed', 'Product deploy did not run.');
        return;
      }
      const resolvedEntrypoint = await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd);
      const profile = requiredAssemblyProfile(options.profile, 'deploy');
      await loadApplicationEnvironmentFile(io.cwd);
      const deploymentFamily = await resolveProfileDeploymentFamily(
        resolvedEntrypoint,
        profile,
        {
          ...options,
          ...(options.instance ?? configuration.instance
            ? { instance: options.instance ?? configuration.instance }
            : {}),
        },
        options.compositionName ?? configuration.compositionName ?? 'app',
        io,
      );
      if (deploymentFamily === 'aws') {
        const aws = resolveAwsDeploymentOptions(options);
        const hostedZones = resolveAwsHostedZones(options.hostedZone, process.env.ARCHIMANCY_AWS_HOSTED_ZONES);
        // static-import-exception: selected AWS deployment must not initialize Kubernetes machinery.
        const { runApplicationAwsDeploy } = await import('./application-aws-command.js');
        const code = await runApplicationAwsDeploy(resolvedEntrypoint, {
          target: 'aws', ...aws,
          profile,
          ...(options.availabilityZone?.length ? { availabilityZones: options.availabilityZone } : {}),
          ...(Object.keys(hostedZones).length > 0 ? { hostedZones } : {}),
          outDir: options.outDir ?? '.archimancy/plans',
          compositionName: options.compositionName ?? configuration.compositionName ?? 'app',
          ...(options.connectionBindings ? { connectionBindings: options.connectionBindings } : {}),
          ...(options.instance ?? configuration.instance
            ? { instance: options.instance ?? configuration.instance }
            : {}),
          ...(options.skipAppBuild ? { skipAppBuild: true } : {}),
          ...(options.forceRebuild ? { forceRebuild: true } : {}),
          ...(options.imageUri ? { imageUri: options.imageUri } : {}),
          ...(options.endpoint ? { endpoint: options.endpoint } : {}),
          ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}),
          ...(options.planOnly ? { planOnly: true } : {}),
        }, io, { runChild, runBuild });
        if (code !== 0) throw new CommanderError(code, 'archimancy.deploy.failed', 'AWS deploy failed.');
        return;
      }
      const resolved = await resolveDeployCommand(entrypoint, options, io);
      const code = await runDeploy(resolved.entrypoint, { ...resolved.options, profile }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.deploy.failed', 'Deploy failed.');
    });

  program
    .command('status')
    .description('Show what is deployed for an application, profile and environment, read from its stored deployment state.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .addOption(new Option('--target <target>').hideHelp())
    .option('--environment <environment>', 'environment name the application was deployed with')
    .option('--endpoint <url>', 'explicit AWS-compatible endpoint')
    .option('--aws-profile <profile>', 'AWS credential profile')
    .option('--region <region>', 'AWS region of the shared state bucket')
    .option('--account-id <accountId>', 'AWS account id of the shared state bucket')
    .option('--state-bucket <bucket>', 'read Alchemy state from this S3 bucket; defaults to package.json archimancy.stateBucket')
    .option('--state-prefix <prefix>', 'key prefix of this application and environment in the state bucket; defaults to package.json archimancy.statePrefix')
    .option('--break-lock <owner>', 'take the S3 writer lock from the named holder instead of refusing')
    .option('--image-uri <uri>', 'immutable image identity used by the stored AWS deployment')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--profile <profile>', 'profile the application was deployed with')
    .option('--out-dir <dir>', 'existing deployment artifact directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--instance-name <name>', 'instance name when selection is ambiguous')
    .option('--control-plane-namespace <namespace>', 'namespace containing the root Application instance')
    .option('--json', 'print the shared machine-readable status contract')
    .action(async (entrypoint: string | undefined, options: ApplicationStatusCliOptions) => {
      if (options.target !== undefined) {
        throw new Error('LEGACY_TARGET_SELECTOR_FORBIDDEN: archimancy status selects implementations exclusively through --profile.');
      }
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      if (entrypoint === undefined && configuration.platform) {
        const profile = requiredAssemblyProfile(options.profile, 'status');
        // static-import-exception: the platform path loads only the deployment compiler.
        const { runApplicationAwsPlatformStatus } = await import('./application-aws-platform-command.js');
        const code = await runApplicationAwsPlatformStatus({ module: resolve(io.cwd, configuration.platform), profile }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.status.failed', 'Platform status did not run.');
        return;
      }
      if (await profileSelectsAwsFamily(entrypoint, options, configuration, io)) {
        const environment = requireAwsEnvironment(options.environment);
        // static-import-exception: selected AWS status must not initialize Kubernetes machinery.
        const { runApplicationAwsStatus } = await import('./application-aws-command.js');
        const code = await runApplicationAwsStatus({ environment, outDir: options.outDir ?? '.archimancy/plans', ...(options.endpoint ? { endpoint: options.endpoint } : {}), ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}), ...(options.imageUri ? { imageUri: options.imageUri } : {}), ...(options.json ? { json: true } : {}) }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.status.absent', 'AWS application is absent.');
        return;
      }
      const resolved = await resolveStatusCommand(entrypoint, options, io);
      const code = await runStatus(resolved.entrypoint, resolved.options, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.status.failed', 'Status failed.');
    });

  program
    .command('postgres-backups')
    .description('For a platform application: list Postgres archive generations and select the newest verified backup as JSON.')
    .option('--profile <profile>', 'the platform profile that owns the archive')
    .option('--generation <number>', 'verify backups in this generation only')
    .action(async (options: { readonly profile?: string; readonly generation?: string }) => {
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      if (!configuration.platform) throw new Error('archimancy postgres-backups applies only to a platform application (package.json archimancy.platform).');
      const profile = requiredAssemblyProfile(options.profile, 'postgres-backups');
      const generation = options.generation === undefined ? undefined : Number(options.generation);
      if (options.generation !== undefined && (!/^[1-9]\d*$/u.test(options.generation) || !Number.isSafeInteger(generation))) {
        throw new Error('archimancy postgres-backups --generation must be a positive integer.');
      }
      // static-import-exception: the platform path loads only the deployment compiler.
      const { runApplicationAwsPlatformPostgresBackups } = await import('./application-aws-platform-command.js');
      const code = await runApplicationAwsPlatformPostgresBackups({
        module: resolve(io.cwd, configuration.platform), profile, ...(generation !== undefined ? { generation } : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.postgres-backups.failed', 'The backup catalog could not be read.');
    });

  program
    .command('platform-outputs <parameterArn>')
    .description('Read a shared platform\'s published outputs (verifying the parts of a split document) into a file for deploy --platform-outputs; prints the version read.')
    .requiredOption('--aws-profile <profile>', 'AWS credential profile that may read the parameter')
    .requiredOption('--out <path>', 'where the verified outputs document is written')
    .option('--version <number>', 'read this version of the outputs parameter instead of the current one')
    .action(async (parameterArn: string, options: { readonly awsProfile: string; readonly out: string; readonly version?: string }) => {
      const version = options.version === undefined ? undefined : Number(options.version);
      if (options.version !== undefined && (!/^[1-9]\d*$/u.test(options.version) || !Number.isSafeInteger(version))) {
        throw new Error('archimancy platform-outputs --version must be a positive integer.');
      }
      // static-import-exception: only this command reads platform outputs from AWS.
      const { runApplicationPlatformOutputsFetch } = await import('./application-platform-outputs-command.js');
      const code = await runApplicationPlatformOutputsFetch({
        parameterArn, awsProfile: options.awsProfile, out: resolve(io.cwd, options.out), ...(version !== undefined ? { version } : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.platform-outputs.failed', 'The platform outputs were not read.');
    });

  program
    .command('plan-fixture-publish <fixture> <location>')
    .description('Store a recorded consumer plan fixture at s3://<bucket>/<prefix>/<product>/<environment>/<digest>.tar.gz; prints that location for the plan check.')
    .requiredOption('--account-id <accountId>', 'the account that owns the bucket')
    .requiredOption('--region <region>', 'the bucket\'s region')
    .action(async (fixture: string, location: string, options: { readonly accountId: string; readonly region: string }) => {
      // static-import-exception: only this command stores a fixture.
      const { publishApplicationConsumerPlanFixture } = await import('./consumer-plan-fixture-store.js');
      io.stdout(await publishApplicationConsumerPlanFixture(resolve(io.cwd, fixture), location, { accountId: options.accountId, region: options.region }));
    });

  const state = program.command('state').description('Alchemy state shared between hosts.');
  state
    .command('import')
    .description('Copy this project\'s local Alchemy state into the shared S3 state (byte for byte, idempotent, never deleting the local copy).')
    .option('--from <dir>', 'local state root; defaults to .archimancy/state/alchemy under the project')
    .option('--profile <profile>', 'product assembly profile used with --platform-outputs to derive the shared S3 state bucket and prefix')
    .option('--platform-outputs <path>', 'shared platform outputs document used with --profile to derive the S3 bucket, prefix, region and account')
    .option('--state-bucket <bucket>', 'destination bucket; defaults to package.json archimancy.stateBucket or the platform state bucket')
    .option('--state-prefix <prefix>', 'destination key prefix for this application and environment; defaults to package.json archimancy.statePrefix or products/<product>/<environment>')
    .requiredOption('--aws-profile <profile>', 'AWS credential profile that may write the bucket')
    .option('--region <region>', 'AWS region of the bucket (defaults to platform.region when --platform-outputs is passed)')
    .option('--account-id <accountId>', 'AWS account id; defaults to the profile\'s account or platform.accountId')
    .option('--stack <key>', 'import only this Alchemy stack key')
    .option('--dry-run', 'list what would be written and write nothing')
    .option('--overwrite', 'replace destination files that differ from the local copy')
    .option('--break-lock <owner>', 'take the writer lock from the named holder instead of refusing')
    .action(async (options: { readonly from?: string; readonly profile?: string; readonly platformOutputs?: string; readonly stateBucket?: string; readonly statePrefix?: string; readonly awsProfile: string; readonly region?: string; readonly accountId?: string; readonly stack?: string; readonly dryRun?: boolean; readonly overwrite?: boolean; readonly breakLock?: string }) => {
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      let location = resolveDeployState(
        {
          ...(options.stateBucket !== undefined ? { stateBucket: options.stateBucket } : {}),
          ...(options.statePrefix !== undefined ? { statePrefix: options.statePrefix } : {}),
          ...(options.awsProfile !== undefined ? { awsProfile: options.awsProfile } : {}),
          ...(options.region !== undefined ? { region: options.region } : {}),
          ...(options.accountId !== undefined ? { accountId: options.accountId } : {}),
          ...(options.breakLock !== undefined && !options.platformOutputs ? { breakLock: options.breakLock } : {}),
        },
        configuration,
      );
      if (options.platformOutputs) {
        if (!configuration.product || !options.profile) {
          throw new Error('STATE_PLATFORM_DERIVATION_INCOMPLETE: --platform-outputs requires package.json archimancy.product and --profile <profile>.');
        }
        // static-import-exception: load product state derivation only when --platform-outputs is passed.
        const { resolveApplicationEksProductStateFromFiles } = await import('./application-eks-product-command.js');
        location = await resolveApplicationEksProductStateFromFiles({
          module: resolve(io.cwd, configuration.product),
          profile: options.profile,
          platformOutputs: resolve(io.cwd, options.platformOutputs),
          ...(location ? { state: location } : {}),
          awsProfile: options.awsProfile,
          ...(options.breakLock ? { breakLock: options.breakLock } : {}),
        });
      }
      if (!location) throw new Error('STATE_LOCATION_INCOMPLETE: pass --state-bucket and --state-prefix, pass --platform-outputs and --profile, or declare archimancy.stateBucket and archimancy.statePrefix in package.json.');
      // static-import-exception: only this command touches shared state.
      const { runApplicationStateImport } = await import('./application-state-import-command.js');
      const code = await runApplicationStateImport({
        state: location,
        ...(options.from ? { from: resolve(io.cwd, options.from) } : {}),
        ...(options.stack ? { stack: options.stack } : {}),
        ...(options.dryRun ? { dryRun: true } : {}),
        ...(options.overwrite ? { overwrite: true } : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.state-import.failed', 'State import failed.');
    });

  program
    .command('release-lease')
    .description('For a platform application: release the deployment lease of an apply or destroy whose process has exited.')
    .option('--profile <profile>', 'the platform profile whose lease to release')
    .action(async (options: { readonly profile?: string }) => {
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      if (!configuration.platform) throw new Error('archimancy release-lease applies only to a platform application (package.json archimancy.platform).');
      const profile = requiredAssemblyProfile(options.profile, 'release-lease');
      // static-import-exception: the platform path loads only the deployment compiler.
      const { runApplicationAwsPlatformReleaseLease } = await import('./application-aws-platform-command.js');
      const code = await runApplicationAwsPlatformReleaseLease({ module: resolve(io.cwd, configuration.platform), profile }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.release-lease.failed', 'The lease was not released.');
    });

  program
    .command('access')
    .description('For a platform application: port-forward a non-prod environment\'s internal Gateway to this machine and print the hosts line to add.')
    .option('--profile <profile>', 'the platform profile to reach')
    .option('--environment <environment>', 'a split-horizon environment; defaults to staging')
    .option('--port <port>', 'local port for the HTTPS listener', '8443')
    .option('--product <product...>', 'products whose hostnames to print; defaults to those with a database in the environment')
    .action(async (options: { readonly profile?: string; readonly environment?: string; readonly port: string; readonly product?: readonly string[] }) => {
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      if (!configuration.platform) throw new Error('archimancy access applies only to a platform application (package.json archimancy.platform).');
      const profile = requiredAssemblyProfile(options.profile, 'access');
      const localPort = Number(options.port);
      // static-import-exception: the platform path loads only the deployment compiler.
      const { runApplicationAwsPlatformAccess } = await import('./application-aws-platform-command.js');
      const code = await runApplicationAwsPlatformAccess({
        module: resolve(io.cwd, configuration.platform),
        profile,
        localPort,
        ...(options.environment ? { environment: options.environment } : {}),
        ...(options.product ? { products: options.product } : {}),
      }, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.access.failed', 'Platform access ended with an error.');
    });

  program
    .command('destroy')
    .description('Delete the resources a deploy created for an application, profile and environment.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .addOption(new Option('--target <target>').hideHelp())
    .option('--environment <environment>', 'environment name the application was deployed with')
    .option('--endpoint <url>', 'explicit AWS-compatible endpoint')
    .option('--aws-profile <profile>', 'AWS credential profile')
    .option('--region <region>', 'AWS region of the shared state bucket')
    .option('--account-id <accountId>', 'AWS account id of the shared state bucket')
    .option('--state-bucket <bucket>', 'keep Alchemy state in this S3 bucket so more than one host can destroy; defaults to package.json archimancy.stateBucket')
    .option('--state-prefix <prefix>', 'key prefix of this application and environment in the state bucket; defaults to package.json archimancy.statePrefix')
    .option('--break-lock <owner>', 'take the S3 writer lock from the named holder (reported stale or live) instead of refusing')
    .option('--image-uri <uri>', 'immutable image identity used by the stored AWS deployment')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--profile <profile>', 'profile the application was deployed with')
    .option('--out-dir <dir>', 'existing deployment artifact directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--instance-name <name>', 'instance name when selection is ambiguous')
    .option('--control-plane-namespace <namespace>', 'namespace containing the root Application instance')
    .option('--mode <mode>', 'teardown mode: safe (default, preserves stateful data), unsafe (deletes app-owned data via TypeKro), or nuke (strips stuck finalizers on managed namespaces)')
    .option('--yes', 'explicitly acknowledge destructive --mode unsafe or --mode nuke teardown of application-owned stateful data and PVCs')
    .option('--namespace <namespace>', 'orphaned namespace to remove with --mode nuke without requiring an Alchemy state file (repeatable)', collectOption, [])
    .option('--plan-only', 'for a platform application: print what a destroy deletes and keeps, and delete nothing')
    .option('--skip-final-backup', 'for a platform application: destroy without first verifying a final Postgres backup')
    .action(async (entrypoint: string | undefined, options: ApplicationDeleteCliOptions) => {
      if (options.target !== undefined) {
        throw new Error('LEGACY_TARGET_SELECTOR_FORBIDDEN: archimancy destroy selects implementations exclusively through --profile.');
      }
      const mode = parseCliDestroyMode(options.mode);
      const configuration = await readApplicationProjectConfiguration(io.cwd);
      if (options.namespace?.length) {
        if (mode !== 'nuke') {
          throw new Error('NUKE_NAMESPACE_REQUIRES_NUKE_MODE: --namespace is only supported with --mode nuke.');
        }
        const context = resolveApplicationContext(options.context, configuration);
        const { runApplicationNamespaceNuke } = await loadApplicationDeploymentCommands();
        const code = await runApplicationNamespaceNuke({
          context,
          namespaces: options.namespace,
          ...(options.yes ? { acknowledgeUnsafeTeardown: true } : {}),
        }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.destroy.failed', 'Namespace nuke failed.');
        return;
      }
      if (entrypoint === undefined && configuration.platform) {
        if (mode !== 'safe') {
          throw new Error(`PLATFORM_TEARDOWN_MODE_UNSUPPORTED: platform destroy uses its own retained-tier contract and does not accept --mode ${mode}.`);
        }
        const profile = requiredAssemblyProfile(options.profile, 'destroy');
        // static-import-exception: the platform path loads only the deployment compiler.
        const { runApplicationAwsPlatformDestroy } = await import('./application-aws-platform-command.js');
        const code = await runApplicationAwsPlatformDestroy({ module: resolve(io.cwd, configuration.platform), profile, planOnly: options.planOnly === true, skipFinalBackup: options.skipFinalBackup === true }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.destroy.failed', 'Platform destroy did not run.');
        return;
      }
      if (options.planOnly || options.skipFinalBackup) throw new Error('archimancy destroy --plan-only and --skip-final-backup apply only to a platform application.');
      if (await profileSelectsAwsFamily(entrypoint, options, configuration, io)) {
        const environment = requireAwsEnvironment(options.environment);
        // static-import-exception: selected AWS destruction must not initialize Kubernetes machinery.
        const { runApplicationAwsDestroy } = await import('./application-aws-command.js');
        const code = await runApplicationAwsDestroy({ environment, outDir: options.outDir ?? '.archimancy/plans', ...(options.endpoint ? { endpoint: options.endpoint } : {}), ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}), ...(options.imageUri ? { imageUri: options.imageUri } : {}) }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.destroy.failed', 'AWS destroy failed.');
        return;
      }
      const resolved = await resolveDeleteCommand(entrypoint, { ...options, mode }, io);
      const code = await runDelete(resolved.entrypoint, resolved.options, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.destroy.failed', 'Destroy failed.');
    });

  program
    .command('delete')
    .description('Deprecated alias for destroy.')
    .argument('[entrypoint]', 'application entrypoint module; defaults to package.json archimancy.entrypoint')
    .option('--context <context>', 'explicit kubeconfig context; defaults to ARCHIMANCY_CONTEXT or package configuration')
    .option('--profile <profile>', 'profile the application was deployed with')
    .option('--out-dir <dir>', 'existing deployment artifact directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--instance-name <name>', 'instance name when selection is ambiguous')
    .option('--control-plane-namespace <namespace>', 'namespace containing the root Application instance')
    .option('--mode <mode>', 'teardown mode: safe (default, preserves stateful data), unsafe (deletes app-owned data via TypeKro), or nuke (strips stuck finalizers on managed namespaces)')
    .option('--yes', 'explicitly acknowledge destructive --mode unsafe or --mode nuke teardown of application-owned stateful data and PVCs')
    .option('--namespace <namespace>', 'orphaned namespace to remove with --mode nuke without requiring an Alchemy state file (repeatable)', collectOption, [])
    .option('--aws-profile <profile>', 'AWS credential profile')
    .option('--region <region>', 'AWS region of the shared state bucket')
    .option('--account-id <accountId>', 'AWS account id of the shared state bucket')
    .option('--state-bucket <bucket>', 'keep Alchemy state in this S3 bucket; defaults to package.json archimancy.stateBucket')
    .option('--state-prefix <prefix>', 'key prefix of this application and environment in the state bucket; defaults to package.json archimancy.statePrefix')
    .option('--break-lock <owner>', 'take the S3 writer lock from the named holder instead of refusing')
    .action(async (entrypoint: string | undefined, options: ApplicationDeleteCliOptions) => {
      const mode = parseCliDestroyMode(options.mode);
      if (options.namespace?.length) {
        if (mode !== 'nuke') {
          throw new Error('NUKE_NAMESPACE_REQUIRES_NUKE_MODE: --namespace is only supported with --mode nuke.');
        }
        const configuration = await readApplicationProjectConfiguration(io.cwd);
        const context = resolveApplicationContext(options.context, configuration);
        const { runApplicationNamespaceNuke } = await loadApplicationDeploymentCommands();
        const code = await runApplicationNamespaceNuke({
          context,
          namespaces: options.namespace,
          ...(options.yes ? { acknowledgeUnsafeTeardown: true } : {}),
        }, io);
        if (code !== 0) throw new CommanderError(code, 'archimancy.delete.failed', 'Namespace nuke failed.');
        return;
      }
      const resolved = await resolveDeleteCommand(entrypoint, { ...options, mode }, io);
      const code = await runDelete(resolved.entrypoint, resolved.options, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.delete.failed', 'Delete failed.');
    });

  program
    .command('size')
    .description('Read live pod usage (metrics-server / recommendation-only VPA) and write a reviewable sizing file consumed by the compiler.')
    .option('--namespace <namespace>', 'Kubernetes namespace to sample')
    .option('--context <context>', 'Kubernetes context; defaults to ARCHIMANCY_CONTEXT or package.json archimancy.context')
    .option('--out <path>', 'sizing file path; defaults to package.json archimancy.sizing or archimancy.sizing.json')
    .option('--source <source>', 'metrics source: auto, metrics-server, or vpa (recommendation-only updateMode=Off)', 'auto')
    .option('--metrics-file <path>', 'read PodMetricsList JSON from a local file instead of the cluster')
    .option('--vpa-file <path>', 'read VerticalPodAutoscalerList JSON from a local file instead of the cluster')
    .option('--emit-vpa <path>', 'also write recommendation-only VerticalPodAutoscaler (updateMode: Off) manifests to this YAML path')
    .option('--dry-run', 'compute and print sizing recommendations without writing files')
    .option('--json', 'print JSON output')
    .action(async (options: ApplicationSizeCommandOptions) => {
      const code = await runApplicationSizeCommand(options, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.size.failed', 'Workload sizing failed.');
    });

  program
    .command('explain')
    .description('Explain an operation of the application, or a diagnostic code.')
    .argument('<target>', 'operation alias or id, diagnostic code, or local-compile')
    .option('--entrypoint <path>', 'application entrypoint; defaults to package.json archimancy.entrypoint')
    .option('--out-dir <dir>', 'compiled artifact directory or Local admission observation directory')
    .option('--composition-name <name>', 'TypeKro composition export name')
    .option('--connection-bindings <path>', 'JSON operator-to-alias connection bindings')
    .option('--skip-app-build', 'skip the application package build when graph artifacts need compilation')
    .option('--json', 'print the shared machine-readable explanation contract')
    .action(async (target: string, options: ExplainCommandOptions) => {
      const code = await runExplain(target, options, io);
      if (code !== 0) throw new CommanderError(code, 'archimancy.explain.failed', 'Explain failed.');
    });

  const replay = program.command('replay').description('Replay artifact utilities.');
  replay
    .command('inspect')
    .description('Inspect an Archimancy replay artifact.')
    .argument('<artifact>', 'replay artifact JSON path')
    .option('--bundle-dir <dir>', 'compiled bundle directory')
    .option('--execute', 'execute full-payload deterministic replay locally')
    .option('--json', 'print JSON summary')
    .action(async (artifact: string, options: { readonly bundleDir?: string; readonly execute?: boolean; readonly json?: boolean }) => {
      const replayArgs = [
        artifact,
        ...(options.bundleDir ? ['--bundle-dir', options.bundleDir] : []),
        ...(options.execute ? ['--execute'] : []),
        ...(options.json ? ['--json'] : []),
      ];
      const code = await runChild({ command: 'node', args: ['scripts/replay-artifact.mjs', ...replayArgs], cwd: io.cwd });
      if (code !== 0) throw new CommanderError(code, 'archimancy.replay.inspect.failed', 'Replay inspect failed.');
    });

  const satellite = program.command('satellite').description('Build satellites declared in this hub project.');
  satellite
    .command('build')
    .description('Build one satellite or every satellite under satellites/<name>/satellite.ts.')
    .argument('[name]', 'satellite directory name under satellites/ (defaults to all)')
    .option('--mode <mode>', 'output mode: module or binary', 'module')
    .option('--out-dir <dir>', 'output directory')
    .option('--version <version>', 'release version override')
    .action(async (name: string | undefined, options: { readonly mode?: string; readonly outDir?: string; readonly version?: string }) => {
      if (options.mode !== 'module' && options.mode !== 'binary') {
        throw new Error(`Unknown satellite build mode ${JSON.stringify(options.mode)}. Expected "module" or "binary".`);
      }
      // static-import-exception: only the explicit satellite build subcommand loads the satellite builder.
      const { buildApplicationSatellite, discoverApplicationSatelliteEntries } = await import('@archimancy/compiler/satellites');
      const discovered = discoverApplicationSatelliteEntries(io.cwd);
      const selected = name
        ? discovered.filter(entry => entry.endsWith(`/satellites/${name}/satellite.ts`) || entry.endsWith(`\\satellites\\${name}\\satellite.ts`))
        : discovered;
      if (selected.length === 0) {
        throw new Error(name ? `No satellite named ${JSON.stringify(name)} was found under satellites/.` : 'No satellites were found under satellites/<name>/satellite.ts.');
      }
      for (const entry of selected) {
        const built = await buildApplicationSatellite({
          root: io.cwd,
          entry,
          mode: options.mode,
          ...(options.outDir ? { outDir: resolve(io.cwd, options.outDir) } : {}),
          ...(options.version ? { version: options.version } : {}),
        });
        io.stdout(`Built satellite ${built.manifest.name}@${built.manifest.release} (${built.composed.join(', ')}) -> ${built.bundle}`);
      }
    });

  program
    .command('test')
    .description('Run Vitest through the workspace test setup.')
    .allowUnknownOption(true)
    .argument('[vitestArgs...]', 'arguments forwarded to vitest run')
    .action(async (vitestArgs: readonly string[]) => {
      const code = await runChild({ command: 'bunx', args: ['vitest', 'run', ...vitestArgs], cwd: io.cwd });
      if (code !== 0) throw new CommanderError(code, 'archimancy.test.failed', 'Tests failed.');
    });

  return program;
}

export async function resolveDeployCommand(
  entrypoint: string | undefined,
  options: ApplicationDeployCliOptions,
  io: CliIo,
): Promise<{
  readonly entrypoint: string;
  readonly options: ApplicationDeployCommandOptions;
}> {
  const configuration = await readApplicationProjectConfiguration(io.cwd);
  const selectedOutDir = options.outDir ?? configuration.outDir ?? '.archimancy/deploy';
  const state = resolveDeployState(options, configuration);
  return {
    entrypoint: await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd),
    options: {
      ...options,
      ...(state ? { state } : {}),
      context: resolveApplicationContext(options.context, configuration),
      ...(options.planOnly
        ? (options.outDir !== undefined ? { outDir: options.outDir } : {})
        : { outDir: selectedOutDir }),
      ...(options.planOnly ? { priorOutDir: selectedOutDir } : {}),
      compositionName:
        options.compositionName ?? configuration.compositionName ?? 'app',
      ...(options.instance ?? configuration.instance
        ? { instance: options.instance ?? configuration.instance }
        : {}),
    },
  };
}

/** Shared S3 state from the flags and package.json; a bucket without a prefix (or the reverse) is refused. */
export function resolveDeployState(
  options: { readonly stateBucket?: string; readonly statePrefix?: string; readonly breakLock?: string; readonly awsProfile?: string; readonly region?: string; readonly accountId?: string },
  configuration: ApplicationProjectConfiguration,
): ApplicationDeployStateOptions | undefined {
  const bucket = options.stateBucket ?? configuration.stateBucket;
  const prefix = options.statePrefix ?? configuration.statePrefix;
  if (bucket === undefined && prefix === undefined) {
    if (options.breakLock !== undefined) throw new Error('STATE_BREAK_LOCK_WITHOUT_STATE: --break-lock applies only to shared S3 state (--state-bucket and --state-prefix).');
    return undefined;
  }
  if (!bucket?.trim() || !prefix?.trim()) {
    throw new Error('STATE_LOCATION_INCOMPLETE: shared state needs both a bucket (--state-bucket or archimancy.stateBucket) and a per-product, per-environment prefix (--state-prefix or archimancy.statePrefix).');
  }
  return {
    bucket: bucket.trim(),
    prefix: prefix.trim(),
    ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}),
    ...(options.region ? { region: options.region } : {}),
    ...(options.accountId ? { accountId: options.accountId } : {}),
    ...(options.breakLock ? { breakLock: options.breakLock } : {}),
  };
}

/** Appends the hub's satellites section (releases, inferred grants, generated roles) to a text plan. */
async function printSatellitePlan(entrypoint: string | undefined, io: CliIo): Promise<void> {
  if (!entrypoint) return;
  if (!(await hasApplicationSatellites(entrypoint, io.cwd))) return;
  // static-import-exception: only hubs with satellites load the satellite planner.
  const { applicationSatellitePlanSection } = await import('@archimancy/compiler/satellites');
  const section = await applicationSatellitePlanSection(resolve(io.cwd, entrypoint));
  if (section) io.stdout(`\nSatellites\n${section.trimEnd()}`);
}

function requiredAssemblyProfile(value: string | undefined, command: 'plan' | 'deploy' | 'destroy' | 'status' | 'postgres-backups' | 'release-lease' | 'access'): string {
  const profile = value?.trim();
  if (!profile) {
    throw new Error(`PROFILE_NOT_SELECTED: archimancy ${command} requires --profile <assembly-profile>.`);
  }
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(profile)) {
    throw new Error(`Assembly profile ${JSON.stringify(value)} must be a stable lowercase identifier.`);
  }
  return profile;
}

function assertDeploymentStrategy(value: string | undefined): asserts value is 'direct' | 'kro' | undefined {
  if (value !== undefined && value !== 'direct' && value !== 'kro') {
    throw new Error(
      `archimancy deploy --strategy must be "direct" or "kro", received ${JSON.stringify(value)}.`,
    );
  }
}

function assertMigrationSourceRelease(value: string | undefined): asserts value is '0.7.1' | undefined {
  if (value !== undefined && value !== '0.7.1') {
    throw new Error(
      `V09_MIGRATION_SOURCE_RELEASE_UNQUALIFIED: --migrate-from supports only the exact released baseline 0.7.1, received ${JSON.stringify(value)}.`,
    );
  }
}

async function resolveProfileDeploymentFamily(
  entrypoint: string,
  profile: string,
  options: Pick<ApplicationDeployCliOptions, 'instance'>,
  compositionName: string,
  io: CliIo,
): Promise<'aws' | 'kubernetes'> {
  // static-import-exception: trusted profile discovery loads the compiler only for an active plan/deploy command.
  const { discoverApplicationGraphWithExports } = await import('@archimancy/compiler');
  const installationSpec = options.instance
    ? await readExplicitApplicationInstallationSpec(resolve(io.cwd, options.instance))
    : undefined;
  const discovered = await discoverApplicationGraphWithExports(
    resolve(io.cwd, entrypoint),
    compositionName,
    {
      profile,
      isolation: 'worker',
      // Node's environment object has a special prototype. Discovery takes
      // a plain snapshot so the worker and parent use the same values.
      configuration: { ...process.env },
      ...(installationSpec ? { installationSpec } : {}),
    },
  );
  if (!discovered.ok) {
    const missingProfile = discovered.error.message.includes(` has no assembly profile ${profile}.`);
    throw new Error(`${missingProfile ? 'PROFILE_NOT_SELECTED: ' : ''}Profile discovery failed: ${discovered.error.message}`);
  }
  const selected = discovered.value.selectedImplementationPlan;
  if (!selected || selected.profile.id !== profile) {
    throw new Error(`PROFILE_NOT_SELECTED: trusted discovery did not return the selected profile ${profile}.`);
  }
  // Keep the transitional dispatch rule; discovery is not deployment authority.
  // The selected production build and retained-state admission still run afterward.
  const hostBinding = selected.bindings.find(binding => binding.capability.interface.startsWith('ApplicationHost@'));
  const host = selected.implementations.find(implementation => implementation.id === hostBinding?.implementation);
  const providerConstructor = host?.identity.provider.export;
  if (providerConstructor === 'ApplicationHost.aws') return 'aws';
  if (providerConstructor === 'ApplicationHost.kubernetes') return 'kubernetes';
  const families = new Set(
    selected.implementations
      .map(implementation => implementation.deploymentFamily)
      .filter((family): family is 'aws' | 'kubernetes' => family === 'aws' || family === 'kubernetes'),
  );
  if (families.size === 1) {
    const [family] = families;
    if (family) return family;
  }
  const hostConfiguration = host?.configuration;
  const hostNamespace = typeof hostConfiguration === 'object' && hostConfiguration !== null && !Array.isArray(hostConfiguration)
    ? Reflect.get(hostConfiguration, 'namespace')
    : undefined;
  // A managed host in a cluster namespace runs on a shared platform: deploy reaches it through the product definition.
  if (families.size === 0 && providerConstructor === 'ApplicationHost.managed' && hostNamespace !== undefined) {
    throw new Error(
      `PROFILE_DEPLOYMENT_PRODUCT_DEFINITION_REQUIRED: profile ${profile} runs on a shared platform, which plan and deploy reach through a product definition. `
        + `Name the module that defines profile ${profile} in package.json "archimancy.product".`,
    );
  }
  // A managed host with no namespace and no cloud or cluster implementation is the Local runtime, which `archimancy dev` runs.
  if (families.size === 0 && providerConstructor === 'ApplicationHost.managed') {
    throw new Error(
      `PROFILE_DEPLOYMENT_TARGET_LOCAL: profile ${profile} runs on the Local runtime, which plan and deploy do not target. `
        + `Run it with \`archimancy dev --profile ${profile}\`, or compile it without starting with \`archimancy dev --profile ${profile} --admit-only\`.`,
    );
  }
  throw new Error(
    `PROFILE_DEPLOYMENT_CONNECTION_AMBIGUOUS: profile ${profile} must select one physical deployment family through ApplicationHost or its concrete provider implementations; discovered ${[...families].sort().join(', ') || '<none>'}.`,
  );
}

function resolveAwsDeploymentOptions(options: ApplicationDeployCliOptions): {
  readonly environment: string;
  readonly region: string;
  readonly accountId: string;
} {
  const environment = requireAwsEnvironment(options.environment);
  const region = options.region?.trim() || process.env.AWS_REGION?.trim();
  const accountId = options.accountId?.trim() || process.env.ARCHIMANCY_AWS_ACCOUNT_ID?.trim();
  if (!region) throw new Error('archimancy deploy with an AWS profile requires --region or AWS_REGION.');
  if (!accountId) throw new Error('archimancy deploy with an AWS profile requires --account-id or ARCHIMANCY_AWS_ACCOUNT_ID.');
  return { environment, region, accountId };
}

/**
 * Destroy and status select the stored AWS lifecycle the way deploy does: the
 * profile's ApplicationHost or concrete providers name the deployment family.
 * Without a profile they keep the Kubernetes lifecycle.
 */
async function profileSelectsAwsFamily(
  entrypoint: string | undefined,
  options: { readonly profile?: string; readonly compositionName?: string },
  configuration: Awaited<ReturnType<typeof readApplicationProjectConfiguration>>,
  io: CliIo,
): Promise<boolean> {
  if (!options.profile) return false;
  const resolvedEntrypoint = await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd);
  const family = await resolveProfileDeploymentFamily(
    resolvedEntrypoint,
    options.profile,
    configuration.instance ? { instance: configuration.instance } : {},
    options.compositionName ?? configuration.compositionName ?? 'app',
    io,
  );
  return family === 'aws';
}

function requireAwsEnvironment(value: string | undefined): string {
  const environment = value?.trim();
  if (!environment) throw new Error('AWS lifecycle commands require --environment.');
  return environment;
}

export function parseCliDestroyMode(
  value: string | undefined,
): 'safe' | 'unsafe' | 'nuke' {
  if (value === undefined) return 'safe';
  if (value === 'safe' || value === 'unsafe' || value === 'nuke') return value;
  throw new Error(
    `INVALID_TEARDOWN_MODE: archimancy destroy --mode must be "safe", "unsafe", or "nuke", received ${JSON.stringify(value)}.`,
  );
}

export async function resolveDeleteCommand(
  entrypoint: string | undefined,
  options: ApplicationDeleteCliOptions,
  io: CliIo,
): Promise<{
  readonly entrypoint: string;
  readonly options: ApplicationDeleteCommandOptions;
}> {
  const mode = parseCliDestroyMode(options.mode);
  const configuration = await readApplicationProjectConfiguration(io.cwd);
  const state = resolveDeployState(options, configuration);
  return {
    entrypoint: await resolveApplicationEntrypoint(entrypoint, configuration, io.cwd),
    options: {
      ...options,
      mode,
      ...(options.yes ? { acknowledgeUnsafeTeardown: true } : {}),
      ...(options.namespace?.length ? { namespaces: options.namespace } : {}),
      ...(state ? { state } : {}),
      context: resolveApplicationContext(options.context, configuration),
      outDir: options.outDir ?? configuration.outDir ?? '.archimancy/deploy',
      compositionName:
        options.compositionName ?? configuration.compositionName ?? 'app',
    },
  };
}

export async function resolveStatusCommand(
  entrypoint: string | undefined,
  options: ApplicationStatusCliOptions,
  io: CliIo,
): Promise<{
  readonly entrypoint: string;
  readonly options: ApplicationStatusCommandOptions;
}> {
  const resolved = await resolveDeleteCommand(entrypoint, options, io);
  return {
    entrypoint: resolved.entrypoint,
    options: {
      ...resolved.options,
      ...(options.json ? { json: true } : {}),
    },
  };
}

async function runDeploy(
  entrypoint: string,
  options: ApplicationDeployCommandOptions,
  io: CliIo,
): Promise<number> {
  if (!options.context.trim()) {
    io.stderr('archimancy deploy requires a non-empty --context and never uses the ambient current context implicitly.');
    return 1;
  }
  if (options.strategy !== undefined && options.strategy !== 'direct' && options.strategy !== 'kro') {
    io.stderr(`archimancy deploy --strategy must be "direct" or "kro", received ${JSON.stringify(options.strategy)}.`);
    return 1;
  }
  // The installed executable starts under Node, while source/workspace
  // invocations can start under Bun and hand off to Node. Load the
  // application-root environment at the command boundary so both execution
  // paths give providers the same operation-host inputs. The handoff runner
  // also loads defensively before registering authored TypeScript; repeated
  // loading is idempotent because already-exported values remain authoritative.
  await loadApplicationEnvironmentFile(io.cwd);
  // @environment runtime ARCHIMANCY_DISABLE_NODE_DEPLOY_HANDOFF: set by the CLI's Bun entrypoint for the Node process
  //   it hands the command to.
  if (isBunRuntime() && process.env.ARCHIMANCY_DISABLE_NODE_DEPLOY_HANDOFF !== '1') {
    io.stdout('Handing application planning and deployment to the Node deployment host.');
    return runChild({
      command: 'node',
      args: [
        fileURLToPath(new URL('./node-deploy-runner.mjs', import.meta.url)),
        JSON.stringify({ command: 'deploy', entrypoint, options, cwd: io.cwd }),
      ],
      cwd: io.cwd,
    });
  }
  const { runApplicationDeploy } = await loadApplicationDeploymentCommands();
  return runApplicationDeploy(entrypoint, options, io, { runChild, runBuild });
}

async function runStatus(
  entrypoint: string,
  options: ApplicationStatusCommandOptions,
  io: CliIo,
): Promise<number> {
  // @environment runtime ARCHIMANCY_DISABLE_NODE_STATUS_HANDOFF: set by the CLI's Bun entrypoint for the Node process
  //   it hands the command to.
  if (isBunRuntime() && process.env.ARCHIMANCY_DISABLE_NODE_STATUS_HANDOFF !== '1') {
    io.stdout('Handing application status observation to the Node deployment host.');
    return runChild({
      command: 'node',
      args: [
        fileURLToPath(new URL('./node-deploy-runner.mjs', import.meta.url)),
        JSON.stringify({ command: 'status', entrypoint, options, cwd: io.cwd }),
      ],
      cwd: io.cwd,
    });
  }
  const { runApplicationStatus } = await loadApplicationDeploymentCommands();
  return runApplicationStatus(entrypoint, options, io);
}

async function runDelete(
  entrypoint: string,
  options: ApplicationDeleteCommandOptions,
  io: CliIo,
): Promise<number> {
  if (!options.context.trim()) {
    io.stderr('archimancy delete requires a non-empty --context and never uses the ambient current context implicitly.');
    return 1;
  }
  // @environment runtime ARCHIMANCY_DISABLE_NODE_DELETE_HANDOFF: set by the CLI's Bun entrypoint for the Node process
  //   it hands the command to.
  if (isBunRuntime() && process.env.ARCHIMANCY_DISABLE_NODE_DELETE_HANDOFF !== '1') {
    io.stdout('Handing application deletion to the Node deployment host.');
    return runChild({
      command: 'node',
      args: [
        fileURLToPath(new URL('./node-deploy-runner.mjs', import.meta.url)),
        JSON.stringify({ command: 'delete', entrypoint, options, cwd: io.cwd }),
      ],
      cwd: io.cwd,
    });
  }
  const { runApplicationDelete } = await loadApplicationDeploymentCommands();
  return runApplicationDelete(entrypoint, options, io);
}

async function runBuild(
  entrypoint: string,
  options: BuildCommandOptions,
  io: CliIo,
): Promise<number> {
  return (await runBuildForDiagnostic(entrypoint, options, io)).exitCode;
}

/** A compile failure as the build runner reports it: its diagnostic code and message. */
interface BuildFailureDiagnostic {
  readonly code: string;
  readonly message: string;
}

/** A child process that exited non-zero, with what it wrote to stderr. */
class ChildProcessFailedError extends Error {
  constructor(readonly command: string, readonly exitCode: number | null, readonly stderr: string) {
    super(`${command} exited with code ${exitCode ?? 'unknown'}.`);
    this.name = 'ChildProcessFailedError';
  }
}

/** The last stderr line that starts with a diagnostic code, which the build runner prints on its own line. */
function buildFailureDiagnostic(stderr: string): BuildFailureDiagnostic | undefined {
  const lines = stderr.split('\n').reverse();
  for (const line of lines) {
    const match = /^([A-Z][A-Z0-9_]*[A-Z0-9]): (.+)$/u.exec(line.trim());
    if (match?.[1] && match[2]) return { code: match[1], message: match[2] };
  }
  return undefined;
}

async function runBuildForDiagnostic(
  entrypoint: string,
  options: BuildCommandOptions,
  io: CliIo,
): Promise<{ readonly exitCode: number; readonly diagnostic?: BuildFailureDiagnostic }> {
  try {
    const normalizedOptions = {
      ...options,
      outputRetention: options.outputRetention ?? defaultOutputRetention(options.outDir),
    };
    const output = await runChildCapture({
      command: 'node',
      args: [
        fileURLToPath(new URL('./node-build-runner.mjs', import.meta.url)),
        JSON.stringify({ entrypoint, options: normalizedOptions, cwd: io.cwd }),
      ],
      cwd: io.cwd,
    });
    for (const line of output.trimEnd().split('\n')) if (line) io.stdout(line);
    return { exitCode: 0 };
  } catch (cause) {
    if (cause instanceof ChildProcessFailedError) {
      // The runner's own output, line by line; never its command line, which carries the whole request.
      for (const line of cause.stderr.trimEnd().split('\n')) if (line) io.stderr(line);
      const diagnostic = buildFailureDiagnostic(cause.stderr);
      return diagnostic ? { exitCode: 1, diagnostic } : { exitCode: 1 };
    }
    io.stderr(cause instanceof Error ? cause.message : String(cause));
    return { exitCode: 1 };
  }
}

export function defaultOutputRetention(outDir: string | undefined): 'ephemeral' | 'retained' {
  if (!outDir) return 'retained';
  const normalized = outDir.replaceAll('\\', '/');
  return normalized.includes('/.archimancy/') || normalized.startsWith('.archimancy/') ? 'ephemeral' : 'retained';
}

async function runExplain(
  target: string,
  options: ExplainCommandOptions,
  io: CliIo,
): Promise<number> {
  if (target === 'local-compile') {
    if (!options.outDir) { io.stderr('Specify a Local admission observation directory with --out-dir.'); return 1; }
    // static-import-exception: Local observation reading only runs for this explain target.
    const { explainLocalCompile } = await import('./application-explain-command.js');
    return explainLocalCompile(options.outDir, io, options.json);
  }
  // static-import-exception: diagnostics stay out of the startup path until the explain command is selected.
  const { diagnosticAdviceForReason, publicDiagnosticRecord } = await import('@archimancy/compiler/diagnostics');
  const advice = diagnosticAdviceForReason(target);
  if (advice) {
    if (options.json) {
      io.stdout(JSON.stringify({
        apiVersion: 'archimancy.diagnosticExplanation/v1alpha1',
        ...advice,
      }));
      return 0;
    }
    io.stdout(`${advice.reason} (${advice.category})`);
    io.stdout(`What happened: ${advice.whatHappened}`);
    io.stdout(`Likely cause: ${advice.likelyCause}`);
    io.stdout(`How to fix: ${advice.howToFix}`);
    io.stdout(`Effects: ${advice.effects}`);
    io.stdout(`Retry: ${advice.retry}`);
    io.stdout(`Owner: ${advice.owner}`);
    io.stdout(`Documentation: ${advice.documentation}`);
    return 0;
  }
  // A registered code whose declaration carries no guidance: say so instead of printing generic advice.
  const record = publicDiagnosticRecord(target);
  if (record) {
    if (options.json) {
      io.stdout(JSON.stringify({
        apiVersion: 'archimancy.diagnosticExplanation/v1alpha1',
        reason: record.code,
        owner: record.owner,
        sources: record.sources,
        documentation: record.documentation,
      }));
      return 0;
    }
    io.stdout(`${record.code} has no written guidance yet.`);
    io.stdout(`Owner: ${record.owner}`);
    io.stdout(`Documentation: ${record.documentation}`);
    return 0;
  }
  if (/^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+$/u.test(target)) {
    io.stderr(
      `Unknown diagnostic code ${target}. Regenerate against the current public diagnostic registry or verify the code exactly.`,
    );
    return 1;
  }
  const configuration = await readApplicationProjectConfiguration(io.cwd);
  const outDir = options.outDir ?? configuration.outDir ?? '.archimancy/deploy';
  const graphPath = resolve(
    io.cwd,
    outDir,
    'typekro',
    'application-graph.json',
  );
  if (!await fileExists(graphPath)) {
    const entrypoint = await resolveApplicationEntrypoint(
      options.entrypoint,
      configuration,
      io.cwd,
    );
    if (!options.skipAppBuild) {
      const applicationPackage = await resolveApplicationBuildPackage(
        resolve(io.cwd, entrypoint),
      );
      const applicationBuild = await runChild({
        command: 'bun',
        args: ['run', 'build'],
        cwd: applicationPackage.directory,
      });
      if (applicationBuild !== 0) return applicationBuild;
    }
    const build = await runBuild(entrypoint, {
      outDir,
      typekro: true,
      compositionName:
        options.compositionName ?? configuration.compositionName ?? 'app',
      ...(options.connectionBindings
        ? { connectionBindings: options.connectionBindings }
        : {}),
    }, io);
    if (build !== 0) return build;
  }
  const { explainCompiledApplicationOperation } =
    await loadApplicationExplainCommand();
  return explainCompiledApplicationOperation(
    target,
    { outDir, ...(options.json ? { json: true } : {}) },
    io,
  );
}

async function runChild(options: ChildProcessOptions): Promise<number> {
  if (isBunRuntime()) {
    const stdio = options.stdio ?? 'inherit';
    const child = Bun.spawnSync([options.command, ...options.args], {
      cwd: options.cwd,
      stdin:
        options.input === undefined ? 'inherit' : Buffer.from(options.input),
      stdout: stdio,
      stderr: stdio,
      env: options.env ?? process.env,
    });
    return child.exitCode;
  }
  const { spawn } = await loadNodeChildProcess();
  return new Promise((resolve) => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      stdio: options.input !== undefined ? ['pipe', options.stdio ?? 'inherit', options.stdio ?? 'inherit'] : options.stdio ?? 'inherit',
      env: options.env ?? process.env,
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

async function runChildCapture(
  options: Omit<ChildProcessOptions, 'input' | 'stdio'>,
): Promise<string> {
  if (isBunRuntime()) return runBunChildCapture(options);
  const { spawn } = await loadNodeChildProcess();
  return new Promise((resolveOutput, reject) => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: options.env ?? process.env,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolveOutput(Buffer.concat(stdout).toString('utf8'));
      reject(new ChildProcessFailedError(options.command, code, Buffer.concat(stderr).toString('utf8')));
    });
  });
}

async function runBunChildCapture(
  options: Omit<ChildProcessOptions, 'input' | 'stdio'>,
): Promise<string> {
  const child = Bun.spawnSync([options.command, ...options.args], {
    cwd: options.cwd,
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'pipe',
    env: options.env ?? process.env,
  });
  const stderr = child.stderr ? new TextDecoder().decode(child.stderr) : '';
  const code = child.exitCode;
  if (code === 0) {
    if (stderr) process.stderr.write(stderr);
    return '';
  }
  throw new ChildProcessFailedError(options.command, code, stderr);
}

function isBunRuntime(): boolean {
  return typeof process.versions.bun === 'string';
}

function loadApplicationDeploymentCommands() {
  // static-import-exception: deployment planning must not initialize in Bun before the CLI hands it to Node.
  return import('./application-deployment-command.js');
}

function loadApplicationExplainCommand() {
  // static-import-exception: explain reaches compiler workers and must load only in the selected runtime.
  return import('./application-explain-command.js');
}

function loadNodeChildProcess() {
  // static-import-exception: the Bun-distributed CLI must not eagerly load Node's child-process implementation.
  return import('node:child_process');
}

async function fileExists(path: string): Promise<boolean> {
  return access(path).then(() => true).catch(() => false);
}

function collectOption(value: string, previous: readonly string[]): string[] {
  return [...previous, value];
}

function resolveAwsHostedZones(
  commandLine: readonly string[] | undefined,
  environmentJson: string | undefined,
): Readonly<Record<string, string>> {
  let environment: Readonly<Record<string, unknown>> = {};
  if (environmentJson?.trim()) {
    const parsed: unknown = JSON.parse(environmentJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ARCHIMANCY_AWS_HOSTED_ZONES must be a JSON object mapping DNS suffixes to Route53 zone IDs.');
    }
    environment = parsed as Readonly<Record<string, unknown>>;
  }
  const entries: [string, string][] = Object.entries(environment).map(([suffix, zoneId]) => {
    if (typeof zoneId !== 'string') throw new Error(`ARCHIMANCY_AWS_HOSTED_ZONES value for ${suffix} must be a string.`);
    return [suffix, zoneId];
  });
  for (const binding of commandLine ?? []) {
    const separator = binding.indexOf('=');
    if (separator <= 0 || separator === binding.length - 1) throw new Error(`AWS hosted-zone binding ${JSON.stringify(binding)} must use <dns-suffix=zone-id>.`);
    entries.push([binding.slice(0, separator), binding.slice(separator + 1)]);
  }
  return Object.fromEntries(entries.map(([suffix, zoneId]) => {
    const normalizedSuffix = suffix.trim().toLowerCase().replace(/\.$/u, '');
    const normalizedZoneId = zoneId.trim();
    if (!normalizedSuffix || !/^Z[A-Z0-9]+$/u.test(normalizedZoneId)) throw new Error(`AWS hosted-zone binding ${JSON.stringify(`${suffix}=${zoneId}`)} is invalid.`);
    return [normalizedSuffix, normalizedZoneId];
  }));
}

function collectExcludedNativePort(value: string, previous: readonly number[] = []): readonly number[] {
  // Parse only explicit decimal port coordinates, then use the SAME bounded
  // own-DATA policy as the API. Refuse before the CLI action loads any inputs.
  if (!/^[0-9]{1,5}$/u.test(value)) throw new Error('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
  return resolveLocalRuntimeListenerHostPolicy({ excludedPorts: [...previous, Number(value)] }).excludedPorts;
}


function parseIntegerOption(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`Expected an integer option, received ${JSON.stringify(value)}.`);
  return parsed;
}

function defaultIo(): CliIo {
  return {
    cwd: process.cwd(),
    stdout: (message) => process.stdout.write(`${message}\n`),
    stderr: (message) => process.stderr.write(`${message}\n`),
  };
}

function trimTrailingNewline(message: string): string {
  return message.endsWith('\n') ? message.slice(0, -1) : message;
}

export {
  resolveApplicationBuildPackage,
  resolveApplicationProjectRoot,
} from './application-build-package.js';
export {
  resolveGeneratedApplicationDeleteTarget,
  stageExplicitApplicationInstance,
} from './application-deployment-files.js';
export {
  applicationInstallationReadiness,
  applicationInstanceSpec,
  readApplicationInstance,
  readApplicationInstanceSpec,
  readResourceGraphDefinition,
  resourceGraphDefinitionReadiness,
  waitForApplicationEndpoint,
} from './application-deployment-observer.js';
export {
  applicationGraphDeploymentSlice,
  readGeneratedApplicationGraph,
} from './application-deployment-registry.js';
export {
  readApplicationProjectConfiguration,
  resolveApplicationContext,
  resolveApplicationEntrypoint,
} from './application-project-config.js';
// typecast-file-boundary: CLI arguments, generated manifests, and deployment observations are validated before command-specific typed dispatch.

/** Whether the product definition module maps `profile` to a product spec; other profiles deploy the application itself. */
async function withProductBindings<T>(bindings: string, operation: () => Promise<T>): Promise<T> {
  // @environment runtime ARCHIMANCY_PLATFORM_BINDINGS: set here, around compiling a product profile, for the runtime
  //   and compiler to read.
  const previous = process.env.ARCHIMANCY_PLATFORM_BINDINGS;
  process.env.ARCHIMANCY_PLATFORM_BINDINGS = bindings;
  try {
    return await operation();
  } finally {
    if (previous === undefined) delete process.env.ARCHIMANCY_PLATFORM_BINDINGS;
    else process.env.ARCHIMANCY_PLATFORM_BINDINGS = previous;
  }
}

async function definesApplicationEksProductProfile(module: string, profile: string | undefined): Promise<boolean> {
  if (!profile) return false;
  // static-import-exception: the product definition is the project's own module, chosen by its package configuration.
  const loaded: unknown = await import(pathToFileURL(module).href);
  const definition = loaded && typeof loaded === 'object' ? Reflect.get(loaded, 'default') : undefined;
  const profiles = definition && typeof definition === 'object' ? Reflect.get(definition, 'profiles') : undefined;
  return Boolean(profiles && typeof profiles === 'object' && Object.hasOwn(profiles, profile));
}
