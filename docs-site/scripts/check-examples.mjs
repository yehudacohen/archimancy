// Checks the documentation examples: every import of an @archimancy package must name a package in the public
// contract, and every example must typecheck against the packages' source.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(site, '..');
const examples = join(site, 'examples');
const contract = JSON.parse(readFileSync(join(root, 'docs/v0.9-public-contract.json'), 'utf8'));
const publicPackages = new Set(contract.packages.map(entry => entry.name));

const files = [];
const walk = directory => {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (name === 'node_modules') continue;
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name)) files.push(path);
  }
};
walk(examples);

const findings = [];
for (const file of files) {
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/from\s+['"](@archimancy\/[^'"/]+)(?:\/[^'"]*)?['"]/g)) {
    if (!publicPackages.has(match[1])) {
      findings.push(`${relative(root, file)} imports ${match[1]}, which is not in the public contract.`);
    }
  }
}
if (findings.length > 0) {
  console.error(`Documentation examples import non-public packages:\n${findings.map(line => `- ${line}`).join('\n')}`);
  process.exit(1);
}

const tsc = spawnSync(join(root, 'node_modules/.bin/tsc'), ['-p', join(examples, 'tsconfig.json')], { stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);
console.log(`Checked ${files.length} documentation example files.`);
