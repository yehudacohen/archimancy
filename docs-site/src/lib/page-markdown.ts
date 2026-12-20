// Plain-markdown versions of the documentation pages, for llms.txt, llms-full.txt and each page's .md twin.
// Checked examples imported with `?raw` are inlined where the page renders them with <Code>.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { type CollectionEntry, getCollection } from 'astro:content';

export const base = '';
export const site = 'https://archimancy.com';

export type DocsEntry = CollectionEntry<'docs'>;

/** Pages in reading order: the sidebar's section order, then by path within a section. */
const sectionOrder = ['index', 'learn', 'building-blocks', 'runtimes', 'deploy', 'operate', 'test', 'extend', 'agents', 'reference', 'about'];

export async function orderedPages(): Promise<DocsEntry[]> {
  const pages = (await getCollection('docs')).filter(page => !page.data.draft);
  const rank = (page: DocsEntry) => {
    const index = sectionOrder.indexOf(page.id.split('/')[0] ?? '');
    return index === -1 ? sectionOrder.length : index;
  };
  return pages.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id, 'en'));
}

export function pageUrl(page: DocsEntry): string {
  return page.id === 'index' ? `${base}/` : `${base}/${page.id}/`;
}

/** The page as markdown: frontmatter title and description, imports removed, examples inlined. */
export function pageMarkdown(page: DocsEntry): string {
  const body = page.body ?? '';
  const raw = new Map<string, string>();
  const source = page.filePath ? resolve(page.filePath) : undefined;
  const withoutImports = body.replace(/^import\s+(\w+)\s+from\s+'([^']+)\?raw';\s*$/gmu, (_line, name: string, path: string) => {
    if (source) {
      try {
        raw.set(name, readFileSync(resolve(dirname(source), path), 'utf8'));
      } catch {
        // A missing example fails the page build itself; leave the reference out here.
      }
    }
    return '';
  }).replace(/^import\s+[^;]+;\s*$/gmu, '');
  const inlined = withoutImports.replace(/<Code\s+([^>]*?)\/>/gu, (tag, attributes: string) => {
    const code = /code=\{(\w+)\}/u.exec(attributes)?.[1];
    const lang = /lang="([^"]+)"/u.exec(attributes)?.[1] ?? '';
    const title = /title="([^"]+)"/u.exec(attributes)?.[1];
    const text = code ? raw.get(code) : undefined;
    if (text === undefined) return tag;
    return `\`\`\`${lang}${title ? ` title="${title}"` : ''}\n${text.trimEnd()}\n\`\`\``;
  });
  const description = page.data.description ? `\n> ${page.data.description}\n` : '';
  return `# ${page.data.title}\n${description}\n${plainComponents(inlined).replace(/\n{3,}/gu, '\n\n').trim()}\n`;
}

const attribute = (attributes: string, name: string) => new RegExp(`${name}="([^"]*)"`, 'u').exec(attributes)?.[1];

/** Starlight components as the markdown a reader of the raw text would expect. */
function plainComponents(markdown: string): string {
  return markdown
    .replace(/\{\/\*[\s\S]*?\*\/\}/gu, '')
    .replace(/<Badge\s+([^>]*?)\/>/gu, (_tag, attributes: string) => `**${attribute(attributes, 'text') ?? ''}**`)
    .replace(/<Aside([^>]*)>\s*([\s\S]*?)\s*<\/Aside>/gu, (_tag, attributes: string, body: string) => {
      const title = attribute(attributes, 'title') ?? (attribute(attributes, 'type') ?? 'note').replace(/^\w/u, letter => letter.toUpperCase());
      return `> **${title}:** ${body.trim().split('\n').join('\n> ')}`;
    })
    .replace(/<TabItem\s+([^>]*?)>/gu, (_tag, attributes: string) => `**${attribute(attributes, 'label') ?? ''}**\n`)
    .replace(/<LinkCard\s+([^>]*?)\/>/gu, (_tag, attributes: string) => {
      const description = attribute(attributes, 'description');
      return `- [${attribute(attributes, 'title') ?? ''}](${attribute(attributes, 'href') ?? ''})${description ? `: ${description}` : ''}`;
    })
    .replace(/<Card\s+([^>]*?)>/gu, (_tag, attributes: string) => `**${attribute(attributes, 'title') ?? ''}**\n`)
    .replace(/<\/?(Tabs|TabItem|CardGrid|Card|Steps|FileTree)\b[^>]*>/gu, '');
}
