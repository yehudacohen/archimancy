import type { APIRoute } from 'astro';
import { orderedPages, pageMarkdown, pageUrl, site } from '../lib/page-markdown';

/** Every page as markdown, in reading order, for agents that load the whole site at once. */
export const GET: APIRoute = async () => {
  // The per-package diagnostics pages list every code; agents fetch the page by the URL `archimancy explain` prints.
  const pages = (await orderedPages()).filter(page => !page.id.startsWith('reference/diagnostics/'));
  const body = pages.map(page => `<!-- ${site}${pageUrl(page)} -->\n${pageMarkdown(page)}`).join('\n---\n\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
