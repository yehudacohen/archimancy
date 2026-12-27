import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { nativeRuntimeInstallation, nativeRuntimeInstallSelector } from '../src/bundling/native-runtime-installation.js';
import { inspectInstalledRuntimePackages } from '../src/bundling/native-runtime-package.js';
import { applyOwnedDependencyPatchHunks, parseOwnedDependencyPatch } from '../src/bundling/owned-dependency-patch-source.js';
import { ownedDependencyPatches, ownedDependencyPatchSupportedVersions } from '../src/bundling/owned-dependency-patches.js';

const sha512 = (value: string) => 'sha512-' + createHash('sha512').update(value).digest('base64');
const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex');

/** A consumer-shaped install: one locked registry package, optionally with its own patch entry. */
async function install(name: string, version: string, consumerPatch?: string) {
  const root = await mkdtemp(join(await workspaceScratchRoot(), 'native-runtime-owned-patch-'));
  const directory = join(root, 'node_modules', name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version }));
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-consumer', dependencies: { [name]: version },
    ...(consumerPatch ? { patchedDependencies: { [name + '@' + version]: 'patches/own.patch' } } : {}) }));
  if (consumerPatch) {
    await mkdir(join(root, 'patches'));
    await writeFile(join(root, 'patches/own.patch'), consumerPatch);
  }
  await writeFile(join(root, 'bun.lock'), JSON.stringify({ lockfileVersion: 1, packages: {
    [name]: [name + '@' + version, '', {}, sha512(name + version)] } }));
  const pkg = inspectInstalledRuntimePackages().containing(join(directory, 'index.js'));
  const selected = pkg && nativeRuntimeInstallSelector(join(root, 'application.ts')).select(pkg);
  if (!selected) {
    await rm(root, { recursive: true, force: true });
    throw new Error('Missing installed lock root');
  }
  try {
    return { root, plan: nativeRuntimeInstallation([selected]) };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

describe('Archimancy-owned dependency patches in the native runtime installation', () => {
  it('keeps the shipped postgres patches equal to the repository install patches', async () => {
    for (const version of ['3.4.9', '3.4.11', '3.4.12'] as const) {
      const repository = await readFile(new URL(`../../../patches/postgres@${version}.patch`, import.meta.url));
      expect(ownedDependencyPatches.get(`postgres@${version}`)?.equals(repository)).toBe(true);
    }
  });

  it.each(['3.4.9', '3.4.11', '3.4.12'] as const)('patches postgres@%s in a consumer install that declares no patch', async version => {
    const { root, plan } = await install('postgres', version);
    try {
      const owned = ownedDependencyPatches.get(`postgres@${version}`);
      if (!owned) throw new Error(`missing owned patch for postgres@${version}`);
      const file = 'patches/' + sha256(owned) + '.patch';
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toEqual({ [`postgres@${version}`]: file });
      expect(JSON.parse(plan?.lockfile ?? '{}').patchedDependencies).toEqual({ [`postgres@${version}`]: file });
      expect(plan?.files.find(entry => entry.file === file)?.bytes.equals(owned)).toBe(true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('leaves unrelated packages unpatched', async () => {
    const { root, plan } = await install('neutral-driver', '3.4.9');
    try {
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toBeUndefined();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['3.4.8', '3.4.10', '3.4.13'] as const)('fails closed when postgres@%s has no owned patch and no consumer patch', async version => {
    try {
      await install('postgres', version);
      expect.unreachable(`expected postgres@${version} to fail closed`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain('OWNED_DEPENDENCY_PATCH_VERSION_UNSUPPORTED');
      expect(message).toContain(`postgres@${version}`);
      expect(message).toContain('3.4.9, 3.4.11, 3.4.12');
    }
  });

  it('allows an unpatched postgres version when the consumer lock declares its own patch', async () => {
    const { root, plan } = await install('postgres', '3.4.13', 'consumer 3.4.13 patch\n');
    try {
      const file = 'patches/' + sha256(Buffer.from('consumer 3.4.13 patch\n')) + '.patch';
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toEqual({ 'postgres@3.4.13': file });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['3.4.9', '3.4.11', '3.4.12'] as const)('prefers a patch the consumer lock declares for postgres@%s', async version => {
    const { root, plan } = await install('postgres', version, 'consumer patch\n');
    try {
      const file = 'patches/' + sha256(Buffer.from('consumer patch\n')) + '.patch';
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toEqual({ [`postgres@${version}`]: file });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('restricts every workspace postgres declaration to versions covered by ownedDependencyPatches', async () => {
    const supported = ownedDependencyPatchSupportedVersions('postgres') ?? [];
    expect(supported.length).toBeGreaterThan(0);
    const expectedRange = supported.join(' || ');
    const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
    const packagesDir = join(repoRoot, 'packages');
    const entries = await readdir(packagesDir, { withFileTypes: true });
    const manifestPaths = [join(repoRoot, 'package.json')];
    for (const entry of entries) {
      if (entry.isDirectory()) manifestPaths.push(join(packagesDir, entry.name, 'package.json'));
    }
    const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
    let checked = 0;
    for (const manifestPath of manifestPaths) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      for (const section of sections) {
        const block = Reflect.get(parsed, section);
        if (!block || typeof block !== 'object') continue;
        const range = Reflect.get(block, 'postgres');
        if (range === undefined) continue;
        checked += 1;
        expect(range, `${manifestPath} ${section}.postgres`).toBe(expectedRange);
        const allowed = new Set(String(range).split('||').map(part => part.trim()));
        for (const version of supported) {
          expect(allowed.has(version), `${version} must be covered by ${String(range)}`).toBe(true);
        }
        for (const unpatched of ['3.4.7', '3.4.8', '3.4.10', '3.4.13', '3.5.0', '4.0.0']) {
          expect(allowed.has(unpatched), `${unpatched} must not be matched by ${String(range)}`).toBe(false);
        }
      }
    }
    expect(checked).toBe(12);
  });

  it('applies every owned postgres version patch strictly against real upstream package files', async () => {
    const supported = ownedDependencyPatchSupportedVersions('postgres') ?? [];
    expect(supported).toEqual(['3.4.9', '3.4.11', '3.4.12']);
    const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
    for (const version of supported) {
      const owned = ownedDependencyPatches.get(`postgres@${version}`);
      if (!owned) throw new Error(`missing owned patch for postgres@${version}`);
      const parsed = parseOwnedDependencyPatch(owned);
      expect(parsed.size).toBe(9);
      const packageDir = version === '3.4.9'
        ? join(repoRoot, 'node_modules', 'postgres')
        : join(repoRoot, 'node_modules', `postgres-pristine-${version.replaceAll('.', '-')}`);
      const manifest: unknown = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
      expect(manifest && typeof manifest === 'object' ? Reflect.get(manifest, 'version') : undefined).toBe(version);
      let hunkCount = 0;
      for (const [relativeFile, hunks] of parsed) {
        hunkCount += hunks.length;
        const raw = await readFile(join(packageDir, relativeFile), 'utf8');
        let pristine = raw;
        if (version === '3.4.9') {
          // The workspace installs postgres@3.4.9 with Bun's patch already applied;
          // reverse strictly so we verify every hunk forward against pristine bytes.
          const reversed = applyOwnedDependencyPatchHunks(raw, hunks, true);
          expect(reversed, `reverse patch failed for postgres@${version} (${relativeFile})`).toBeDefined();
          pristine = reversed ?? '';
        } else {
          // Aliased devDependencies must be untouched upstream published tarballs.
          expect(raw, `expected pristine upstream bytes for postgres@${version} (${relativeFile})`).not.toContain('archimancyQueryCodecs');
        }
        const patched = applyOwnedDependencyPatchHunks(pristine, hunks);
        expect(patched, `forward patch failed for postgres@${version} (${relativeFile})`).toBeDefined();
        expect(patched).not.toBe(pristine);
        expect(applyOwnedDependencyPatchHunks(patched ?? '', hunks, true), `round-trip reverse failed for postgres@${version} (${relativeFile})`).toBe(pristine);
      }
      expect(hunkCount).toBe(66);
    }
  });
});
