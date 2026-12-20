// typecast-file-boundary: package.json and process environment values are validated before becoming CLI defaults.
import { access, readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { DeploymentJsonObject } from '@archimancy/deployment-contract';
import { parse as parseYaml } from 'yaml';

export interface ApplicationProjectConfiguration {
  readonly entrypoint?: string;
  /** A platform definition module (`archimancy.awsPlatformDefinition/v1alpha1`); profiles select its specs. */
  readonly platform?: string;
  /** A product definition module (`archimancy.eksProductDefinition/v1alpha1`): its profiles deploy onto a shared platform. */
  readonly product?: string;
  readonly compositionName?: string;
  readonly instance?: string;
  readonly context?: string;
  readonly outDir?: string;
  /** Committed reviewed workload sizing file (`archimancy.workloadSizing/v1alpha1`), defaults to `archimancy.sizing.json`. */
  readonly sizing?: string;
  /** Alchemy state in S3, shared by every host that applies this application: the bucket (for example the platform's artifacts bucket). */
  readonly stateBucket?: string;
  /** The key prefix of this application's state, one per product and environment, for example `alchemy-state/<product>/<environment>`. */
  readonly statePrefix?: string;
}

export async function readApplicationProjectConfiguration(
  cwd: string,
): Promise<ApplicationProjectConfiguration> {
  const packageRoot = await findPackageRoot(cwd);
  if (!packageRoot) return {};
  const path = resolve(packageRoot, 'package.json');
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(path, 'utf8'));
  } catch (cause) {
    throw new Error(
      `Application package manifest ${path} is invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Application package manifest ${path} must contain an object.`);
  }
  const candidate = Reflect.get(manifest, 'archimancy');
  if (candidate === undefined) return {};
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error(`Application package manifest ${path} archimancy configuration must contain an object.`);
  }
  return {
    ...optionalProjectPath(candidate, 'entrypoint', path),
    ...optionalProjectPath(candidate, 'platform', path),
    ...optionalProjectPath(candidate, 'product', path),
    ...optionalProjectPath(candidate, 'instance', path),
    ...optionalProjectPath(candidate, 'outDir', path),
    ...optionalProjectPath(candidate, 'sizing', path),
    ...optionalProjectString(candidate, 'compositionName', path),
    ...optionalProjectString(candidate, 'context', path),
    ...optionalProjectString(candidate, 'stateBucket', path),
    ...optionalProjectString(candidate, 'statePrefix', path),
  };
}

export async function resolveApplicationEntrypoint(
  explicit: string | undefined,
  configuration: ApplicationProjectConfiguration,
  cwd: string = process.cwd(),
): Promise<string> {
  const value = explicit ?? configuration.entrypoint;
  if (!value?.trim()) {
    throw new Error(
      'No application entrypoint was provided. Pass <entrypoint> or declare package.json archimancy.entrypoint.',
    );
  }
  return applicationEntrypointWithSatellites(value, cwd);
}

/** Cheap filesystem gate so applications without `satellites/<name>/satellite.ts` never load the satellite compiler. */
export async function hasApplicationSatellites(entrypoint: string, cwd: string = process.cwd()): Promise<boolean> {
  const absoluteEntrypoint = resolve(cwd, entrypoint);
  const packageRoot = await findPackageRoot(dirname(absoluteEntrypoint));
  if (!packageRoot) return false;
  const satellitesDir = resolve(packageRoot, 'satellites');
  const entries = await readdir(satellitesDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (await access(resolve(satellitesDir, entry.name, 'satellite.ts')).then(() => true).catch(() => false)) {
      return true;
    }
  }
  return false;
}

/**
 * A hub with satellites (`satellites/<name>/satellite.ts`) compiles from a
 * generated entry: the prelude that binds relayed contracts, then the hub's
 * own entry, then the satellite releases and their generated roles (design 01,
 * 3.3). Without satellites, the entry is unchanged.
 */
async function applicationEntrypointWithSatellites(entrypoint: string, cwd: string): Promise<string> {
  if (!(await hasApplicationSatellites(entrypoint, cwd))) return entrypoint;
  // static-import-exception: only hubs with satellites load the satellite compiler.
  const { ApplicationSatelliteBuildError, prepareApplicationSatellites } = await import('@archimancy/compiler/satellites');
  const prepared = prepareApplicationSatellites({ entrypoint: resolve(cwd, entrypoint) });
  if (!prepared.ok) throw new ApplicationSatelliteBuildError(prepared.diagnostics);
  return prepared.manifests.length > 0 ? prepared.entrypoint : entrypoint;
}

/** Optional project instance supplies the fallback Local profile. */
export async function configuredInstallationSpec(instancePath: string | undefined): Promise<DeploymentJsonObject | undefined> {
  if (!instancePath || !await access(instancePath).then(() => true).catch(() => false)) return undefined;
  const candidate = parseYaml(await readFile(instancePath, 'utf8')) as unknown;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined;
  const spec = Reflect.get(candidate, 'spec');
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return undefined;
  return spec as DeploymentJsonObject;
}

export function resolveApplicationContext(
  explicit: string | undefined,
  configuration: ApplicationProjectConfiguration,
): string {
  // @environment user ARCHIMANCY_CONTEXT: Kubernetes context for `plan`, `deploy`, `status`, `destroy`, `doctor` and
  //   `size` when `--context` is not passed. It takes precedence over `archimancy.context` in `package.json`; the CLI
  //   never uses the current kubeconfig context on its own.
  const value = explicit ?? process.env.ARCHIMANCY_CONTEXT ?? configuration.context;
  if (!value?.trim()) {
    throw new Error(
      'No Kubernetes context was provided. Pass --context, set ARCHIMANCY_CONTEXT, or declare package.json archimancy.context. The ambient current context is never used implicitly.',
    );
  }
  return value;
}

async function findPackageRoot(start: string): Promise<string | undefined> {
  let current = resolve(start);
  while (true) {
    if (await access(resolve(current, 'package.json')).then(() => true).catch(() => false)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function optionalProjectPath(
  value: object,
  key: 'entrypoint' | 'platform' | 'product' | 'instance' | 'outDir' | 'sizing',
  manifestPath: string,
): Readonly<Record<string, string>> {
  const candidate = Reflect.get(value, key);
  if (candidate === undefined) return {};
  if (typeof candidate !== 'string' || !candidate.trim() || candidate.startsWith('/')) {
    throw new Error(
      `Application package manifest ${manifestPath} archimancy.${key} must be a non-empty project-relative path.`,
    );
  }
  return { [key]: candidate };
}

function optionalProjectString(
  value: object,
  key: 'compositionName' | 'context' | 'stateBucket' | 'statePrefix',
  manifestPath: string,
): Readonly<Record<string, string>> {
  const candidate = Reflect.get(value, key);
  if (candidate === undefined) return {};
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new Error(
      `Application package manifest ${manifestPath} archimancy.${key} must be a non-empty string.`,
    );
  }
  return { [key]: candidate };
}
