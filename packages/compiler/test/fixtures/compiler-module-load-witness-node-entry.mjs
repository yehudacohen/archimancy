// Prepared opt-in Node22 gate only. Run after canonical build, focused safety
// review and canonical host claim. One child; no application/provider, compiler
// worker, esbuild helper, watcher, signals or arbitrary entry path is accepted.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { withCompilerModuleLoadWitness } from '../../dist/bundling/compiler-module-load-witness-scope.js';

const root = await mkdtemp(join(tmpdir(), 'neutral-node-module-witness-'));
const write = async (name, source) => { const path = join(root,name); await writeFile(path,source,{ mode:0o600 }); return pathToFileURL(path).href; };
const rows = [];
try {
  let resolveView;
  const missing = pathToFileURL(join(root,'never-created.mjs')).href;
  const resolutionError = await withCompilerModuleLoadWitness(async selected => {
    resolveView = selected;
    // static-import-exception: Exact absent neutral URL exercises nextResolve's
    // real Node error. The observer must withhold proof and preserve the error.
    // static-import-exception: this fixture exercises runtime module loading itself.
    try { await import(missing); } catch (cause) { return cause; }
    assert.fail('NEUTRAL_RESOLUTION_DID_NOT_THROW');
  });
  assert.equal(resolutionError.value.code,'ERR_MODULE_NOT_FOUND');
  assert.equal(resolutionError.observation.incomplete,true);
  assert.ok(resolveView.snapshot().fileWitnesses.ineligible.includes('resolution-unclosed'));
  rows.push({ kind:'real-next-resolve-error',code:resolutionError.value.code,incomplete:true });

  const invalidJson = await write('invalid-attribute.json','{"value":1}');
  const loadError = await withCompilerModuleLoadWitness(async () => {
    // static-import-exception: Fixed wrong JSON attribute forces nextLoad to
    // throw, rather than throwing from a synthetic observer or body callback.
    // static-import-exception: this fixture exercises runtime module loading itself.
    try { await import(invalidJson,{ with:{ type:'neutral-invalid' } }); } catch (cause) { return cause; }
    assert.fail('NEUTRAL_LOAD_DID_NOT_THROW');
  });
  assert.equal(loadError.value.code,'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED');
  assert.equal(loadError.observation.incomplete,true);
  assert.ok(loadError.snapshot.fileWitnesses.ineligible.includes('read-indeterminate'));
  rows.push({ kind:'real-next-load-error',code:loadError.value.code,incomplete:true });
  console.log(JSON.stringify({ kind:'neutral-module-witness-real-errors',rows }));
  const helper = await write('helper.mjs','export const value = 7;');
  const entry = await write('entry.mjs',"import { value } from './helper.mjs'; export const result = value + 1;");
  const late = await write('late.mjs','export const result = 3;');
  let view;
  const first = await withCompilerModuleLoadWitness(async witness => {
    view = witness;
    // static-import-exception: The fixed neutral fixture executes only the
    // local module it just wrote, to exercise Node's actual loader callbacks.
    // static-import-exception: this fixture exercises runtime module loading itself.
    return (await import(entry)).result;
  });
  console.log(JSON.stringify({ kind:'neutral-module-witness-esm-observation',observation:first.observation,reasons:first.snapshot.fileWitnesses.ineligible }));
  assert.equal(first.value,8); assert.equal(first.observation.incomplete,false);
  assert.equal(first.observation.executionClosureQualified,false);
  assert.deepEqual(first.snapshot.fileWitnesses.ineligible,[]);
  assert.deepEqual(first.snapshot.fileWitnesses.files.map(row => pathToFileURL(row.path).href).sort(),[entry,helper].sort());
  assert.ok(view); const retired = view.snapshot();
  // static-import-exception: A new neutral file after retirement must not call
  // the closed observer. No caller-selected source or authority is accepted.
  // static-import-exception: this fixture exercises runtime module loading itself.
  assert.equal((await import(late)).result,3);
  assert.deepEqual(view.snapshot(),retired);
  rows.push({ kind:'esm-and-retirement',fileLoads:first.observation.fileLoads,incomplete:first.observation.incomplete });

  const cached = await withCompilerModuleLoadWitness(async () => {
    // static-import-exception: Reuse the same neutral URL deliberately to prove
    // that cached modules cannot be promoted to fresh source observations.
    // static-import-exception: this fixture exercises runtime module loading itself.
    return (await import(entry)).result;
  });
  assert.equal(cached.value,8); assert.equal(cached.observation.incomplete,true);
  assert.ok(cached.snapshot.fileWitnesses.ineligible.includes('resolution-unclosed'));
  rows.push({ kind:'cached-file-withheld',fileLoads:cached.observation.fileLoads,incomplete:cached.observation.incomplete });

  const cjs = join(root,'value.cjs'); await writeFile(cjs,'module.exports = { result:9 };',{ mode:0o600 });
  const require = createRequire(import.meta.url);
  // static-import-exception: this fixture exercises runtime module loading itself.
  const commonjs = await withCompilerModuleLoadWitness(async () => require(cjs).result);
  assert.equal(commonjs.value,9); assert.equal(commonjs.observation.incomplete,false);
  assert.deepEqual(commonjs.snapshot.fileWitnesses.files.map(row => row.path),[cjs]);
  rows.push({ kind:'commonjs',fileLoads:commonjs.observation.fileLoads,incomplete:commonjs.observation.incomplete });

  const json = await write('value.json','{"result":11}');
  const importedJson = await withCompilerModuleLoadWitness(async () => {
    // static-import-exception: Exact newly written neutral JSON URL plus a
    // fixed import attribute exercises Node's real attribute/format context.
    // static-import-exception: this fixture exercises runtime module loading itself.
    return (await import(json,{ with:{ type:'json' } })).default.result;
  });
  assert.equal(importedJson.value,11); assert.equal(importedJson.observation.incomplete,false);
  assert.deepEqual(importedJson.snapshot.fileWitnesses.files.map(row => pathToFileURL(row.path).href),[json]);
  rows.push({ kind:'json-attributes',fileLoads:importedJson.observation.fileLoads,incomplete:importedJson.observation.incomplete });

  const packageRoot = join(root,'node_modules','neutral-node-loader-package'); await mkdir(packageRoot,{ recursive:true,mode:0o700 });
  await writeFile(join(packageRoot,'package.json'),JSON.stringify({ name:'neutral-node-loader-package',type:'module',exports:{ import:'./import.mjs',require:'./require.cjs' } }),{ mode:0o600 });
  await writeFile(join(packageRoot,'import.mjs'),'export const value = 13;',{ mode:0o600 });
  await writeFile(join(packageRoot,'require.cjs'),'module.exports = { value:17 };',{ mode:0o600 });
  const packageEntry = await write('package-entry.mjs',"import { value } from 'neutral-node-loader-package'; export const result = value;");
  const conditional = await withCompilerModuleLoadWitness(async () => {
    // static-import-exception: The fixed local neutral package tests genuine
    // Node import conditions. The package is created above, never installed.
    // static-import-exception: this fixture exercises runtime module loading itself.
    return (await import(packageEntry)).result;
  });
  assert.equal(conditional.value,13); assert.equal(conditional.observation.incomplete,false);
  assert.deepEqual(conditional.snapshot.fileWitnesses.files.map(row => row.path).sort(),[join(root,'package-entry.mjs'),join(packageRoot,'import.mjs')].sort());
  rows.push({ kind:'package-import-conditions',fileLoads:conditional.observation.fileLoads,incomplete:conditional.observation.incomplete });

  const primary = new Error('NEUTRAL_OWNER_BODY_FAILURE');
  await assert.rejects(withCompilerModuleLoadWitness(async () => { throw primary; }),cause => cause === primary);
  const next = await write('after-failure.mjs','export const result = 19;');
  const recovered = await withCompilerModuleLoadWitness(async () => {
    // static-import-exception: A fixed new neutral module proves registration
    // can start again only after successful prior hook retirement.
    // static-import-exception: this fixture exercises runtime module loading itself.
    return (await import(next)).result;
  });
  assert.equal(recovered.value,19); assert.equal(recovered.observation.incomplete,false);
  rows.push({ kind:'primary-error-retirement',fileLoads:recovered.observation.fileLoads,incomplete:recovered.observation.incomplete });
  // The external owner removes this exact root only AFTER child/group join.
  console.log(JSON.stringify({ kind:'neutral-module-witness-gate',root,runtime:process.version,passed:rows.length,rows,executionClosureQualified:false }));
} catch (cause) {
  // Retain the owned neutral directory on uncertainty. The external gate owner
  // records it and must join the exact child/group before releasing its claim.
  console.error(JSON.stringify({ kind:'neutral-module-witness-gate-failed',root,errorClass:cause instanceof Error ? cause.name : 'unknown' }));
  throw cause;
}
