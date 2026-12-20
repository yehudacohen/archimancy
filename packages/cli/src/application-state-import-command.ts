import { basename, dirname, resolve } from 'node:path';
import { applicationAwsS3RemoteStateForProfile, importApplicationAlchemyState } from '@archimancy/deployment-alchemy';
import { resolveApplicationProjectRoot } from './application-build-package.js';
import type { ApplicationDeployStateOptions, ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';

export interface ApplicationStateImportOptions {
  readonly state: ApplicationDeployStateOptions;
  /** Local state root; defaults to the project's `.archimancy/state/alchemy`. */
  readonly from?: string;
  readonly stack?: string;
  readonly dryRun?: boolean;
  readonly overwrite?: boolean;
}

/** Copies a local Alchemy state root into shared S3 state; see {@link importApplicationAlchemyState}. */
export async function runApplicationStateImport(options: ApplicationStateImportOptions, io: ApplicationDeploymentCommandIo): Promise<number> {
  const { state } = options;
  if (!state.awsProfile || !state.region) {
    io.stderr('STATE_AUTHORITY_MISSING: state import needs --aws-profile and --region. Nothing was changed.');
    return 1;
  }
  const source = options.from ?? resolve(await resolveApplicationProjectRoot(resolve(io.cwd, 'package.json')), '.archimancy', 'state', 'alchemy');
  const eksProductsSource = basename(source) === 'alchemy' ? resolve(dirname(source), 'eks-products') : undefined;
  const remote = applicationAwsS3RemoteStateForProfile({
    bucket: state.bucket,
    prefix: state.prefix,
    awsProfile: state.awsProfile,
    region: state.region,
    ...(state.accountId ? { accountId: state.accountId } : {}),
    ...(state.breakLock ? { breakLock: { owner: state.breakLock } } : {}),
    report: (line) => io.stdout(line),
  });
  const report = await importApplicationAlchemyState({
    source,
    ...(eksProductsSource ? { eksProductsSource } : {}),
    destination: remote.storage,
    leaseProvider: remote.leaseProvider,
    ...(options.dryRun ? { dryRun: true } : {}),
    ...(options.overwrite ? { overwrite: true } : {}),
    ...(options.stack ? { stack: options.stack } : {}),
  });
  for (const entry of report.entries) io.stdout(`${entry.action.padEnd(9)} ${entry.sha256.slice(0, 19)} ${String(entry.bytes).padStart(7)}  ${entry.path}`);
  io.stdout(report.dryRun
    ? `Dry run: ${report.entries.length - report.unchanged} of ${report.entries.length} file(s) would be written to ${remote.description}; nothing was changed. The local copy is never deleted.`
    : `Imported into ${remote.description}: ${report.written} written, ${report.unchanged} already identical. The local copy was left in place.`);
  return 0;
}
