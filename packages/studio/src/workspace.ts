import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

export type StudioWorkspaceRepoKind =
  | 'archimancy'
  | 'service'
  | 'library'
  | 'design-system';

export interface StudioWorkspaceRepoInput {
  readonly id: string;
  readonly name?: string;
  readonly path: string;
  readonly kind: StudioWorkspaceRepoKind;
  readonly language?: string;
  readonly defaultSelected?: boolean;
  readonly devUrl?: string;
  readonly description?: string;
}

export interface StudioWorkspaceRepo {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly resolvedPath: string;
  readonly kind: StudioWorkspaceRepoKind;
  readonly language: string;
  readonly defaultSelected: boolean;
  readonly devUrl?: string;
  readonly description?: string;
}

export interface DefineStudioWorkspaceConfig {
  readonly name: string;
  readonly rootDir?: string;
  readonly primaryRepoId?: string;
  readonly repos: readonly StudioWorkspaceRepoInput[];
}

export interface StudioWorkspaceManifest {
  readonly apiVersion: 'archimancy.studioWorkspace/v1alpha1';
  readonly name: string;
  readonly rootDir: string;
  readonly primaryRepoId: string;
  readonly repos: readonly StudioWorkspaceRepo[];
}

const repoIdPattern = /^[a-z0-9][a-z0-9._-]{0,62}$/u;
const validKinds = new Set<StudioWorkspaceRepoKind>([
  'archimancy',
  'service',
  'library',
  'design-system',
]);

function assertRepoId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !repoIdPattern.test(value)) {
    throw new TypeError(`${label} must match ${repoIdPattern.source}, got ${JSON.stringify(value)}.`);
  }
  return value;
}

function assertSafePath(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || /[\0\r\n]/u.test(value)) {
    throw new TypeError(`${label} must be a non-empty filesystem path.`);
  }
  return value.trim();
}

function assertOptionalDevUrl(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{2,5})?(?:\/.*)?$/u.test(value)) {
    throw new TypeError(`${label} must be a loopback http://127.0.0.1 or http://localhost URL, got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * Defines a polyglot multi-repository Studio workspace manifest connecting both
 * Archimancy applications and non-Archimancy repositories (Python/Go services,
 * shared SDKs, or design systems) selectable in the persistent Agent Thread composer.
 */
export function defineStudioWorkspace(
  config: DefineStudioWorkspaceConfig,
): StudioWorkspaceManifest {
  if (typeof config.name !== 'string' || config.name.trim().length === 0) {
    throw new TypeError('Studio workspace name must be a non-empty string.');
  }
  if (!Array.isArray(config.repos) || config.repos.length === 0) {
    throw new TypeError('Studio workspace requires at least one repository entry.');
  }
  const rootDir = resolve(config.rootDir ?? process.cwd());
  const seenIds = new Set<string>();
  const repos: StudioWorkspaceRepo[] = [];

  for (const repo of config.repos) {
    const id = assertRepoId(repo.id, 'Studio workspace repo id');
    if (seenIds.has(id)) {
      throw new Error(`STUDIO_WORKSPACE_DUPLICATE_REPO: repository "${id}" is declared more than once.`);
    }
    seenIds.add(id);
    if (!validKinds.has(repo.kind)) {
      throw new TypeError(`Studio workspace repo "${id}" has unsupported kind ${JSON.stringify(repo.kind)}.`);
    }
    const rawPath = assertSafePath(repo.path, `Studio workspace repo "${id}" path`);
    const resolvedPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(rootDir, rawPath);
    const devUrl = assertOptionalDevUrl(repo.devUrl, `Studio workspace repo "${id}" devUrl`);
    const name = typeof repo.name === 'string' && repo.name.trim().length > 0 ? repo.name.trim() : id;
    const language = typeof repo.language === 'string' && repo.language.trim().length > 0
      ? repo.language.trim()
      : repo.kind === 'archimancy'
        ? 'typescript'
        : 'unknown';

    repos.push(Object.freeze({
      id,
      name,
      path: rawPath,
      resolvedPath,
      kind: repo.kind,
      language,
      defaultSelected: repo.defaultSelected ?? true,
      ...(devUrl !== undefined ? { devUrl } : {}),
      ...(repo.description !== undefined ? { description: repo.description } : {}),
    }));
  }

  const primaryRepoId = config.primaryRepoId
    ?? repos.find((repo) => repo.kind === 'archimancy')?.id
    ?? repos[0]?.id;
  if (!primaryRepoId || !seenIds.has(primaryRepoId)) {
    throw new Error(`STUDIO_WORKSPACE_PRIMARY_UNKNOWN: primaryRepoId ${JSON.stringify(config.primaryRepoId)} is absent from repos.`);
  }

  return Object.freeze({
    apiVersion: 'archimancy.studioWorkspace/v1alpha1' as const,
    name: config.name.trim(),
    rootDir,
    primaryRepoId,
    repos: Object.freeze(repos),
  });
}

/** Loads and validates a `studio.workspace.json` file from disk. */
export async function readStudioWorkspace(filePath: string): Promise<StudioWorkspaceManifest> {
  const absolutePath = resolve(filePath);
  const raw: unknown = JSON.parse(await readFile(absolutePath, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`Invalid studio.workspace.json at ${absolutePath}: expected a JSON object.`);
  }
  const name = Reflect.get(raw, 'name');
  const repos = Reflect.get(raw, 'repos');
  const primaryRepoId = Reflect.get(raw, 'primaryRepoId');
  if (typeof name !== 'string' || !Array.isArray(repos)) {
    throw new TypeError(`Invalid studio.workspace.json at ${absolutePath}: requires "name" and "repos".`);
  }
  return defineStudioWorkspace({
    name,
    rootDir: dirname(absolutePath),
    ...(typeof primaryRepoId === 'string' ? { primaryRepoId } : {}),
    // typecast: each repo entry is strictly validated field-by-field inside defineStudioWorkspace.
    repos: repos as readonly StudioWorkspaceRepoInput[],
  });
}

/** Resolves the selected repository list for an Agent Thread turn, defaulting to `defaultSelected` repos. */
export function resolveStudioWorkspaceSelection(
  workspace: StudioWorkspaceManifest,
  selectedRepoIds?: readonly string[],
): readonly StudioWorkspaceRepo[] {
  if (!selectedRepoIds || selectedRepoIds.length === 0) {
    const defaults = workspace.repos.filter((repo) => repo.defaultSelected);
    return Object.freeze(defaults.length > 0 ? defaults : workspace.repos.slice(0, 1));
  }
  const byId = new Map(workspace.repos.map((repo) => [repo.id, repo]));
  const selected: StudioWorkspaceRepo[] = [];
  const seen = new Set<string>();
  for (const id of selectedRepoIds) {
    if (seen.has(id)) continue;
    const repo = byId.get(id);
    if (!repo) {
      throw new Error(`STUDIO_WORKSPACE_REPO_UNKNOWN: repository "${id}" is not registered in workspace "${workspace.name}".`);
    }
    seen.add(id);
    selected.push(repo);
  }
  return Object.freeze(selected);
}
