// Renders reference/diagnostics/ from docs/v0.9-public-contract.json and the authored diagnostic guidance in
// @archimancy/compiler/diagnostics (packages/compiler/dist), the same guidance `archimancy explain` prints.
//
// Brief: one entry per public diagnostic code, on the page of the package that raises it; the code's
// `documentation` URL in the contract names that page and anchor. Codes whose declaration carries guidance
// (what happened, likely cause, how to fix) come first and in full. The others are listed compactly with the
// message their source raises them with, and the page says plainly that they have no guidance yet. Guidance
// is never written here: add it to the diagnostic's declaration in packages/compiler/src/diagnostics.
// The overview lists every code with guidance by package, and the size of each package page.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { code, docsBase, frontmatter, generatedNote, readJson, root, table, text } from './shared.mjs';

const compilerDiagnostics = join(root, 'packages/compiler/dist/diagnostics/index.js');
const referenceUrl = `https://archimancy.com${docsBase}/reference/diagnostics/`;
const sources = '`docs/v0.9-public-contract.json` and the diagnostic guidance in `@archimancy/compiler`';

const effects = {
  none: 'Nothing was changed.',
  partial: 'Some changes may have been applied before the failure.',
  unknown: 'Whether anything was changed is unknown; check before you retry.',
};
const retries = {
  automatic: 'Archimancy retries on its own.',
  afterObjectChange: 'It is retried when the object or its desired state changes.',
  notUntilFixed: 'Running the same command again fails the same way until the cause is fixed.',
  notApplicable: 'Retrying does not apply.',
};

export async function loadDiagnosticGuidance() {
  if (!existsSync(compilerDiagnostics)) {
    throw new Error('packages/compiler/dist is not built. Build the packages (bun run build:packages at the repository root) and rerun.');
  }
  const { diagnosticAdviceForReason } = await import(pathToFileURL(compilerDiagnostics).href);
  return diagnosticAdviceForReason;
}

/** Every diagnostics page as [path under src/content/docs, content]. */
export function renderDiagnosticPages(adviceFor) {
  const contract = readJson('docs/v0.9-public-contract.json');
  const pages = new Map();
  for (const diagnostic of contract.diagnostics) {
    const { page, anchor } = location(diagnostic);
    const entry = { ...diagnostic, anchor, advice: adviceFor(diagnostic.code) };
    if (!pages.has(page)) pages.set(page, { page, owner: diagnostic.owner, entries: [] });
    const group = pages.get(page);
    if (group.owner !== diagnostic.owner) {
      throw new Error(`Diagnostics of ${group.owner} and ${diagnostic.owner} share the page ${page}.`);
    }
    group.entries.push(entry);
  }
  const groups = [...pages.values()].sort((left, right) => left.page.localeCompare(right.page));
  for (const group of groups) group.entries.sort((left, right) => left.code.localeCompare(right.code));
  return [
    ['reference/diagnostics/index.mdx', renderOverview(groups, contract.diagnostics.length)],
    ...groups.map(group => [`reference/diagnostics/${group.page}.mdx`, renderPackagePage(group)]),
  ];
}

/** The page and anchor a code's contract `documentation` URL names. */
function location({ code: diagnosticCode, documentation }) {
  const match = documentation.startsWith(referenceUrl)
    ? /^([a-z0-9][a-z0-9-]*)\/#(diagnostic-[a-z0-9-]+)$/u.exec(documentation.slice(referenceUrl.length))
    : null;
  if (!match) throw new Error(`${diagnosticCode} documents itself at ${documentation}, outside ${referenceUrl}<page>/#<anchor>.`);
  if (match[2] !== `diagnostic-${diagnosticCode.toLowerCase().replaceAll('_', '-')}`) {
    throw new Error(`${diagnosticCode} has the anchor ${match[2]}, which does not follow its code.`);
  }
  return { page: match[1], anchor: match[2] };
}

function ownerName(owner) {
  return owner === 'workspace:cross-package' ? 'several packages' : owner.replace(/^package:/u, '');
}

function pageTitle(group) {
  return group.owner === 'workspace:cross-package' ? 'Diagnostics raised by several packages' : `${ownerName(group.owner)} diagnostics`;
}

function pageLink(group) {
  return `${docsBase}/reference/diagnostics/${group.page}/`;
}

function guided(group) {
  return group.entries.filter(entry => entry.advice);
}

function renderOverview(groups, total) {
  const guidedTotal = groups.reduce((sum, group) => sum + guided(group).length, 0);
  const messages = groups.reduce((sum, group) => sum + group.entries.filter(entry => !entry.advice && entry.message).length, 0);
  const lines = [
    frontmatter('Diagnostics', 'Use this page to look up an Archimancy diagnostic code, see which codes have a written fix, and find the page for each package.'),
    'import { CardGrid, LinkCard } from \'@astrojs/starlight/components\';',
    '',
    generatedNote(sources),
    '',
    `A [diagnostic code](${docsBase}/reference/glossary/#diagnostic-code) is a stable name for the kind of failure,`,
    'such as `AUTHORITY_UNCLASSIFIED_OPERATION`, that most Archimancy errors start with. The code stays the same',
    'from one release to the next, while the message after it describes the one failure you hit. Look a code up',
    'here, or run `archimancy explain <code>`, which prints the same guidance in your terminal.',
    '',
    '## How much guidance there is',
    '',
    `Archimancy raises ${count(total)} diagnostic codes. ${count(guidedTotal)} of them have written guidance: what happened, the`,
    'likely cause, how to fix it, whether anything was changed, and whether running the command again can help.',
    `The other ${count(total - guidedTotal)} codes don't have guidance yet. Their entries show the package that raises them`,
    `and, for ${count(messages)} of them, the message the source raises them with. For the failures you are most likely`,
    `to meet, [Diagnose a failure](${docsBase}/operate/troubleshooting/) goes from the symptom to the fix.`,
    '',
    '## Codes with guidance',
    '',
    'These are the codes with written guidance, grouped by the package that raises them. Each links to its full',
    'entry.',
    '',
  ];
  for (const group of groups) {
    const entries = guided(group);
    if (!entries.length) continue;
    lines.push(`### ${group.owner === 'workspace:cross-package' ? 'Several packages' : code(ownerName(group.owner))}`, '');
    lines.push(table(['Code', 'How to fix'], entries.map(entry => [
      `[${code(entry.code)}](${pageLink(group)}#${entry.anchor})`,
      prose(entry.advice.howToFix),
    ])), '');
  }
  lines.push(
    '## Codes by package',
    '',
    'Every code is listed on the page of the package that raises it. A code raised by more than one package is',
    `on [${pageTitle({ owner: 'workspace:cross-package' })}](${docsBase}/reference/diagnostics/cross-package/).`,
    '',
    table(['Package', 'Codes', 'With guidance'], groups.map(group => [
      `[${group.owner === 'workspace:cross-package' ? 'Several packages' : code(ownerName(group.owner))}](${pageLink(group)})`,
      String(group.entries.length),
      String(guided(group).length),
    ])),
    '',
    '## Next',
    '',
    '<CardGrid>',
    `  <LinkCard title="Diagnose a failure" href="${docsBase}/operate/troubleshooting/" description="Go from an error or a stuck run to its cause and fix." />`,
    `  <LinkCard title="CLI" href="${docsBase}/reference/cli/#archimancy-explain" description="archimancy explain prints a code's guidance in your terminal." />`,
    '</CardGrid>',
    '',
  );
  return lines.join('\n');
}

function renderPackagePage(group) {
  const entries = guided(group);
  const rest = group.entries.filter(entry => !entry.advice);
  const raisedBy = group.owner === 'workspace:cross-package'
    ? 'more than one package raises'
    : `${code(ownerName(group.owner))} raises`;
  const lines = [
    frontmatter(
      pageTitle(group),
      group.owner === 'workspace:cross-package'
        ? 'Use this page to look up a diagnostic code that several Archimancy packages raise: its fix, or its message.'
        : `Use this page to look up a diagnostic code that ${ownerName(group.owner)} raises: its fix, or its message.`,
    ),
    generatedNote(sources),
    '',
    `These are the ${group.entries.length} diagnostic codes ${raisedBy}. ${guidanceSummary(entries.length, rest.length)}`,
    `See [Diagnostics](${docsBase}/reference/diagnostics/) for every package and \`archimancy explain <code>\` for the same`,
    'entries in your terminal.',
    '',
  ];
  if (entries.length) {
    lines.push('## Codes with guidance', '');
    for (const entry of entries) {
      const { advice } = entry;
      lines.push(
        `<a id="${entry.anchor}"></a>`,
        '',
        `### ${code(entry.code)}`,
        '',
        `**What happened.** ${prose(advice.whatHappened)}`,
        '',
        `**Likely cause.** ${prose(advice.likelyCause)}`,
        '',
        `**How to fix.** ${prose(advice.howToFix)}`,
        '',
        `${effects[advice.effects] ?? unknownValue('effects', advice.effects)} ${retries[advice.retry] ?? unknownValue('retry', advice.retry)}`,
        '',
      );
    }
  }
  if (rest.length) {
    lines.push(
      '## Codes without guidance yet',
      '',
      `These codes have no written cause or fix yet. The message is the text the source raises the code with, with`,
      'each value it fills in shown as `…`; a dash means the source raises the code without a message.',
      '',
      table(['Code', 'Message'], rest.map(entry => [
        `<a id="${entry.anchor}"></a>${code(entry.code)}`,
        entry.message ? message(entry.message) : '—',
      ])),
      '',
    );
  }
  return lines.join('\n');
}

function guidanceSummary(withGuidance, without) {
  const listed = 'listed with the message the source raises';
  if (!withGuidance) return `None of them has written guidance yet; ${without === 1 ? `it is ${listed} it` : `they are ${listed} them`} with.`;
  if (!without) return `${withGuidance === 1 ? 'It has' : 'All of them have'} written guidance.`;
  return `${withGuidance} of them ${withGuidance === 1 ? 'has' : 'have'} written guidance; the other ${without} ${without === 1 ? "doesn't have guidance yet and is" : "don't have guidance yet and are"} ${listed} ${without === 1 ? 'it' : 'them'} with.`;
}

function unknownValue(field, value) {
  throw new Error(`Unknown diagnostic ${field} ${JSON.stringify(value)}.`);
}

function count(value) {
  return value.toLocaleString('en-US');
}

/** Authored guidance: markdown, whose code spans stay as written and whose other text is escaped for MDX. */
function prose(value) {
  return String(value).replace(/\s+/gu, ' ').trim().split(/(`[^`]*`)/u)
    .map((part, index) => index % 2 ? part.replace(/\|/gu, '\\|') : mdx(part))
    .join('');
}

function mdx(value) {
  return value.replace(/[\\|{}]/gu, match => `\\${match}`).replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

/** A source message shown as written: markdown characters it may contain are escaped. */
function message(value) {
  return text(value).replace(/[*_[\]`]/gu, match => `\\${match}`);
}
