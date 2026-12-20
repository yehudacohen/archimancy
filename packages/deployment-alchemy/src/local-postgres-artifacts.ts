import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { localPostgresBootstrapScript, localPostgresBootstrapScriptRole } from './local-postgres-bootstrap.js';
import { assertPrivateCredentialFile } from './local-postgres-resources.js';

/** @internal Secret-safe references; credentials are never returned to plan/state callers. */
export interface ApplicationLocalPostgresArtifacts {
  readonly credentialFile: string;
  readonly runtimeBootstrap: { readonly credentialFile: string; readonly scriptFile: string };
  /** The runtime role the database was created with, read from its bootstrap script. */
  readonly runtimeRole: string;
}

/** @internal Secret-safe source identity, never the credential value. */
export type ApplicationLocalPostgresCredentialSource =
  | Readonly<{ source: 'generated' }>
  | Readonly<{ source: 'environment'; reference: string }>;

export interface ApplicationLocalPostgresCredentialSources {
  readonly administrator: ApplicationLocalPostgresCredentialSource;
  readonly runtime: ApplicationLocalPostgresCredentialSource;
}

/** Check source availability before an execution lease or private-file effect. */
export function assertApplicationLocalPostgresCredentialSources(
  sources: ApplicationLocalPostgresCredentialSources,
): void {
  const references: string[] = [];
  const values: string[] = [];
  for (const source of [sources.administrator, sources.runtime]) {
    if (source.source === 'generated' && Object.keys(source).length === 1) continue;
    if (source.source !== 'environment' || Object.keys(source).length !== 2
      || typeof source.reference !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(source.reference)
      || !Object.hasOwn(process.env, source.reference)
      || !validCredential(process.env[source.reference])) {
      throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_UNAVAILABLE');
    }
    references.push(source.reference);
    values.push(process.env[source.reference] ?? '');
  }
  if (new Set(references).size !== references.length || new Set(values).size !== values.length) {
    throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_CONFLICT');
  }
}

function validCredential(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\r\n\0]/u.test(value);
}

function credential(source: ApplicationLocalPostgresCredentialSource): string {
  if (source.source === 'generated') return randomBytes(32).toString('hex');
  const value = process.env[source.reference];
  if (!validCredential(value)) throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_UNAVAILABLE');
  return value;
}

/**
 * @internal Explicit fresh credential creation, called by the authorized operation
 * boundary before resource application. Exclusive directory creation is the claim:
 * concurrent creators cannot overwrite one another. A partial failure remains for
 * explicit recovery; neither this function nor retained admission rotates secrets.
 */
export async function createApplicationLocalPostgresArtifacts(
  directory: string, runtimeRole: string, assertCurrent: () => Promise<void> = async () => {},
  sources: ApplicationLocalPostgresCredentialSources = { administrator: { source: 'generated' }, runtime: { source: 'generated' } },
): Promise<ApplicationLocalPostgresArtifacts> {
  try {
    assertPath(directory);
    const script = localPostgresBootstrapScript(runtimeRole);
    assertApplicationLocalPostgresCredentialSources(sources);
    const administrator = credential(sources.administrator);
    const runtime = credential(sources.runtime);
    if (administrator === runtime) throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_CONFLICT');
    await assertPrivateDirectory(dirname(directory));
    await assertCurrent();
    await mkdir(directory, { mode: 0o700 });
    await assertCurrent();
    const files = references(directory);
    await assertCurrent();
    await writeFile(files.credentialFile, administrator, { mode: 0o600, flag: 'wx' });
    await assertCurrent();
    await writeFile(files.runtimeBootstrap.credentialFile, runtime, { mode: 0o600, flag: 'wx' });
    await assertCurrent();
    await writeFile(files.runtimeBootstrap.scriptFile, script, { mode: 0o600, flag: 'wx' });
    await assertCurrent();
    return await readApplicationLocalPostgresArtifacts(directory);
  } catch {
    throw new Error('Native PostgreSQL artifact creation failed; preserve the directory and inspect its creation outcome before recovery.');
  }
}

/** @internal Admit retained files without creating, rewriting or returning credentials. */
export async function readApplicationLocalPostgresArtifacts(directory: string): Promise<ApplicationLocalPostgresArtifacts> {
  try {
    assertPath(directory);
    await assertPrivateDirectory(dirname(directory));
    await assertPrivateDirectory(directory);
    const files = references(directory);
    await Promise.all([files.credentialFile, files.runtimeBootstrap.credentialFile, files.runtimeBootstrap.scriptFile].map(assertPrivateCredentialFile));
    const runtimeRole = localPostgresBootstrapScriptRole(await readFile(files.runtimeBootstrap.scriptFile, 'utf8'));
    if (!runtimeRole) throw new Error('Bootstrap script migration required.');
    return { ...files, runtimeRole };
  } catch {
    throw new Error('Retained native PostgreSQL artifacts are incomplete, unsafe or require migration; credentials were not regenerated.');
  }
}

function references(directory: string): Omit<ApplicationLocalPostgresArtifacts, 'runtimeRole'> {
  return {
    credentialFile: join(directory, 'administrator-password'),
    runtimeBootstrap: {
      credentialFile: join(directory, 'runtime-password'),
      scriptFile: join(directory, 'runtime-bootstrap.sh'),
    },
  };
}

function assertPath(directory: string): void {
  if (!isAbsolute(directory) || /[\r\n\0:]/u.test(directory)) throw new Error('Invalid artifact directory.');
}

async function assertPrivateDirectory(directory: string): Promise<void> {
  const stat = await lstat(directory);
  const uid = process.getuid?.();
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700 || (uid !== undefined && stat.uid !== uid)) {
    throw new Error('Private owned directory required.');
  }
}
