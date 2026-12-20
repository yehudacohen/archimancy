#!/usr/bin/env node
// Every Mermaid diagram in the docs must parse. The site renders diagrams in
// the reader's browser, so a diagram that does not parse ships as an error
// message in place of the figure, and nothing in the build notices. This
// check parses each ```mermaid block with the same Mermaid bundle the site
// loads, in a headless browser (Mermaid needs a DOM), and names the file and
// line of each failure.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const contentRoot = join(siteRoot, 'src', 'content', 'docs');
const require = createRequire(join(siteRoot, 'package.json'));
const mermaidBundle = join(dirname(require.resolve('mermaid/package.json')), 'dist', 'mermaid.min.js');

function* pages(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* pages(path);
    else if (/\.mdx?$/u.test(entry.name)) yield path;
  }
}

const diagrams = [];
for (const path of pages(contentRoot)) {
  const lines = readFileSync(path, 'utf8').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() !== '```mermaid') continue;
    const start = index + 1;
    const end = lines.findIndex((line, at) => at > index && line.trim().startsWith('```'));
    if (end < 0) {
      diagrams.push({ where: `${relative(siteRoot, path)}:${start}`, source: undefined });
      break;
    }
    diagrams.push({ where: `${relative(siteRoot, path)}:${start}`, source: lines.slice(start, end).join('\n') });
    index = end;
  }
}

// The repository's browser-test package owns the Playwright install.
const { chromium } = createRequire(join(siteRoot, '..', 'packages', 'e2e', 'package.json'))('@playwright/test');
const browser = await chromium.launch();
const failures = [];
try {
  const page = await browser.newPage();
  await page.addScriptTag({ path: mermaidBundle });
  for (const diagram of diagrams) {
    if (diagram.source === undefined) {
      failures.push(`${diagram.where}: the mermaid block is never closed`);
      continue;
    }
    const error = await page.evaluate(async source => {
      try {
        await globalThis.mermaid.parse(source);
        return undefined;
      } catch (caught) {
        return String(caught?.message ?? caught).split('\n').slice(0, 3).join(' ');
      }
    }, diagram.source);
    if (error) failures.push(`${diagram.where}: ${error}`);
  }
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${diagrams.length} Mermaid diagrams do not parse:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`All ${diagrams.length} Mermaid diagrams parse.`);
