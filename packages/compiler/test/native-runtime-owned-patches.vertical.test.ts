import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { nativeRuntimeInstallation, nativeRuntimeInstallSelector } from '../src/bundling/native-runtime-installation.js';
import { inspectInstalledRuntimePackages } from '../src/bundling/native-runtime-package.js';
import { ownedDependencyPatches } from '../src/bundling/owned-dependency-patches.js';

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
  if (!selected) throw new Error('Missing installed lock root');
  return { root, plan: nativeRuntimeInstallation([selected]) };
}

describe('Archimancy-owned dependency patches in the native runtime installation', () => {
  it('keeps the shipped postgres patch equal to the repository install patch', async () => {
    const repository = await readFile(new URL('../../../patches/postgres@3.4.9.patch', import.meta.url));
    expect(ownedDependencyPatches.get('postgres@3.4.9')?.equals(repository)).toBe(true);
  });

  it('patches the driver in a consumer install that declares no patch', async () => {
    const { root, plan } = await install('postgres', '3.4.9');
    try {
      const owned = ownedDependencyPatches.get('postgres@3.4.9');
      if (!owned) throw new Error('missing owned patch');
      const file = 'patches/' + sha256(owned) + '.patch';
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toEqual({ 'postgres@3.4.9': file });
      expect(JSON.parse(plan?.lockfile ?? '{}').patchedDependencies).toEqual({ 'postgres@3.4.9': file });
      expect(plan?.files.find(entry => entry.file === file)?.bytes.equals(owned)).toBe(true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('leaves other packages and other driver versions unpatched', async () => {
    for (const [name, version] of [['postgres', '3.4.8'], ['neutral-driver', '3.4.9']] as const) {
      const { root, plan } = await install(name, version);
      try {
        expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toBeUndefined();
      } finally { await rm(root, { recursive: true, force: true }); }
    }
  });

  it('prefers a patch the consumer lock declares for the same version', async () => {
    const { root, plan } = await install('postgres', '3.4.9', 'consumer patch\n');
    try {
      const file = 'patches/' + sha256(Buffer.from('consumer patch\n')) + '.patch';
      expect(JSON.parse(plan?.manifest ?? '{}').patchedDependencies).toEqual({ 'postgres@3.4.9': file });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
