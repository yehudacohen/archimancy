// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { assertLocalQueryMemberOutputs, localQueryCallbackModuleName, localQueryMemberExportName, localQueryMemberLauncher, localQueryMemberOutput, localQueryMemberSource, localQueryMemberStartup } from '../src/application-reactive/local-query-members.js';
import { linkLocalQueryMembers, prepareLocalQueryMemberLink } from '../src/application-reactive/local-query-member-link.js';
import { build } from '../src/bundling/compiler-esbuild-api.js';
import { generatedReactiveDependencies } from '../src/node-module-resolution.js';

it('loads 75 named query entries with the gateway’s shared module identity', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-member-entries-'));
  try {
    const gateway = join(root, 'gateway'), entrypoint = join(gateway, 'gateway.generated.ts');
    const queries = Array.from({ length: 75 }, (_, index) => ({ id: `query.neutral-${index}` }));
    const members = queries.map(({ id }) => localQueryCallbackModuleName(id));
    const names = members.map(localQueryMemberExportName);
    await mkdir(gateway);
    await writeFile(join(gateway, 'shared.ts'), 'export const shared = {};');
    await Promise.all(members.map(async (member, index) => {
      await writeFile(join(gateway, `lazy-${index}.ts`), `export const index = ${index};`);
      await writeFile(join(gateway, member + '.generated.ts'),
        `import { shared } from './shared'; export const callback = async (context: unknown) => ({ shared, context, index: (await import('./lazy-${index}')).index }); export const memberArtifactId = 'neutral-${index}'; export const memberBindings = [];`);
    }));
    await writeFile(join(gateway, 'members.generated.ts'), localQueryMemberSource(queries));
    await writeFile(entrypoint, `export * from './members.generated.js';\nimport { shared } from './shared';\nexport async function ${localQueryMemberStartup}() { shared.started = true; }`);
    const memberPath = join(gateway, localQueryMemberOutput), runtimePath = join(gateway, 'runtime.mjs');
    const output = await build({ entryPoints: [entrypoint], outfile: memberPath, format: 'esm', bundle: true, platform: 'node', metafile: true });
    const memberOutput = output.metafile && Object.entries(output.metafile.outputs).find(([path]) => path.endsWith('/' + localQueryMemberOutput))?.[1];
    if (!output.metafile || !memberOutput) throw new Error('Missing emitted member');
    expect(memberOutput.exports.sort()).toEqual([localQueryMemberStartup, ...names.flatMap(name => [name, name + 'ArtifactId', name + 'Bindings'])].sort());
    expect(() => assertLocalQueryMemberOutputs(gateway, members, output.metafile)).not.toThrow();
    expect(Object.keys(output.metafile.outputs)).toHaveLength(1);
    const program = await readFile(memberPath, 'utf8');
    const launcher = localQueryMemberLauncher(program);
    expect(localQueryMemberLauncher(program + '\n')).not.toBe(launcher);
    await writeFile(runtimePath, launcher);
    // static-import-exception: only these supplier-owned inert test outputs are imported.
    const slot = await import(pathToFileURL(memberPath).href);
    const context = Object.freeze({ models: {}, authority: {} });
    const invocations = await Promise.all(names.map(async (name, index) => {
      const result = await slot[name](context);
      expect(result).toMatchObject({ index, context });
      expect(result.context).toBe(context);
      expect(slot[name + 'ArtifactId']).toBe('neutral-' + index);
      return result;
    }));
    expect(new Set(invocations.map(row => row.shared)).size).toBe(1);
    expect(invocations[0]?.shared.started).toBeUndefined();
    // static-import-exception: this exact inert launcher calls the compiled fixture.
    await import(pathToFileURL(runtimePath).href);
    expect(invocations[74]?.shared.started).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves a selected provider from the application instead of the generated output directory', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-member-provider-'));
  try {
    const specifier = '@neutral/worker';
    const application = join(root, 'application', 'entry.ts'), generated = join(root, 'generated', 'entry.ts');
    for (const [entry, value] of [[application, 'application'], [generated, 'shadow']] as const) {
      const directory = join(entry, '..', 'node_modules', specifier);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'package.json'), JSON.stringify({ name: specifier, type: 'module', exports: './index.js' }));
      await writeFile(join(directory, 'index.js'), `export const provider = '${value}';`);
      await writeFile(entry, `export { provider } from '${specifier}';`);
    }
    const dependencies = await generatedReactiveDependencies(application, [generated], specifier);
    const result = await build({ entryPoints: [generated], bundle: true, write: false, platform: 'node',
      nodePaths: dependencies.nodePaths, plugins: [dependencies.plugin] });
    expect(result.outputFiles?.[0]?.text).toContain('"application"');
    expect(result.outputFiles?.[0]?.text).not.toContain('"shadow"');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('links a body edit into one retained gateway module with 74 unchanged callback entries', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-member-link-'));
  try {
    const queries = Array.from({ length: 75 }, (_, index) => ({
      id: `query.neutral-${index}`, handlerSource: `({input}) => ({ database, input, value: ${index} })`,
    }));
    const names = queries.map(query => localQueryCallbackModuleName(query.id));
    const rows = queries.map((query, index) => {
      const member = prepareLocalQueryMemberLink(query, names[index]!, query.handlerSource, ['database'], 'db', query.handlerSource);
      if (!member) throw Error('NEUTRAL_LINK_REQUIRED');
      return member;
    });
    for (const [index, row] of rows.entries()) await writeFile(join(root, names[index] + '.generated.ts'),
      "import { db } from './shared.js';\n" + row.source);
    await writeFile(join(root, 'shared.ts'), 'export const db = {};');
    await writeFile(join(root, 'members.generated.ts'), localQueryMemberSource(queries));
    const entrypoint = join(root, 'gateway.generated.ts');
    await writeFile(entrypoint, `export * from './members.generated.js';\nexport async function ${localQueryMemberStartup}() {}`);
    const program = join(root, localQueryMemberOutput);
    const bundle = await build({ entryPoints: [entrypoint], outfile: program, format: 'esm', bundle: true,
      minify: true, write: false, platform: 'node', metafile: true });
    assertLocalQueryMemberOutputs(root, names, bundle.metafile);
    expect(bundle.outputFiles).toHaveLength(1);
    const base = bundle.outputFiles?.[0]?.text;
    if (!base) throw Error('NEUTRAL_BASE_REQUIRED');
    const selected = queries[12]!;
    const nextBody = selected.handlerSource.replace('value: 12', 'value: 88');
    const edited = prepareLocalQueryMemberLink(selected, names[12]!, nextBody, ['database'], 'db', nextBody);
    if (!edited) throw Error('NEUTRAL_EDIT_REQUIRED');
    expect(edited.source).toBe(rows[12]?.source);
    const links = rows.map(row => row.link);
    const cold = linkLocalQueryMembers(base, links);
    const next = linkLocalQueryMembers(base, links.map((link, index) => index === 12 ? edited.link : link));
    expect(next).toBe(cold.replace(rows[12]!.link.body, edited.link.body));
    await writeFile(program, next);
    const launcher = localQueryMemberLauncher(next);
    expect(launcher).not.toBe(localQueryMemberLauncher(cold));
    await writeFile(join(root, 'runtime.mjs'), launcher);
    // static-import-exception: evaluate only this neutral owned fixture.
    const exports = await import(pathToFileURL(program).href);
    const input = Object.freeze({ value: 7 });
    const results = names.map((name, index) => {
      const result = exports[localQueryMemberExportName(name)]({ input });
      expect(result.input).toBe(input);
      expect(result.value).toBe(index === 12 ? 88 : index);
      return result;
    });
    expect(new Set(results.map(result => result.database)).size).toBe(1);
    expect(() => linkLocalQueryMembers(base, links.slice(1))).toThrow('LOCAL_QUERY_CALLBACK_LINK_INVALID');
    expect(() => linkLocalQueryMembers(base + '\n__archimancyLinkLocalQueryMemberV1("run-000000000000")', links))
      .toThrow('LOCAL_QUERY_CALLBACK_LINK_INVALID');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['() => unproven()', '() => import("./other.mjs")', '() => this', '() => 1 as number', '() => import.meta.url'])(
  'keeps an unsupported closure on the checked build path', source => {
    expect(prepareLocalQueryMemberLink({ handlerSource: source }, localQueryCallbackModuleName('query.neutral'), source, [], undefined, source))
      .toBeUndefined();
  });
