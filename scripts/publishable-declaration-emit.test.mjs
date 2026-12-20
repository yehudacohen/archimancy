// Declaration emit is the same on every build host: a package's .d.ts never names the package itself. Before the
// package compiler host was case-sensitive everywhere, a macOS build (case-insensitive APFS) wrote inferred types as
// import("@archimancy/notifications") where a Linux build wrote import("./request-runtime.js"), so one source packed
// different archive bytes per host. Emits one real package's declarations into a temporary directory.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createPublishablePackageCompilerHost, createPublishablePackageProgram } from './publishable-package-compiler.mjs';
import { createPublishableSourceInputs } from './publishable-source-inputs.mjs';

const root = resolve('.');

test('the package compiler host is case-sensitive on every host', () => {
  const host = createPublishablePackageCompilerHost(root, {}, createPublishableSourceInputs(root));
  assert.equal(host.useCaseSensitiveFileNames(), true);
  assert.equal(host.getCanonicalFileName('/Packages/Mixed/Case.ts'), '/Packages/Mixed/Case.ts');
});

test('a package\'s emitted declarations import its own types by relative path, never by its package name', async () => {
  const out = await mkdtemp(join(tmpdir(), 'neutral-declaration-emit-'));
  try {
    const program = createPublishablePackageProgram(root, 'notifications', { outDir: out });
    const emitted = program.emit(undefined, undefined, undefined, true);
    assert.equal(emitted.emitSkipped, false);
    const files = readdirSync(out, { recursive: true }).map(String).filter(name => name.endsWith('.d.ts'));
    assert.ok(files.some(name => name.endsWith(join('notifications', 'src', 'index.d.ts'))));
    const selfImports = files.filter(name => readFileSync(join(out, name), 'utf8').includes('import("@archimancy/notifications")'));
    assert.deepEqual(selfImports, []);
  } finally { await rm(out, { recursive: true, force: true }); }
});
