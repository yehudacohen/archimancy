// typecast-file-boundary: The documentation gate owns this static checked-in path/content contract and narrows it only for deterministic iteration.
import { readFile } from 'node:fs/promises';

// The documentation site's structural contract. Page content is checked by docs-site's own gates
// (check:examples assembles and tests every example; check:reference regenerates the reference pages).
const docsRoot = 'docs-site/src/content/docs';
const config = await readFile('docs-site/astro.config.ts', 'utf8');
const findings: string[] = [];

for (const expected of ["site: 'https://archimancy.com'", "light: './src/assets/brand/archimancy-logo-light.svg'", "dark: './src/assets/brand/archimancy-logo-dark.svg'"]) {
  if (!config.includes(expected)) {
    findings.push(`V09_DOCUMENTATION_SITE_INVALID: Astro configuration must contain ${JSON.stringify(expected)}.`);
  }
}
for (const forbidden of ["base: '/docs/preview/v0.9'", "content: 'noindex,nofollow'"]) {
  if (config.includes(forbidden)) {
    findings.push(`V09_DOCUMENTATION_SITE_INVALID: Astro configuration must not keep preview setting ${JSON.stringify(forbidden)}.`);
  }
}

// Every sidebar entry has a finished page: it exists and no stub brief is left in it.
const slugs = [...config.matchAll(/slug: '([^']+)'/gu)].map(match => match[1] ?? '');
if (slugs.length === 0) findings.push('V09_DOCUMENTATION_SITE_INVALID: the sidebar lists no pages.');
const readPage = async (slug: string) => {
  for (const extension of ['.mdx', '.md', '/index.mdx', '/index.md']) {
    try {
      return await readFile(`${docsRoot}/${slug}${extension}`, 'utf8');
    } catch {
      // try the next form
    }
  }
  return undefined;
};
for (const slug of slugs) {
  const source = await readPage(slug);
  if (source === undefined) {
    findings.push(`V09_DOCUMENTATION_PAGE_MISSING: ${slug}`);
  } else if (source.includes(':::note[Page brief]')) {
    findings.push(`V09_DOCUMENTATION_PAGE_UNFINISHED: ${slug} is still a stub.`);
  }
}

// Building-block pages teach with code: at least one TypeScript example and three sections.
for (const slug of slugs.filter(slug => slug.startsWith('building-blocks/') && !slug.endsWith('/overview') && slug !== 'building-blocks/choose')) {
  const source = await readPage(slug);
  if (source === undefined) continue;
  const examples = (source.match(/```ts\b/gu)?.length ?? 0) + (source.match(/<Code\b[^>]*lang="tsx?"/gu)?.length ?? 0);
  const sections = source.match(/^## /gmu)?.length ?? 0;
  if (examples < 1) findings.push(`V09_DOCUMENTATION_EXAMPLES_MISSING: ${slug} has no TypeScript example.`);
  if (sections < 3) findings.push(`V09_DOCUMENTATION_SECTIONS_MISSING: ${slug} has ${sections} sections; expected at least 3.`);
}

const examplesStart = await readFile(`${docsRoot}/learn/start-here/choose-a-starting-point.mdx`, 'utf8');
if (/```sh\s+bun create archimancy\s+```/u.test(examplesStart) || examplesStart.includes('Choose Agentic Start in the prompt')) {
  findings.push('V09_DOCUMENTATION_CREATE_COMMAND_STALE: Agentic Start documentation must show the required project name and must not invent an interactive template prompt.');
}

if (findings.length > 0) {
  throw new Error(`v0.9 documentation check failed:\n${findings.map(finding => `- ${finding}`).join('\n')}`);
}

console.log(JSON.stringify({
  release: '0.1.0',
  siteBase: '/',
  pages: slugs.length,
}, null, 2));
