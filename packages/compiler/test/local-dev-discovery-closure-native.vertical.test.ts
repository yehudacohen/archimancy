// Opt-in CP1 byte-only bundler gate. Requires the canonical heavy-host claim.
// REAL esbuild helper/canonical plugins/files, never authored-module evaluation,
// a warm query process, application/provider effects or an API/Ready grant.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stop } from 'esbuild';
import { afterAll, expect, it } from 'vitest';
import { build } from '../src/bundling/observed-esbuild.js';
import { compilerDiscoveryBuildOptions } from '../src/pipeline/entrypoint-discovery-build.js';
import { createLocalDevDiscoveryClosure } from '../src/pipeline/local-dev-discovery-closure.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';

const gate = process.env.ARCHIMANCY_CP1_DISCOVERY_CLOSURE_GATE === '1' ? it : it.skip;
afterAll(() => { if (process.env.ARCHIMANCY_CP1_DISCOVERY_CLOSURE_GATE === '1') stop(); });
async function fixture(extraImport = '', configure?: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-real-discovery-closure-')), file = join(root,'application.ts'), helper = join(root,'helper.ts');
  await configure?.(root);
  const prefix = `throw Error("MUST_NOT_EVALUATE");\nimport { value } from './helper';\n${extraImport}\nexport const run = `;
  const source = prefix + '() => value + 1;', next = source.replace('value + 1','value + 2');
  await writeFile(file,source); await writeFile(helper,'export const value = 1;');
  const output = join(root,'cold.mjs'); await build(compilerDiscoveryBuildOptions(file,output));
  const sourceBundleDigest = `sha256:${createHash('sha256').update(await readFile(output)).digest('hex')}`;
  const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [{ line: 4, column: 'export const run = '.length + 1 }] });
  if (tracker.kind !== 'captured') throw Error('NEUTRAL_TRACKER');
  const candidate = tracker.inspect(next); if (candidate.kind !== 'body-candidate') throw Error('NEUTRAL_CANDIDATE');
  const owner = createLocalDevDiscoveryClosure({ entrypoint: file, modulePath: file, baselineSource: source, privateRoot: root, sourceBundleDigest });
  return { root,file,helper,source,next,candidate,owner,close: async () => { await owner.close(); await rm(root,{ recursive: true, force: true }); } };
}
gate('matches the real cold bundle across a body edit and refuses a changed imported helper', { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next); await f.owner.assertCurrent(f.candidate);
    expect(f.owner.observation()).toMatchObject({ ready: true, checks: 2 });
    // Same byte length and an explicit rebuild: this checks the real retained
    // resolver/instrumenter path, not an inert manifest/hash receipt.
    await writeFile(f.helper,'export const value = 9;');
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=witness');
    await writeFile(f.helper,'export const value = 1;');
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=witness');
    expect(f.owner.observation().checks).toBe(3);
  } finally { await f.close(); }
});
gate('refuses the real canonical outside-context package result instead of trusting its path', { timeout: 30000 }, async () => {
  const f = await fixture("import ts from 'typescript'; console.log(ts.version);");
  try { await expect(f.owner.initialize()).rejects.toThrow('check=external'); }
  finally { await f.close(); }
});

gate('refuses a package manifest edit before cached framework classification can hide it', { timeout: 30000 }, async () => {
  const f = await fixture("import { vendorValue } from 'neutral-provider'; console.log(vendorValue);", async root => {
    const directory = join(root,'node_modules','neutral-provider'); await mkdir(directory,{ recursive: true });
    // Labelled neutral framework-author package; no package is installed or evaluated.
    await writeFile(join(directory,'package.json'),JSON.stringify({ name:'neutral-provider',type:'module',exports:'./index.js',dependencies:{ '@archimancy/core':'0.1.0' } }));
    await writeFile(join(directory,'index.js'),'export const vendorValue = 7;');
  });
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next); await f.owner.assertCurrent(f.candidate);
    expect(f.owner.observation().witness?.files).toBeGreaterThan(0);
    const manifest = join(f.root,'node_modules','neutral-provider','package.json');
    await writeFile(manifest,JSON.stringify({ name:'neutral-provider',type:'module',exports:'./index.js',dependencies:{} }));
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=witness');
    expect(f.owner.observation()).toMatchObject({ witnessFailure:'input-changed',checkpointRequired:true,rebuilds:2 });
    const fresh = await build({ ...compilerDiscoveryBuildOptions(f.file,join(f.root,'fresh.mjs')),metafile:true });
    expect(Object.values(fresh.metafile.outputs).flatMap(row => row.imports).some(row => row.external && row.path.includes('neutral-provider'))).toBe(true);
  } finally { await f.close(); }
});

// New higher-priority native resolution is absent from the old witness set.
// The fresh build must discover it before the retained context is trusted.
gate('refuses a newly preferred native input through the fresh canonical resolver', { timeout:30000 }, async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next); await f.owner.assertCurrent(f.candidate);
    await writeFile(join(f.root,'helper.tsx'),'export const value = 9;');
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=resolver');
    expect(f.owner.observation()).toMatchObject({ resolverChecks:3,rebuilds:2,checkpointRequired:true });
  } finally { await f.close(); }
});
