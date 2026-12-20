import type { APIRoute } from 'astro';
import { base, orderedPages, pageUrl, site } from '../lib/page-markdown';

/** The llms.txt index: every page with its routing sentence, linking to the page's markdown twin. */
export const GET: APIRoute = async () => {
  const pages = await orderedPages();
  const sections = new Map<string, string[]>();
  for (const page of pages) {
    const section = page.id === 'index' ? 'Start' : (page.id.split('/')[0] ?? 'Other');
    const heading = section.replace(/-/gu, ' ').replace(/^\w/u, letter => letter.toUpperCase());
    const markdown = page.id === 'index' ? `${base}/index.md` : `${pageUrl(page).replace(/\/$/u, '')}.md`;
    const lines = sections.get(heading) ?? [];
    lines.push(`- [${page.data.title}](${site}${markdown})${page.data.description ? `: ${page.data.description}` : ''}`);
    sections.set(heading, lines);
  }
  const body = [
    '# Archimancy',
    '',
    '> Archimancy: one program, many processes, your infrastructure. An open-source TypeScript framework for describing a distributed application as one program composed from building blocks (models, queries, workflows, events, agents). For each environment, a profile injects a runtime assembled from the infrastructure you choose (the Local runtime on your machine, Kubernetes, AWS EKS). The compiler groups the program into a few processes, and the program stays one connected codebase a coding agent can follow.',
    '',
    `Every page is also available as markdown by adding \`.md\` to its URL. The whole site in one file: ${site}${base}/llms-full.txt`,
    '',
    ...[...sections].flatMap(([heading, lines]) => [`## ${heading}`, '', ...lines, '']),
  ].join('\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
