import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import {
  declaredTopLevelLinkBindings,
  emitExternalLocalQueryMemberLinks,
  linkLocalQueryMembers,
  localQueryMemberLinksImport,
  localQueryMemberLinksOutput,
  prepareLocalQueryMemberLink,
  standardLocalQueryLinkGlobals,
} from '../src/application-reactive/local-query-member-link.js';
import {
  assertLocalQueryMemberOutputs,
  localQueryCallbackArtifactId,
  localQueryCallbackModuleName,
  localQueryMemberExportName,
  localQueryMemberLauncher,
  localQueryMemberOutput,
  localQueryMemberSource,
  localQueryMemberStartup,
} from '../src/application-reactive/local-query-members.js';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';
import { applicationDeploymentCanonicalJsonV1Policy } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { build } from '../src/bundling/compiler-esbuild-api.js';
import { assertLocalRuntimeEntrypointInParser, type LocalRuntimePreflightObservedImport } from '../src/pipeline/local-runtime-preflight-core.js';

const roots: string[] = [];
const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('keeps the main member bundle byte-identical across warm query-body edits via external member-links.mjs', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-external-member-links-'));
  roots.push(root);
  const queries = [
    { id: 'query.neutral-alpha', handlerSource: '({ input }) => ({ total: formatValue(db.prefix, Number(input.value) + 1) })' },
    { id: 'query.neutral-beta', handlerSource: '({ input }) => ({ total: formatValue(db.prefix, Number(input.value) + 10) })' },
  ];
  const names = queries.map(query => localQueryCallbackModuleName(query.id));
  const dependencySource = "import { db, formatValue } from './shared.js';\n";
  const declared = declaredTopLevelLinkBindings(dependencySource);
  const allowedGlobals = standardLocalQueryLinkGlobals();
  expect(declared.has('db')).toBe(true);
  expect(declared.has('formatValue')).toBe(true);

  const linkQuery = (query: typeof queries[number], key: string, body: string) => {
    const linked = prepareLocalQueryMemberLink(query, key, body, ['db', 'formatValue'], 'db', body, {
      external: true,
      captureExpressions: ['db', 'formatValue'],
      allowedGlobals,
    });
    if (!linked) throw new Error('NEUTRAL_EXTERNAL_LINK_REQUIRED');
    return linked;
  };

  await writeFile(join(root, 'shared.ts'), "export const db = { prefix: 'neutral' }; export const formatValue = (p: string, n: number) => `${p}:${n}`;");
  const initialLinks = queries.map((query, index) => linkQuery(query, names[index] ?? '', query.handlerSource));
  for (const [index, linked] of initialLinks.entries()) {
    await writeFile(join(root, `${names[index]}.generated.ts`), `${dependencySource}${linked.source}export const memberBindings = Object.freeze({ names: [], values: [] });\n`);
  }
  await writeFile(join(root, 'members.generated.ts'), localQueryMemberSource(queries));
  const entrypoint = join(root, 'gateway.generated.ts');
  await writeFile(entrypoint, `export * from './members.generated.js';\nexport async function ${localQueryMemberStartup}() {}\n`);

  const programPath = join(root, localQueryMemberOutput);
  const bundle = await build({
    entryPoints: [entrypoint],
    outfile: programPath,
    format: 'esm',
    bundle: true,
    minify: true,
    write: false,
    platform: 'node',
    metafile: true,
    plugins: [{
      name: 'neutral-external-links',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^[.]\/member-links[.]mjs$/, namespace: 'file' }, args =>
          args.kind === 'import-statement' ? { path: localQueryMemberLinksImport, external: true } : undefined);
      },
    }],
  });
  assertLocalQueryMemberOutputs(root, names, bundle.metafile);
  const baseProgram = bundle.outputFiles?.[0]?.text ?? '';
  const programDigest = localQueryCallbackArtifactId(baseProgram);

  // Editing query.neutral-alpha body keeps the generated input and base members.mjs 100% byte-identical.
  const firstQuery = queries[0];
  const firstName = names[0];
  const firstInitial = initialLinks[0];
  const secondInitial = initialLinks[1];
  if (!firstQuery || !firstName || !firstInitial || !secondInitial) throw new Error('NEUTRAL_FIXTURE');
  const editedBody = firstQuery.handlerSource.replace('+ 1', '+ 42');
  const editedLink = linkQuery(firstQuery, firstName, editedBody);
  expect(editedLink.source).toBe(firstInitial.source);

  const initialLinksSource = emitExternalLocalQueryMemberLinks(baseProgram, initialLinks.map(row => row.link), programDigest);
  const editedLinksSource = emitExternalLocalQueryMemberLinks(baseProgram, [editedLink.link, secondInitial.link], programDigest);
  expect(editedLinksSource).not.toBe(initialLinksSource);
  expect(localQueryMemberLauncher(`${programDigest}\n${editedLinksSource}`))
    .not.toBe(localQueryMemberLauncher(`${programDigest}\n${initialLinksSource}`));

  // Fail closed when a link key is missing or duplicated.
  expect(() => emitExternalLocalQueryMemberLinks(baseProgram, [firstInitial.link])).toThrow('LOCAL_QUERY_CALLBACK_LINK_INVALID');

  // Accept esbuild line-limit JS string continuations inside both the import specifier and link keys.
  const wrappedProgram = baseProgram
    .replace('./member-links.mjs', './mem\\\nber-links.mjs')
    .replace(firstName, `${firstName.slice(0, 5)}\\\n${firstName.slice(5)}`);
  expect(emitExternalLocalQueryMemberLinks(wrappedProgram, initialLinks.map(row => row.link)))
    .toBe(initialLinksSource);
  expect(() => emitExternalLocalQueryMemberLinks(wrappedProgram, [firstInitial.link]))
    .toThrow('LOCAL_QUERY_CALLBACK_LINK_INVALID');
  const wrappedInline = `const { callback } = __archimancyLinkLocalQueryMemberV1("${firstName.slice(0, 5)}\\\r\n${firstName.slice(5)}");`;
  expect(linkLocalQueryMembers(wrappedInline, [firstInitial.link])).toContain(`case "${firstName}"`);

  // Verify the split modules pass preflight with exact allowedModuleFiles and execute the edited callback.
  const stage = join(root, 'stage');
  await mkdir(stage);
  const stagedProgram = join(stage, localQueryMemberOutput);
  const stagedLinks = join(stage, localQueryMemberLinksOutput);
  const stagedRuntime = join(stage, 'runtime.mjs');
  const runtimeSource = localQueryMemberLauncher(`${programDigest}\n${editedLinksSource}`);
  await writeFile(stagedProgram, baseProgram);
  await writeFile(stagedLinks, editedLinksSource);
  await writeFile(stagedRuntime, runtimeSource);
  const allowedModuleFiles = [stagedRuntime, stagedProgram, stagedLinks];
  await assertLocalRuntimeEntrypointInParser({
    workload: 'reactive:neutral:members.mjs',
    source: stagedProgram,
    digest: sha(baseProgram),
    importRoot: stage,
    allowedModuleFiles,
  });
  await assertLocalRuntimeEntrypointInParser({
    workload: 'reactive:neutral:member-links.mjs',
    source: stagedLinks,
    digest: sha(editedLinksSource),
    importRoot: stage,
    allowedModuleFiles,
  });
  // static-import-exception: imports only this test's neutral generated fixture.
  const loaded = await import(pathToFileURL(stagedProgram).href);
  const fn = loaded[localQueryMemberExportName(firstName)];
  expect(fn({ input: { value: 8 } })).toEqual({ total: 'neutral:50' });
});

it('validates a 20 MiB synthetic ESM bundle within bounded heap and skips lexical work on retained syntax', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-preflight-20m-'));
  roots.push(root);
  const unit = `
var __mod_N = ((exports, module) => {
  function helper_N(a = 1, b = "neutral") {
    const r = /[;{}]/u;
    return r.test(b) ? a / 2 : a + b.length;
  }
  exports.helper = helper_N;
  return exports;
});
`;
  const parts: string[] = [];
  // Build ~21 MiB of realistic bundled JS (~100,000 modules).
  for (let index = 0; index < 100_000; index++) {
    parts.push(unit.replaceAll('_N', `_${index}`));
  }
  parts.push([
    'const freeExports = typeof exports === "object" && exports && !exports.nodeType && exports;',
    'const freeModule = freeExports && typeof module === "object" && module && !module.nodeType && module;',
    'if (freeModule && freeModule.exports === freeExports) throw new Error("UNREACHABLE");',
    'export function deferred() { return require("node:path"); }',
    'export const ok = typeof __mod_0 === "function";',
  ].join('\n'));
  const bundle = parts.join('');
  expect(Buffer.byteLength(bundle)).toBeGreaterThanOrEqual(20 * 1024 * 1024);

  const file = join(root, 'large-members.mjs');
  await writeFile(file, bundle);
  const digest = sha(bundle);

  // Full cold lexical + import-probe validation on 20 MiB must stay well below 512 MiB heap.
  const coldTiming = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
  let observedImports: readonly LocalRuntimePreflightObservedImport[] | undefined;
  await assertLocalRuntimeEntrypointInParser({
    workload: 'reactive:neutral-scale:large-members.mjs',
    source: file,
    digest,
    importRoot: root,
  }, coldTiming, false, undefined, rows => { observedImports = rows; });
  expect(coldTiming.lexicalMs).toBeGreaterThan(0);
  expect(observedImports?.some(row => row.path === 'node:path')).toBe(true);
  expect(process.memoryUsage().heapUsed).toBeLessThan(480 * 1024 * 1024);

  // Warm retained-syntax + retained-imports pass must do 0 ms of lexical parsing
  // and resolve imports via the stub without re-parsing the 20 MiB bundle.
  const warmTiming = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
  await assertLocalRuntimeEntrypointInParser({
    workload: 'reactive:neutral-scale:large-members.mjs',
    source: file,
    digest,
    importRoot: root,
  }, warmTiming, true, observedImports);
  expect(warmTiming.lexicalMs).toBe(0);
  expect(warmTiming.importsMs).toBeLessThan(coldTiming.importsMs);

  // Retained-imports probing still fails closed if an imported sibling is undeclared or missing.
  const missingSibling: readonly LocalRuntimePreflightObservedImport[] = [
    ...(observedImports ?? []),
    { path: './missing-neutral-sibling.mjs', kind: 'import-statement', hasWith: false },
  ];
  await expect(assertLocalRuntimeEntrypointInParser({
    workload: 'reactive:neutral-scale:large-members.mjs',
    source: file,
    digest,
    importRoot: root,
  }, undefined, true, missingSibling)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
}, 60_000);

it('hashes unfrozen wrappers over deeply-frozen subtrees identically to canonical JSON v1', () => {
  const frozenSubtree = Object.freeze({
    z: 'tail',
    '10': 'ten',
    '2': 'two',
    nested: Object.freeze([1, -0, undefined, Object.freeze({ alpha: true, omitted: undefined })]),
  });
  const wrapped = {
    meta: { changed: 1, unused: undefined },
    sharedA: frozenSubtree,
    sharedB: frozenSubtree,
  };
  const expected = `sha256:${createHash('sha256').update(canonicalJsonV1String(wrapped, applicationDeploymentCanonicalJsonV1Policy)).digest('hex')}`;
  // First call populates frozen subtree text cache; second call reuses it.
  expect(digestApplicationDeploymentValue(wrapped)).toBe(expected);
  expect(digestApplicationDeploymentValue({ ...wrapped, meta: { changed: 2 } })).toBe(
    `sha256:${createHash('sha256').update(canonicalJsonV1String({ ...wrapped, meta: { changed: 2 } }, applicationDeploymentCanonicalJsonV1Policy)).digest('hex')}`,
  );
  // Proxies and non-finite numbers still fall back and fail identically.
  expect(() => digestApplicationDeploymentValue({ bad: Number.NaN })).toThrow('Canonical JSON requires a finite number');
  const proxied = new Proxy({ a: 1 }, {});
  expect(digestApplicationDeploymentValue({ p: proxied })).toBe(
    `sha256:${createHash('sha256').update(canonicalJsonV1String({ p: proxied }, applicationDeploymentCanonicalJsonV1Policy)).digest('hex')}`,
  );
});
