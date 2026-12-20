import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typecheckUnitConfig } from './typecheck-unit-config.mjs';

// A file-list unit type-checks only its files and their imports, not the root config's `include`.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = mkdtempSync(join(tmpdir(), 'archimancy-typecheck-unit-'));
try {
  const configPath = join(directory, 'unit.json');
  const config = typecheckUnitConfig(root, directory, { files: [join(root, 'vitest.workspace-aliases.ts')] });
  assert.deepEqual(config.include, []);
  writeFileSync(configPath, JSON.stringify(config));
  const listed = execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--project', configPath, '--listFilesOnly'],
    { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(listed.some(file => file.endsWith('/vitest.workspace-aliases.ts')));
  assert.deepEqual(listed.filter(file => file.startsWith(join(root, 'packages') + '/') || file.startsWith(join(root, 'scripts') + '/')), []);
  const globs = typecheckUnitConfig(root, directory, { include: [join(root, 'packages', 'core', '**/*.ts')] });
  assert.equal(globs.files, undefined);
  assert.equal(resolve(directory, globs.include[0]), join(root, 'packages', 'core', '**/*.ts'));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
