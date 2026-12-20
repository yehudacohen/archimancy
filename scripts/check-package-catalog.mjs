import { readFile } from 'node:fs/promises';
import {
  publicPackageManifestPaths,
  publicPackageNames,
} from './publishable-packages.mjs';

const catalogPath = 'docs/packages.md';
const catalog = await readFile(catalogPath, 'utf8');
const packageNames = await Promise.all(
  publicPackageManifestPaths.map(async (path) => {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    if (manifest.private === true) {
      throw new Error(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: ${path} is private and must not appear in ${catalogPath}.`);
    }
    if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
      throw new Error(`${path} must declare a public package name.`);
    }
    if (typeof manifest.description !== 'string' || manifest.description.trim().length === 0) {
      throw new Error(`${path} must explain its public package boundary.`);
    }
    if (manifest.scripts?.prepack !== 'node ../../scripts/check-publishable-package-provenance.mjs') {
      throw new Error(`${path} must verify exact build provenance before npm pack or publish.`);
    }
    return manifest.name;
  }),
);

const documentedNames = [...catalog.matchAll(/^\| `([^`]+)` \|/gmu)].map(
  ([, name]) => name,
);
const counts = new Map();
for (const name of documentedNames) {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

const expected = new Set(packageNames);
const missing = packageNames.filter((name) => counts.get(name) !== 1);
const unexpected = documentedNames.filter((name) => !expected.has(name));
const duplicates = [...counts.entries()]
  .filter(([, count]) => count > 1)
  .map(([name]) => name);

if (publicPackageNames.length !== packageNames.length) {
  throw new Error('The public package manifest list is internally inconsistent.');
}
if (missing.length > 0 || unexpected.length > 0 || duplicates.length > 0) {
  throw new Error(
    [
      `${catalogPath} must list every public package exactly once.`,
      missing.length > 0 ? `Missing or repeated: ${missing.join(', ')}` : undefined,
      unexpected.length > 0 ? `Unexpected: ${unexpected.join(', ')}` : undefined,
      duplicates.length > 0 ? `Repeated: ${duplicates.join(', ')}` : undefined,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

console.log(`Package catalog covers all ${packageNames.length} public packages.`);
