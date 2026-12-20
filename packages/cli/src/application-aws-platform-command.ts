import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import {
  type ApplicationAwsPlatformSpec,
  applicationAwsPlatformFinalBackup,
  applicationAwsPlatformInternalAccess,
  assertApplicationAwsPlatformApplyApproved,
  compileApplicationAwsPlatformPlan,
  renderApplicationAwsPlatformDestroySummary,
  renderApplicationAwsPlatformPlanSummary,
  selectApplicationAwsPlatformProfile,
} from '@archimancy/deployment-compiler';
import type { ApplicationAwsPlatformDeployment } from '@archimancy/deployment-alchemy';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';

export interface ApplicationAwsPlatformCommandOptions {
  /** Absolute path of the platform definition module. */
  readonly module: string;
  readonly profile: string;
}

export interface ApplicationAwsPlatformDeployOptions extends ApplicationAwsPlatformCommandOptions {
  readonly planOnly: boolean;
}

export interface ApplicationAwsPlatformDestroyOptions extends ApplicationAwsPlatformDeployOptions {
  /** Skips the final verified Postgres backup; only when the user states `--skip-final-backup`. */
  readonly skipFinalBackup: boolean;
}

/** Opens the platform's apply path. Loaded only after the approval check passes. */
export type ApplicationAwsPlatformApplyRuntime = (input: {
  readonly plan: ApplicationAwsDeploymentPlan;
  readonly spec: ApplicationAwsPlatformSpec;
  readonly profile: string;
  /** The platform project directory; the local deployment lease lives under it. */
  readonly projectDirectory: string;
  readonly report?: (line: string) => void;
}) => Promise<ApplicationAwsPlatformDeployment>;

export interface ApplicationAwsPlatformCommandDependencies {
  readonly applyRuntime?: ApplicationAwsPlatformApplyRuntime;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

async function compileSelectedPlatform(options: ApplicationAwsPlatformCommandOptions) {
  // static-import-exception: the platform definition is the project's own module, chosen by its package configuration.
  const loaded: unknown = await import(pathToFileURL(options.module).href);
  const definition = loaded && typeof loaded === 'object' ? Reflect.get(loaded, 'default') : undefined;
  const spec = selectApplicationAwsPlatformProfile(definition, options.profile);
  return { spec, plan: compileApplicationAwsPlatformPlan(spec) };
}

/** The real apply path: Alchemy with S3 state. Imported only after approval, so a refusal loads no cloud code. */
function defaultApplyRuntime(environment: Readonly<Record<string, string | undefined>>): ApplicationAwsPlatformApplyRuntime {
  return async ({ plan, spec, profile, projectDirectory, report }) => {
    if (!spec.awsProfile) {
      throw new Error(`PLATFORM_AWS_PROFILE_MISSING: profile ${profile} sets no awsProfile, the AWS CLI profile whose credentials apply, destroy and status use. No cloud API was called.`);
    }
    // static-import-exception: the cloud apply path loads only after the approval check.
    const { createApplicationAwsPlatformDeployment } = await import('@archimancy/deployment-alchemy');
    // Its first step checks, through STS, that the AWS CLI profile is signed in to the plan's account.
    const postgresBackup = spec.inCluster?.postgres?.backup;
    return createApplicationAwsPlatformDeployment({
      plan,
      finalBackup: applicationAwsPlatformFinalBackup(plan, spec),
      ...(postgresBackup ? { postgresBackup } : {}),
      leaseRoot: join(projectDirectory, '.archimancy', 'platform', profile),
      awsProfile: spec.awsProfile,
      environment,
      ...(report ? { report } : {}),
    });
  };
}

function applyRuntime(dependencies: ApplicationAwsPlatformCommandDependencies): ApplicationAwsPlatformApplyRuntime {
  return dependencies.applyRuntime ?? defaultApplyRuntime(dependencies.environment ?? process.env);
}

const projectDirectoryOf = (module: string) => join(module, '..');

/** Prints the refusal and returns exit code 2; nothing cloud-side has been loaded. */
function refuseUnapproved(spec: ApplicationAwsPlatformSpec, profile: string, action: string, io: ApplicationDeploymentCommandIo): number {
  try {
    assertApplicationAwsPlatformApplyApproved(spec, profile, action);
  } catch (refusal) {
    io.stderr(refusal instanceof Error ? refusal.message : String(refusal));
    return 2;
  }
  throw new Error(`Profile ${profile} is approved; ${action} must not be refused.`);
}

/**
 * `archimancy deploy --profile <p>` for a platform application. `--plan-only`
 * compiles the profile and prints every resource, its tier, the state
 * location and the cost estimate, calling no cloud API. Without it, the
 * profile must carry `approvedFirstApply: true`; otherwise it refuses with
 * `PLATFORM_APPLY_NOT_ENABLED` before any cloud or Alchemy call.
 */
export async function runApplicationAwsPlatformDeploy(options: ApplicationAwsPlatformDeployOptions, io: ApplicationDeploymentCommandIo, dependencies: ApplicationAwsPlatformCommandDependencies = {}): Promise<number> {
  const { spec, plan } = await compileSelectedPlatform(options);
  if (options.planOnly) {
    io.stdout(renderApplicationAwsPlatformPlanSummary(plan, spec, options.profile));
    return 0;
  }
  if (spec.approvedFirstApply !== true) {
    io.stdout(renderApplicationAwsPlatformPlanSummary(plan, spec, options.profile));
    return refuseUnapproved(spec, options.profile, 'deploy', io);
  }
  io.stdout(renderApplicationAwsPlatformPlanSummary(plan, spec, options.profile, { applying: true }));
  const deployment = await applyRuntime(dependencies)({ plan, spec, profile: options.profile, projectDirectory: projectDirectoryOf(options.module), report: (line) => io.stdout(`${line}\n`) });
  const applied = await deployment.apply();
  io.stdout(`Applied plan ${applied.planDigest} with state in s3://${deployment.state.bucket}/${deployment.state.prefix}. Published outputs: SSM parameter /archimancy/${plan.application}/outputs.\n`);
  return 0;
}

/**
 * `archimancy destroy --profile <p>` for a platform application. `--plan-only`
 * prints the order (final Postgres backup, then the disposable tier), what is
 * deleted and kept, and how the data comes back; it calls no cloud API.
 * Without it, the profile must be approved as for deploy.
 */
export async function runApplicationAwsPlatformDestroy(options: ApplicationAwsPlatformDestroyOptions, io: ApplicationDeploymentCommandIo, dependencies: ApplicationAwsPlatformCommandDependencies = {}): Promise<number> {
  const { spec, plan } = await compileSelectedPlatform(options);
  if (options.planOnly) {
    io.stdout(renderApplicationAwsPlatformDestroySummary(plan, spec, options.profile, { skipFinalBackup: options.skipFinalBackup }));
    return 0;
  }
  if (spec.approvedFirstApply !== true) {
    io.stdout(renderApplicationAwsPlatformDestroySummary(plan, spec, options.profile, { skipFinalBackup: options.skipFinalBackup }));
    return refuseUnapproved(spec, options.profile, 'destroy', io);
  }
  io.stdout(renderApplicationAwsPlatformDestroySummary(plan, spec, options.profile, { applying: true, skipFinalBackup: options.skipFinalBackup }));
  const deployment = await applyRuntime(dependencies)({ plan, spec, profile: options.profile, projectDirectory: projectDirectoryOf(options.module), report: (line) => io.stdout(`${line}\n`) });
  await deployment.destroy({ skipFinalBackup: options.skipFinalBackup, report: (line) => io.stdout(`${line}\n`) });
  io.stdout(`Destroyed the disposable tier of ${plan.application}; the retained tier and s3://${deployment.state.bucket}/${deployment.state.prefix} are kept.\n`);
  return 0;
}

/** Read-only inventory and verified recovery selection. Stdout is JSON; skipped backups go to stderr. */
export async function runApplicationAwsPlatformPostgresBackups(
  options: ApplicationAwsPlatformCommandOptions & { readonly generation?: number },
  io: ApplicationDeploymentCommandIo,
  dependencies: ApplicationAwsPlatformCommandDependencies = {},
): Promise<number> {
  const { spec, plan } = await compileSelectedPlatform(options);
  if (spec.approvedFirstApply !== true) return refuseUnapproved(spec, options.profile, 'postgres-backups', io);
  const deployment = await applyRuntime(dependencies)({ plan, spec, profile: options.profile, projectDirectory: projectDirectoryOf(options.module) });
  const catalog = await deployment.postgresBackups(options.generation, (line) => io.stderr(line));
  io.stdout(`${JSON.stringify(catalog)}\n`);
  return 0;
}

/**
 * `archimancy release-lease --profile <p>` for a platform application: releases
 * the local deployment lease of an apply or destroy whose process has exited,
 * for example one interrupted before it could release. It checks that the
 * holder ran on this host and is no longer running, records the release
 * beside the lease, and calls no cloud API. A running or unverifiable holder
 * is refused and its lease is left in place.
 */
export async function runApplicationAwsPlatformReleaseLease(options: ApplicationAwsPlatformCommandOptions, io: ApplicationDeploymentCommandIo, dependencies: ApplicationAwsPlatformCommandDependencies = {}): Promise<number> {
  const { spec, plan } = await compileSelectedPlatform(options);
  if (spec.approvedFirstApply !== true) return refuseUnapproved(spec, options.profile, 'release-lease', io);
  const deployment = await applyRuntime(dependencies)({ plan, spec, profile: options.profile, projectDirectory: projectDirectoryOf(options.module) });
  const released = await deployment.releaseExitedLease();
  io.stdout(released.status === 'free'
    ? `No deployment lease is held for ${plan.application}, profile ${options.profile}.\n`
    : `Released the deployment lease held by ${released.owner} (process ${released.holder.pid} on ${released.holder.host}, since ${released.acquiredAt}), which is no longer running. Recorded in ${released.record}.\n`);
  return 0;
}

/**
 * `archimancy status --profile <p>` for a platform application: what the
 * profile declares, then, once approved, whether the applied state in S3
 * matches the plan.
 */
export async function runApplicationAwsPlatformStatus(options: ApplicationAwsPlatformCommandOptions, io: ApplicationDeploymentCommandIo, dependencies: ApplicationAwsPlatformCommandDependencies = {}): Promise<number> {
  const { spec, plan } = await compileSelectedPlatform(options);
  const count = (tier: 'retained' | 'disposable') => plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier).length;
  io.stdout(`Platform ${plan.application}, profile ${options.profile}: declares ${count('retained')} retained and ${count('disposable')} disposable resources in account ${plan.accountId}, region ${plan.region}.\n`);
  if (spec.approvedFirstApply !== true) return refuseUnapproved(spec, options.profile, 'status (it reads the platform\'s Alchemy state)', io);
  const deployment = await applyRuntime(dependencies)({ plan, spec, profile: options.profile, projectDirectory: projectDirectoryOf(options.module) });
  const status = await deployment.status();
  if (!status) {
    io.stdout(`Not current: the platform is not applied, or its state in s3://${deployment.state.bucket}/${deployment.state.prefix} differs from this plan.\n`);
    return 3;
  }
  io.stdout(`Current: plan ${status.planDigest} is applied (state in s3://${deployment.state.bucket}/${deployment.state.prefix}).\n`);
  return 0;
}

export interface ApplicationAwsPlatformAccessOptions extends ApplicationAwsPlatformCommandOptions {
  readonly environment?: string;
  readonly localPort?: number;
  readonly products?: readonly string[];
}

/** Runs one local command; `capture` returns its standard output, otherwise it shares the terminal. */
export type ApplicationAwsPlatformAccessRunner = (command: readonly string[], options: { readonly capture: boolean }) => Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }>;

const runLocal: ApplicationAwsPlatformAccessRunner = async (command, { capture }) => {
  // static-import-exception: process spawning loads only for the access command.
  const { spawn } = await import('node:child_process');
  const [file, ...args] = command;
  if (!file) throw new Error('No command to run.');
  return new Promise((resolveRun, reject) => {
    const child = spawn(file, args, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ status: code ?? 1, stdout, stderr }));
  });
};

/**
 * `archimancy access --profile <p>` for a platform application: reaches a
 * non-prod environment's internal Gateway from this machine. It writes a
 * temporary kubeconfig for the cluster (IAM-authenticated through the
 * profile's AWS CLI profile), finds the internal Gateway's Envoy Service and
 * runs `kubectl port-forward` to its HTTPS listener on a local port (8443 by
 * default) until interrupted. It prints the one hosts-file line the person
 * adds themselves; it never edits the hosts file. The kubeconfig is removed
 * when it ends.
 */
export async function runApplicationAwsPlatformAccess(
  options: ApplicationAwsPlatformAccessOptions,
  io: ApplicationDeploymentCommandIo,
  dependencies: { readonly run?: ApplicationAwsPlatformAccessRunner } = {},
): Promise<number> {
  const { spec } = await compileSelectedPlatform(options);
  if (spec.approvedFirstApply !== true) return refuseUnapproved(spec, options.profile, 'access (it reaches the applied cluster)', io);
  const run = dependencies.run ?? runLocal;
  // static-import-exception: temporary files load only for the access command.
  const [{ mkdtemp, rm }, { tmpdir }] = await Promise.all([import('node:fs/promises'), import('node:os')]);
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-access-'));
  try {
    const access = applicationAwsPlatformInternalAccess(spec, {
      kubeconfig: join(directory, 'kubeconfig'),
      ...(options.environment ? { environment: options.environment } : {}),
      ...(options.localPort !== undefined ? { localPort: options.localPort } : {}),
      ...(options.products && options.products.length > 0 ? { products: options.products } : {}),
    });
    io.stdout([
      `Reaching ${access.environment} through the internal Gateway on local port ${access.localPort}.`,
      'Add this line to your hosts file once (this command does not edit it):',
      `  ${access.hostsLine}`,
      `Then open ${access.urls.join(' or ')}`,
      '',
    ].join('\n'));
    const configured = await run(access.kubeconfigCommand, { capture: true });
    if (configured.status !== 0) {
      io.stderr(`PLATFORM_ACCESS_KUBECONFIG_FAILED: ${configured.stderr.trim() || `aws exited ${configured.status}`}`);
      return 1;
    }
    const lookup = await run(access.serviceLookupCommand, { capture: true });
    if (lookup.status !== 0) {
      io.stderr(`PLATFORM_ACCESS_NO_GATEWAY: ${lookup.stderr.trim() || `kubectl exited ${lookup.status}`}`);
      return 1;
    }
    const forward = await run(access.portForwardCommand(lookup.stdout.trim()), { capture: false });
    return forward.status;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
