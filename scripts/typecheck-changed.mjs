// Typechecks the workspace units a change needs: the packages changed since the merge base with the
// maintained line plus their transitive workspace dependents, and the script shards that hold a changed
// file. Falls back to the full typecheck when root configuration, a manifest, the lockfile or the
// typecheck runner changed. `bun run typecheck` stays the full check.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFilesSince, resolveTypecheckBaseRef, selectTypecheckUnits } from './typecheck-selection.mjs';

if (process.env.ARCHIMANCY_CI_FULL_TYPECHECK_DONE === '1') {
  console.log('[typecheck-changed] skipping: full workspace typecheck already completed');
  process.exit(0);
}

const root = resolve(process.cwd());
const runner = join(dirname(fileURLToPath(import.meta.url)), 'typecheck-workspace.mjs');
const baseRef = resolveTypecheckBaseRef(root);
if (!baseRef) {
  console.log('[typecheck-changed] full typecheck: no usable base ref found');
  process.exit(spawnSync(process.execPath, [runner], { cwd: root, stdio: 'inherit' }).status ?? 1);
}
const selection = selectTypecheckUnits({ root, changedFiles: changedFilesSince(root, baseRef) });

if (selection.full) {
  console.log(`[typecheck-changed] full typecheck: ${selection.full}`);
  process.exit(spawnSync(process.execPath, [runner], { cwd: root, stdio: 'inherit' }).status ?? 1);
}
if (selection.units.length === 0) {
  console.log(`[typecheck-changed] nothing to check: no package or script changed since the merge base with ${baseRef}`);
  process.exit(0);
}
for (const { name, reason } of selection.units) console.log(`[typecheck-changed] ${name}: ${reason}`);
const result = spawnSync(process.execPath, [runner], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ARCHIMANCY_TYPECHECK_UNITS: selection.units.map(({ name }) => name).join(',') },
});
process.exit(result.status ?? 1);
