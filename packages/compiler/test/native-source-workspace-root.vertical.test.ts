import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applicationSourceWorkspaceRoot } from '../src/pipeline/entrypoint-handler-instrumentation.js';

it('uses the nearest source package boundary rather than entrypoint directory, outer workspace or cwd', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-source-package-')));
  try {
    await writeFile(join(root, 'package.json'), '{"name":"inert-workspace"}');
    const project = join(root, 'packages', 'inert-application');
    await mkdir(join(project, 'src', 'features'), { recursive: true });
    await writeFile(join(project, 'package.json'), '{"name":"inert-application"}');
    const entrypoint = join(project, 'src', 'features', 'application.ts');
    await writeFile(entrypoint, 'export const inert = 1;');
    expect(applicationSourceWorkspaceRoot(entrypoint)).toBe(project);
    const alias = join(root, 'application-alias'); await symlink(project, alias);
    expect(applicationSourceWorkspaceRoot(join(alias, 'src', 'features', 'application.ts'))).toBe(project);
    expect(() => applicationSourceWorkspaceRoot('src/features/application.ts')).toThrow('absolute source module');
  } finally { await rm(root, { recursive: true, force: true }); }
});
