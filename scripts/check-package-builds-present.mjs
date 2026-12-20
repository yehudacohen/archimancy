// Fails clearly when workspace packages have not been built. Some vertical tests execute emitted package output
// (the isolated compiler worker, compiler-owned discovery dependencies), so without packages/*/dist they fail with
// unrelated-looking errors such as COMPILER_OWNED_DISCOVERY_DEPENDENCY_UNRESOLVED.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishablePackageDirectories } from './publishable-packages.mjs';

// The packages `bun run build:packages` builds, by directory relative to the repository root.
export function missingPackageBuilds(root, directories = publishablePackageDirectories) {
  const missing = [];
  for (const directory of directories) {
    const manifestPath = join(root, directory, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const rootExport = manifest.exports?.['.'];
    const entry = typeof rootExport === 'string' ? rootExport : rootExport?.import ?? rootExport?.default;
    if (typeof entry !== 'string' || !entry.startsWith('./dist/')) continue;
    const path = join(root, directory, entry);
    if (!existsSync(path)) missing.push(relative(root, path));
  }
  return missing;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? process.cwd();
  const missing = missingPackageBuilds(root);
  if (missing.length > 0) {
    console.error(
      `PACKAGE_BUILD_MISSING: ${missing.length} workspace package${missing.length === 1 ? ' has' : 's have'} no build output `
        + `(for example ${missing.slice(0, 3).join(', ')}). Run \`bun run build:packages\` first; these tests execute emitted package output.`,
    );
    process.exit(1);
  }
}
