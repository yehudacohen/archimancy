import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { runCli } from '../../cli/src/cli-implementation.js';
import { withLocalCompiledGenerationCacheDirectory } from '../../compiler/src/pipeline/local-compiled-generation-cache.js';
import { STARTER_TEMPLATE_CATALOG, scaffoldStarterTemplate } from '../src/index.js';

const repository = resolve(import.meta.dirname, '../../..');

/** Workspace package directories by package name. */
async function workspacePackages(): Promise<ReadonlyMap<string, string>> {
  const packages = new Map<string, string>();
  for (const entry of await readdir(join(repository, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = JSON.parse(await readFile(join(repository, 'packages', entry.name, 'package.json'), 'utf8'));
      if (typeof manifest.name === 'string') packages.set(manifest.name, join(repository, 'packages', entry.name));
    } catch {
      // Not a package.
    }
  }
  return packages;
}

/** Installs the generated project's declared dependencies as links: framework packages to the workspace,
 * everything else to the repository's installed copy. */
async function linkDependencies(project: string): Promise<void> {
  const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  const packages = await workspacePackages();
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const target = packages.get(name) ?? join(repository, 'node_modules', name);
    const link = join(project, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(relative(dirname(link), target), link);
  }
}

/** Type errors in the generated files, checked against the framework sources. */
function generatedTypeErrors(project: string, files: readonly string[]): string[] {
  const config = ts.readConfigFile(join(repository, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repository);
  const roots = files.filter(file => /\.tsx?$/u.test(file)).map(file => join(project, file));
  const program = ts.createProgram(roots, {
    ...Object.fromEntries(Object.entries(parsed.options).filter(([option]) => option !== 'rootDir')),
    noEmit: true,
  });
  return ts.getPreEmitDiagnostics(program)
    .filter(diagnostic => diagnostic.file && diagnostic.file.fileName.startsWith(project)
      && !diagnostic.file.fileName.includes('/node_modules/'))
    .map(diagnostic => `${relative(project, diagnostic.file?.fileName ?? '')}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
}

it.each(STARTER_TEMPLATE_CATALOG.map(starter => starter.id))(
  'generates the %s starter, which typechecks and compiles for the Local runtime',
  async (template) => {
    const cache = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-starter-cache-')));
    // Inside the repository, so the compiler resolves its own installed closure as it does in a user's install.
    const project = await realpath(await mkdtemp(join(repository, 'packages/create-archimancy/test/.starter-')));
    try {
      const result = await scaffoldStarterTemplate({ targetDirectory: project, template, projectName: 'neutral-starter' });
      await linkDependencies(project);
      expect(generatedTypeErrors(project, result.files)).toEqual([]);

      const stdout: string[] = [], stderr: string[] = [];
      const status = await withLocalCompiledGenerationCacheDirectory(join(cache, 'cache'), () => runCli(
        ['dev', '--admit-only', '--profile', 'local', '--no-portal'],
        { cwd: project, stdout: line => stdout.push(line), stderr: line => stderr.push(line) },
      ));
      expect(stderr).toEqual([]);
      expect({ status, report: JSON.parse(stdout.at(-1) ?? 'null') }).toMatchObject({
        status: 0,
        report: { ok: true, phase: 'ready' },
      });
    } finally {
      await rm(project, { recursive: true, force: true });
      await rm(cache, { recursive: true, force: true });
    }
  },
  300_000,
);
