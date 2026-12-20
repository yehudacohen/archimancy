#!/usr/bin/env node
// Every link between docs pages must reach a page, and its #fragment an anchor on that page. The site build
// does not notice a link to a removed page or anchor, so it ships as a dead link. This check reads the page
// sources, without building the site: a page's anchors are its heading slugs (as the site makes them) and its
// explicit `id="..."` attributes, which is how the generated reference pages mark each entry. It covers
// hand-written and generated pages alike, follows the site's redirects, and names the file and line of each
// dead link.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptSiteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
// The slugger Astro's Markdown pipeline gives headings their ids with, reached through Astro itself.
const astroRequire = createRequire(createRequire(join(scriptSiteRoot, 'package.json')).resolve('astro/package.json'));
const markdownRequire = createRequire(astroRequire.resolve('@astrojs/markdown-remark'));
const { default: GithubSlugger } = await import(pathToFileURL(markdownRequire.resolve('github-slugger')).href);

function* pageFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* pageFiles(path);
    else if (/\.mdx?$/u.test(entry.name)) yield path;
  }
}

/** A page's route below the base: `learn/start-here/quickstart`, or '' for the home page. */
function routeOf(contentRoot, path) {
  const route = relative(contentRoot, path).split(sep).join('/').replace(/\.mdx?$/u, '');
  return route === 'index' ? '' : route.replace(/\/index$/u, '');
}

/** Blank out fenced code, frontmatter and inline code, keeping line numbers, so links in examples are not read. */
function proseOf(source) {
  const lines = source.split('\n');
  let fence;
  let frontmatter = lines[0] === '---';
  return lines.map((line, index) => {
    if (frontmatter) {
      if (index > 0 && line === '---') frontmatter = false;
      return '';
    }
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return '';
    }
    if (marker) {
      fence = marker;
      return '';
    }
    return line.replace(/`[^`]*`/gu, '``');
  });
}

/** A heading's text as the reader sees it, which the site slugs: markup stripped, link text kept. */
function headingText(markdown) {
  return markdown
    .replace(/<[^>]+>/gu, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[`*_~]/gu, '')
    .replace(/\\(.)/gu, '$1')
    .trim();
}

function anchorsOf(source) {
  const anchors = new Set();
  const slugger = new GithubSlugger();
  let fence;
  for (const line of source.split('\n')) {
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/u.exec(line);
    if (heading) anchors.add(slugger.slug(headingText(heading[1])));
    for (const id of line.matchAll(/\bid=["']([^"']+)["']/gu)) anchors.add(id[1]);
  }
  return anchors;
}

function redirectsOf(siteRoot, base) {
  const config = readFileSync(join(siteRoot, 'astro.config.ts'), 'utf8');
  const block = /redirects:\s*\{([^}]*)\}/u.exec(config)?.[1] ?? '';
  const redirects = new Map();
  for (const entry of block.matchAll(/'([^']+)'\s*:\s*'([^']+)'/gu)) {
    const dest = base ? entry[2].replace(base, '') : entry[2];
    redirects.set(entry[1].replace(/^\/|\/$/gu, ''), dest.replace(/^\/|\/$/gu, ''));
  }
  return redirects;
}

/**
 * Returns the dead links in the docs under `siteRoot`, as `{ where, link, reason }`, in page order.
 * `base` is the site's base path, the prefix every absolute docs link carries (empty string for root `/`).
 */
export function deadDocsLinks(siteRoot, base = '') {
  return checkDocsLinks(siteRoot, base).dead;
}

function checkDocsLinks(siteRoot, base) {
  const contentRoot = join(siteRoot, 'src', 'content', 'docs');
  const pages = new Map();
  for (const path of pageFiles(contentRoot)) {
    const source = readFileSync(path, 'utf8');
    pages.set(routeOf(contentRoot, path), { path, source, anchors: undefined });
  }
  const redirects = redirectsOf(siteRoot, base);
  const anchorsAt = (route) => {
    const page = pages.get(route);
    page.anchors ??= anchorsOf(page.source);
    return page.anchors;
  };
  const dead = [];
  let checked = 0;
  for (const [route, page] of pages) {
    const pageUrl = new URL(`https://docs.invalid${base}/${route ? `${route}/` : ''}`);
    const lines = proseOf(page.source);
    lines.forEach((line, index) => {
      const targets = [
        ...[...line.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu)].map((match) => match[1]),
        ...[...line.matchAll(/\bhref=["']([^"']+)["']/gu)].map((match) => match[1]),
      ];
      for (const link of targets) {
        if (/^[a-z][a-z0-9+.-]*:/iu.test(link) || link.startsWith('//')) continue;
        const resolved = new URL(link, pageUrl);
        let target;
        if (link.startsWith('#')) target = route;
        else {
          if (!resolved.pathname.startsWith(`${base}/`) && resolved.pathname !== base) continue;
          target = decodeURIComponent(resolved.pathname.slice(base.length)).replace(/^\/|\/$/gu, '');
          // Assets (a file with an extension) are not pages.
          if (/\.[a-z0-9]+$/iu.test(target) && !pages.has(target)) continue;
          target = redirects.get(target) ?? target;
        }
        checked += 1;
        const where = `${relative(siteRoot, page.path)}:${index + 1}`;
        if (!pages.has(target)) {
          dead.push({ where, link, reason: 'no such page' });
          continue;
        }
        const fragment = decodeURIComponent(resolved.hash.slice(1));
        if (fragment && !anchorsAt(target).has(fragment)) dead.push({ where, link, reason: `no anchor #${fragment} on ${target || 'the home page'}` });
      }
    });
  }
  return { dead, checked, pages: pages.size };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { dead, checked, pages } = checkDocsLinks(scriptSiteRoot, '');
  for (const { where, link, reason } of dead) console.error(`${where}: ${link}: ${reason}`);
  if (dead.length > 0) {
    console.error(`${dead.length} dead docs link(s).`);
    process.exit(1);
  }
  console.log(`Every docs link reaches its page and anchor: ${checked} links in ${pages} pages.`);
}
