import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse as parseJsonc } from 'jsonc-parser';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const output = await mkdtemp(join(tmpdir(), 'archimancy-ai-fresh-'));
const packs = join(output, 'packs');
const consumer = join(output, 'consumer');
await mkdir(packs); await mkdir(consumer);
const manifests = new Map();
async function visit(name) {
  if (manifests.has(name)) return;
  const dir = join(root, 'packages', name.slice('@archimancy/'.length));
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  // Require real built exports; never fall back to source aliases.
  await readFile(join(dir, 'dist/index.js'));
  manifests.set(name, { dir, manifest });
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency.startsWith('@archimancy/')) await visit(dependency);
  }
}
await visit('@archimancy/runtime-ai');
const dependencies = {};
const artifacts = [];
for (const [name, { dir, manifest }] of manifests) {
  const filename = name.replaceAll('/', '-').replace('@', '') + '.tgz';
  const file = join(packs, filename);
  await exec('bun', ['--no-env-file', 'pm', 'pack', '--ignore-scripts', '--filename', file], { cwd: dir });
  dependencies[name] = `file:${file}`;
  artifacts.push({ name, version: manifest.version, sha256: createHash('sha256').update(await readFile(file)).digest('hex') });
}
// The application calls chat directly, using the runtime's public AI contract.
dependencies['@tanstack/ai'] = manifests.get('@archimancy/runtime-ai').manifest.dependencies['@tanstack/ai'];
// Candidate packages are not on the public registry. Map only framework names
// to exact tarballs, including their internal semver edges. External dependencies
// resolve normally and may not be overridden by this proof.
const overrides = Object.fromEntries(Object.entries(dependencies).filter(([name]) => name.startsWith('@archimancy/')));
await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'archimancy-fresh-ai-consumer', private: true, type: 'module', dependencies, overrides }, null, 2));
console.log(`Fresh AI consumer: ${consumer}`);
// No copied repository lockfile, node_modules links, external dependency overrides or lifecycle scripts.
const install = await exec('bun', ['--no-env-file', 'install', '--ignore-scripts'], { cwd: consumer, timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
await writeFile(join(output, 'install.log'), install.stdout + install.stderr);
await copyFile(join(root, 'packages/runtime-ai/test/fixtures/compatible-provider.mjs'), join(consumer, 'provider-proof.mjs'));
await writeFile(join(consumer, 'verify.mjs'), `
import { applicationAITextAdapter } from '@archimancy/runtime-ai';
import { chat } from '@tanstack/ai';
import { verifyCompatibleProvider } from './provider-proof.mjs';
const results = [];
for (const api of ['chat-completions', 'responses']) results.push(await verifyCompatibleProvider(applicationAITextAdapter, chat, api));
console.log(JSON.stringify(results));
`);
for (const name of manifests.keys()) {
  const installed = await realpath(join(consumer, 'node_modules', name));
  assert.ok(installed.startsWith((await realpath(consumer)) + '/'), `${name} escaped the fresh consumer`);
}
const proof = await exec(process.execPath, ['verify.mjs'], { cwd: consumer, timeout: 30_000 });
const installedLock = parseJsonc(await readFile(join(consumer, 'bun.lock'), 'utf8'));
const externalPackages = Object.values(installedLock.packages).map(entry => entry[0])
  .filter(identity => identity.startsWith('@tanstack/') || identity.startsWith('openai@')).sort();
assert.ok(externalPackages.includes('@tanstack/openai-base@0.9.14'));
assert.ok(!externalPackages.some(identity => identity.startsWith('@tanstack/ai-openai@')));
const receipt = {
  sourceRevision: (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim(),
  sourceDirty: Boolean((await exec('git', ['status', '--porcelain'], { cwd: root })).stdout.trim()),
  artifacts,
  externalPackages,
  lockSha256: createHash('sha256').update(await readFile(join(consumer, 'bun.lock'))).digest('hex'),
  protocols: JSON.parse(proof.stdout.trim()),
  scope: 'Fresh Bun install and Node execution using a controlled HTTP transport; no live inference or product acceptance.',
};
await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
// The install and proof have joined, and the receipt and lockfile record
// the completed check. Retire only this run's disposable copies.
if (process.env.ARCHIMANCY_KEEP_PACKAGE_CONSUMER !== '1') {
  const cleanup = { recursive: true, force: true, maxRetries: 8, retryDelay: 100 };
  await rm(join(consumer, 'node_modules'), cleanup);
  await rm(packs, cleanup);
}
console.log(`Fresh AI consumer passed both protocols. Receipt: ${join(output, 'receipt.json')}`);
