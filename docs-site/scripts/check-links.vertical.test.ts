import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deadDocsLinks } from './check-links.mjs';

const base = '';
const sites: string[] = [];

function site(pages: Record<string, string>, redirects: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'docs-links-'));
  sites.push(root);
  const entries = Object.entries(redirects).map(([from, to]) => `    '${from}': '${to}',`).join('\n');
  writeFileSync(join(root, 'astro.config.ts'), `export default {\n  base: '${base}',\n  redirects: {\n${entries}\n  },\n};\n`);
  for (const [path, source] of Object.entries(pages)) {
    const file = join(root, 'src', 'content', 'docs', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  return root;
}

afterEach(() => {
  for (const root of sites.splice(0)) rmSync(root, { recursive: true, force: true });
});

// A generated reference page marks each entry with an explicit id, as the diagnostics pages do.
const diagnosticsPage = '---\ntitle: Archimancy diagnostics\n---\n<a id="diagnostic-application-declared-after-composition"></a>\n### `APPLICATION_DECLARED_AFTER_COMPOSITION`\n';

describe('docs link check', () => {
  it('refuses a hand-written link to an anchor that moved to another page', () => {
    const root = site({
      'reference/diagnostics/index.mdx': '---\ntitle: Diagnostics\n---\nCodes are listed per package.\n',
      'reference/diagnostics/archimancy.mdx': diagnosticsPage,
      'learn/concepts/application-graph.mdx':
        '---\ntitle: The application graph\n---\nSee [`APPLICATION_DECLARED_AFTER_COMPOSITION`](/reference/diagnostics/#diagnostic-application-declared-after-composition).\n',
    });
    expect(deadDocsLinks(root, base)).toEqual([
      {
        where: 'src/content/docs/learn/concepts/application-graph.mdx:4',
        link: '/reference/diagnostics/#diagnostic-application-declared-after-composition',
        reason: 'no anchor #diagnostic-application-declared-after-composition on reference/diagnostics',
      },
    ]);
  });

  it('accepts links to pages, heading slugs, explicit ids, relative paths and redirects', () => {
    const root = site(
      {
        'index.mdx': '---\ntitle: Home\n---\n[Start](learn/start-here/quickstart/#run-archimancy-dev)\n',
        'reference/diagnostics/archimancy.mdx': diagnosticsPage,
        'learn/start-here/quickstart.mdx': '---\ntitle: Quickstart\n---\n## Run `archimancy dev`\n\n[Back](#run-archimancy-dev)\n',
        'learn/concepts/application-graph.mdx': [
          '---',
          'title: The application graph',
          '---',
          '[Code](/reference/diagnostics/archimancy/#diagnostic-application-declared-after-composition)',
          '[Quickstart](../../start-here/quickstart/)',
          '<a href="/old/quickstart/#run-archimancy-dev">Moved</a>',
          '[External](https://example.com/#anything)',
          '```ts',
          '// [not a link](/missing/)',
          '```',
          'Inline `[not a link](/missing/)` stays code.',
        ].join('\n'),
      },
      { '/old/quickstart': `${base}/learn/start-here/quickstart` },
    );
    expect(deadDocsLinks(root, base)).toEqual([]);
  });

  it('refuses a link to a missing page and to a missing anchor on the same page', () => {
    const root = site({
      'learn/start-here/quickstart.mdx': '---\ntitle: Quickstart\n---\n## Install\n\n[Gone](/learn/gone/)\n[Here](#instal)\n',
    });
    expect(deadDocsLinks(root, base).map(({ link, reason }: { link: string; reason: string }) => `${link} ${reason}`)).toEqual([
      '/learn/gone/ no such page',
      '#instal no anchor #instal on learn/start-here/quickstart',
    ]);
  });
});
