import { createHash } from 'node:crypto';
import { lstat, mkdir, opendir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type LocalApplicationWebBuildDeclaration, snapshotLocalApplicationWebBuild } from '@archimancy/deployment-contract';
import { isProtectedApplicationBuildInputPath } from '../bundling/application-build-input-observation.js';
import { withPrivateArtifactCacheWriter } from '../bundling/artifact-byte-cache-store.js';
import { readApplicationDiscoveryInputBytes } from '../pipeline/application-discovery-inputs.js';
import { applicationSourceWorkspaceRoot } from '../pipeline/entrypoint-handler-instrumentation.js';

const invalid = () => new Error('ARCHIMANCY_BUILD_INPUT_INVALID');
const digest = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const protectedPath = (path: string) => isProtectedApplicationBuildInputPath(path)
  || path.split('/').some(segment => ['.git', 'node_modules', '.archimancy', '.output', '.cohort', 'secrets.env'].includes(segment));
const descriptor = (value: unknown, name: string): unknown =>
  value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, name)?.value : undefined;

/** Vite and TanStack have shared generated source in the checkout. Serialize
 * declarations that use that exact checkout, including different profiles. */
export async function withDeclaredLocalWebBuildWorkspace<T>(
  workspace: string, signal: AbortSignal, build: () => Promise<T>,
): Promise<T> {
  const generated = join(workspace, '.archimancy');
  const directory = join(generated, 'local-web-build');
  const owner = process.geteuid?.() ?? process.getuid?.();
  for (const path of [generated, directory]) {
    await mkdir(path, { mode: 0o700 }).catch((cause: unknown) => {
      if (descriptor(cause, 'code') !== 'EEXIST') throw cause;
    });
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== owner || (info.mode & 0o022) !== 0 || await realpath(path) !== path) throw invalid();
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1_800_000)]);
  while (!deadline.aborted) {
    let entered = false;
    let retain = false;
    try {
      return await withPrivateArtifactCacheWriter(directory, async () => {
        entered = true;
        try { return await build(); }
        catch (cause) {
          retain = descriptor(cause, 'code') === 'ARCHIMANCY_BUILD_RETIREMENT_UNCONFIRMED';
          throw cause;
        }
      }, () => retain);
    } catch (cause) {
      if (entered || descriptor(cause, 'code') !== 'EEXIST') throw cause;
      await delay(250, undefined, { signal: deadline }).catch(() => {});
    }
  }
  throw new Error('ARCHIMANCY_BUILD_FAILED');
}

export interface DeclaredLocalApplicationWebBuild {
  /** Physical proof coordinates, excluded from the cross-root key. */
  readonly workspace: string;
  readonly declaration: LocalApplicationWebBuildDeclaration;
  readonly inputs: readonly { readonly id: string; readonly fingerprint: string; readonly dependencies: readonly string[] }[];
}

/** Read just the source-owned selection for a preliminary compile. The Local
 * issuer reads and verifies its full build inputs before running it. */
export async function selectDeclaredLocalApplicationWebBuild(entrypoint: string, profile: string) {
  const workspace = applicationSourceWorkspaceRoot(entrypoint);
  const manifest = await readApplicationDiscoveryInputBytes(join(workspace, 'package.json'), 1024 ** 2);
  if (!manifest) throw invalid();
  const project: unknown = JSON.parse(manifest.toString('utf8'));
  const metadata = descriptor(descriptor(project, 'archimancy'), 'builds');
  const web = descriptor(metadata, 'web');
  if (web === undefined) return undefined;
  const declaration = snapshotLocalApplicationWebBuild(web);
  if (declaration.profiles && !declaration.profiles.includes(profile)) return undefined;
  const command = descriptor(descriptor(project, 'scripts'), declaration.script);
  if (typeof command !== 'string' || !command.trim()) throw invalid();
  return { workspace, manifest, declaration };
}

/** Verify the exact current declaration, maintained package script and source
 * tree. The workspace and toolchain are observed by the owning Local compiler. */
export async function readDeclaredLocalApplicationWebBuild(entrypoint: string, profile: string): Promise<DeclaredLocalApplicationWebBuild | undefined> {
  const selected = await selectDeclaredLocalApplicationWebBuild(entrypoint, profile);
  if (!selected) return undefined;
  const { workspace, manifest, declaration } = selected;

  const files = new Map<string, string>([['package.json', digest(manifest)]]);
  let remainingBytes = 512 * 1024 ** 2 - manifest.byteLength;
  let visited = 0;
  async function check(path: string, depth = 0): Promise<void> {
    const name = relative(workspace, path);
    if (!name || protectedPath(name) || depth > 24 || ++visited > 16_384 || await realpath(path) !== path) throw invalid();
    if (files.has(name)) return;
    const info = await lstat(path);
    if (info.isDirectory()) {
      for await (const entry of await opendir(path)) await check(join(path, entry.name), depth + 1);
      return;
    }
    const bytes = await readApplicationDiscoveryInputBytes(path, Math.min(remainingBytes, 32 * 1024 ** 2));
    if (!bytes) throw invalid();
    remainingBytes -= bytes.byteLength;
    files.set(name, digest(bytes));
  }
  for (const coordinate of declaration.inputs) await check(resolve(workspace, coordinate));
  for (let current = workspace; dirname(current) !== current; current = dirname(current)) {
    const path = join(current, 'bun.lock');
    const lock = await readApplicationDiscoveryInputBytes(path, 16 * 1024 ** 2).catch((cause: unknown) => {
      if (descriptor(cause, 'code') === 'ENOENT') return null;
      throw cause;
    });
    if (lock === null) continue;
    if (!lock) throw invalid();
    files.set(`lock:${relative(workspace, path)}`, digest(lock));
    return {
      workspace, declaration,
      inputs: [...files].sort(([a], [b]) => a.localeCompare(b)).map(([id, fingerprint]) => ({ id, fingerprint, dependencies: [] })),
    };
  }
  throw invalid();
}
