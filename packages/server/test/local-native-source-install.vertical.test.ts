import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationSourceWorkspaceRoot } from '@archimancy/compiler';
import { expect, it } from 'vitest';
import { installApiLocalNativeSourceRevision } from '../src/local-native-operation-api.js';
import { captureLocalNativeSourceRevision } from '../src/local-native-source-revision.js';

it('installs a frozen candidate beside the serving checkout without changing the serving dependency', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-local-source-install-')));
  const bunExecutable = process.env.BUN_EXECUTABLE ?? execFileSync('which', ['bun'], { encoding: 'utf8' }).trim();
  const serving = join(root, 'serving'), candidate = join(root, 'candidate');
  const entrypoint = 'app.mjs';
  const name = 'neutral-side-install-dependency';
  const installedModule = join('node_modules', name, 'index.mjs');
  const request = { preparedEntrypoint: join(candidate, entrypoint), servingEntrypoint: join(serving, entrypoint), bunExecutable };

  try {
    for (const [workspace, version] of [[serving, '1.0.0'], [candidate, '2.0.0']] as const) {
      const dependencyName = `dependency-${version}`;
      const dependency = join(workspace, dependencyName);
      await mkdir(dependency, { recursive: true });
      await writeFile(join(workspace, entrypoint), `export { value } from '${name}';`);
      await writeFile(join(workspace, 'package.json'), JSON.stringify({
        name: 'neutral-local-source-install', dependencies: { [name]: `file:./${dependencyName}` },
      }));
      await writeFile(join(dependency, 'package.json'), JSON.stringify({
        name, version, type: 'module', exports: './index.mjs',
      }));
      await writeFile(join(dependency, 'index.mjs'), `export const value = '${version}';`);
      const lockProducer = workspace === candidate ? join(root, 'lock-producer') : workspace;
      if (workspace === candidate) await cp(workspace, lockProducer, { recursive: true });
      execFileSync(bunExecutable, ['--no-env-file', 'install'], {
        cwd: lockProducer, stdio: 'ignore',
      });
      if (workspace === candidate) await cp(join(lockProducer, 'bun.lock'), join(workspace, 'bun.lock'));
    }
    const lock = await readFile(join(candidate, 'bun.lock'));
    expect(await readFile(join(serving, 'bun.lock'))).not.toEqual(lock);
    await expect(captureLocalNativeSourceRevision(request.preparedEntrypoint, applicationSourceWorkspaceRoot))
      .rejects.toThrow('PREPARED_SOURCE_INVALID');
    await expect(installApiLocalNativeSourceRevision({ ...request, preparedEntrypoint: request.servingEntrypoint }))
      .rejects.toThrow('PREPARED_SOURCE_INVALID');

    const prepared = await installApiLocalNativeSourceRevision(request);
    expect(prepared).toEqual({ preparedEntrypoint: request.preparedEntrypoint });
    expect(await readFile(join(candidate, 'bun.lock'))).toEqual(lock);
    expect(await readFile(join(serving, installedModule), 'utf8')).toContain('1.0.0');
    expect(await readFile(join(candidate, installedModule), 'utf8')).toContain('2.0.0');
    await expect(installApiLocalNativeSourceRevision(request)).rejects.toThrow('PREPARED_SOURCE_INSTALL_FAILED');

    const incompatible = join(root, 'wrong-lock');
    await mkdir(incompatible);
    await writeFile(join(incompatible, entrypoint), 'export {};');
    await writeFile(join(incompatible, 'package.json'), JSON.stringify({
      name: 'wrong-lock', dependencies: { [name]: 'file:./not-in-lock' },
    }));
    await writeFile(join(incompatible, 'bun.lock'), lock);
    await expect(installApiLocalNativeSourceRevision({ ...request, preparedEntrypoint: join(incompatible, entrypoint) }))
      .rejects.toThrow('PREPARED_SOURCE_INSTALL_FAILED');
    expect(await readFile(join(serving, installedModule), 'utf8')).toContain('1.0.0');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
