// Generates the reference pages that are derived from source: packages, CLI, configuration, the provider
// catalog and the diagnostics. `--check` regenerates in memory and fails when a committed page differs, so stale
// pages cannot merge. Each page's brief is at the top of its module in scripts/reference/.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { renderBuiltOn } from './reference/built-on.mjs';
import { renderCli } from './reference/cli.mjs';
import { renderConfiguration } from './reference/configuration.mjs';
import { loadDiagnosticGuidance, renderDiagnosticPages } from './reference/diagnostics.mjs';
import { renderPackages } from './reference/packages.mjs';
import { renderProviderCatalog } from './reference/providers.mjs';
import { renderRulesForAgents } from './reference/rules-for-agents.mjs';
import { root, site } from './reference/shared.mjs';

const docs = join(site, 'src/content/docs');
const diagnosticGuidance = await loadDiagnosticGuidance();
const pages = [
  ['about/built-on.mdx', renderBuiltOn()],
  ['agents/rules-for-agents.mdx', renderRulesForAgents()],
  ['reference/packages.mdx', renderPackages()],
  ['reference/cli.mdx', renderCli()],
  ['reference/configuration.mdx', renderConfiguration()],
  ['reference/provider-catalog.mdx', renderProviderCatalog()],
  ...renderDiagnosticPages(diagnosticGuidance),
];

const check = process.argv.includes('--check');
const stale = [];
// A public reference says what something does, never which repository file implements it.
const sourcePath = /(?<![\w/.-])packages\/[\w@.-]+\/(?:src|dist|test|skills)\b/u;
const leaking = pages.filter(([, rendered]) => sourcePath.test(rendered)).map(([page]) => page);
if (leaking.length) {
  console.error(`Generated reference pages show repository source paths:\n${leaking.map(page => `- ${page}`).join('\n')}\nDescribe the setting from its declaration instead of printing where it is read.`);
  process.exit(1);
}
// The diagnostics directory holds only generated pages; a page for a package that no longer raises a code goes.
const generatedDiagnostics = new Set(pages.map(([page]) => page).filter(page => page.startsWith('reference/diagnostics/')));
const diagnosticsDirectory = join(docs, 'reference/diagnostics');
const committedDiagnostics = existsSync(diagnosticsDirectory) ? readdirSync(diagnosticsDirectory, { withFileTypes: true }) : [];
for (const file of committedDiagnostics.filter(entry => entry.isFile())) {
  const page = `reference/diagnostics/${file.name}`;
  if (generatedDiagnostics.has(page)) continue;
  if (check) stale.push(relative(root, join(docs, page)));
  else {
    rmSync(join(docs, page));
    console.log(`Removed ${relative(root, join(docs, page))}.`);
  }
}
for (const [page, rendered] of pages) {
  const path = join(docs, page);
  const content = `${rendered.trimEnd()}\n`;
  let current;
  try {
    current = readFileSync(path, 'utf8');
  } catch {
    current = undefined;
  }
  if (current === content) continue;
  if (check) {
    stale.push(relative(root, path));
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    console.log(`Wrote ${relative(root, path)}.`);
  }
}

if (stale.length) {
  console.error(`Generated reference pages are out of date:\n${stale.map(path => `- ${path}`).join('\n')}\nRun \`bun run generate:reference\` in docs-site and commit the result.`);
  process.exit(1);
}
console.log(check ? `Checked ${pages.length} generated reference pages.` : `Generated ${pages.length} reference pages.`);
