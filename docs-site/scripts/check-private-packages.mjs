// Fails when a page, an example or the published authoring skill names a private workspace package.
// The list comes from the repository's publishing policy, so this check names no package itself.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateWorkspacePackageNames } from '../../scripts/publishable-packages.mjs';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(site, '..');
const roots = [join(site, 'src'), join(site, 'examples'), join(site, 'skills'), join(root, 'packages/dev/skills')];
const names = privateWorkspacePackageNames.flatMap(name => [`@archimancy/${name}`, `packages/${name}`]);

const findings = [];
const walk = directory => {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== 'node_modules') walk(path);
      continue;
    }
    if (!/\.(mdx?|tsx?|mjs|json|astro|css)$/u.test(entry)) continue;
    const text = readFileSync(path, 'utf8');
    for (const name of names) {
      if (text.includes(name)) findings.push(`${relative(root, path)} names private package ${name}`);
    }
  }
};
for (const directory of roots) walk(directory);

if (findings.length > 0) {
  console.error(`Private packages named in public documentation:\n${findings.map(finding => `- ${finding}`).join('\n')}`);
  process.exit(1);
}
console.log('No private package named in the documentation or the published skill.');
