import type { APIRoute, GetStaticPaths } from 'astro';
import { type DocsEntry, orderedPages, pageMarkdown } from '../lib/page-markdown';

/** Each page's markdown twin: the page URL with `.md` added. */
export const getStaticPaths: GetStaticPaths = async () =>
  (await orderedPages()).map(page => ({ params: { slug: page.id }, props: { page } }));

export const GET: APIRoute<{ page: DocsEntry }> = ({ props }) =>
  new Response(pageMarkdown(props.page), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
