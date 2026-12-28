import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractReleaseNotesSection, GITHUB_RELEASE_BODY_MAX_CHARS } from './extract-release-notes-section.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const SAMPLE = [
  '<!-- leading comment -->',
  '',
  '## v0.1.5',
  '',
  '- First entry.',
  '',
  '### Upgrade',
  '',
  '- Run migrations.',
  '```md',
  '## not a real heading',
  '```',
  '- Still inside v0.1.5.',
  '',
  '## v0.1.4',
  '',
  '- Middle entry.',
  '',
  '## v0.1.3',
  '',
  '- Final entry.',
  '',
].join('\n');

test('extracts the first section including nested subheadings and fenced ## lines', () => {
  const section = extractReleaseNotesSection(SAMPLE, 'v0.1.5');
  assert.equal(
    section,
    [
      '## v0.1.5',
      '',
      '- First entry.',
      '',
      '### Upgrade',
      '',
      '- Run migrations.',
      '```md',
      '## not a real heading',
      '```',
      '- Still inside v0.1.5.',
      '',
    ].join('\n'),
  );
});

test('extracts a middle section stopping at the next ## heading', () => {
  assert.equal(extractReleaseNotesSection(SAMPLE, 'v0.1.4'), '## v0.1.4\n\n- Middle entry.\n');
});

test('extracts the last section to EOF', () => {
  assert.equal(extractReleaseNotesSection(SAMPLE, 'v0.1.3'), '## v0.1.3\n\n- Final entry.\n');
});

test('normalizes CRLF line endings', () => {
  const crlf = SAMPLE.replaceAll('\n', '\r\n');
  assert.equal(extractReleaseNotesSection(crlf, 'v0.1.4'), '## v0.1.4\n\n- Middle entry.\n');
});

test('matches exact headings only (does not match v0.1.50 or v0.1.5-rc.1)', () => {
  const markdown = [
    '## v0.1.50',
    '',
    '- Wrong patch.',
    '',
    '## v0.1.5-rc.1',
    '',
    '- Wrong prerelease.',
    '',
  ].join('\n');
  assert.throws(() => extractReleaseNotesSection(markdown, 'v0.1.5'), /Missing release notes section for "v0\.1\.5"/u);
});

test('fails closed on missing section', () => {
  assert.throws(() => extractReleaseNotesSection(SAMPLE, 'v9.9.9'), /Missing release notes section for "v9\.9\.9"/u);
});

test('fails closed on duplicate sections', () => {
  const duplicated = `${SAMPLE}\n## v0.1.4\n\n- Duplicate.\n`;
  assert.throws(() => extractReleaseNotesSection(duplicated, 'v0.1.4'), /Duplicate release notes section for "v0\.1\.4"/u);
});

test('fails closed on heading-only empty section', () => {
  const empty = ['## v0.1.5', '   ', '', '## v0.1.4', '', '- Has content.'].join('\n');
  assert.throws(() => extractReleaseNotesSection(empty, 'v0.1.5'), /Release notes section for "v0\.1\.5" is empty/u);
});

test('fails closed when section exceeds GitHub release body character limit', () => {
  const oversized = `## v0.1.5\n\n${'a'.repeat(GITHUB_RELEASE_BODY_MAX_CHARS)}\n`;
  assert.throws(() => extractReleaseNotesSection(oversized, 'v0.1.5'), /exceeds GitHub's 125000-character limit/u);
});

test('extracts v0.1.5 cleanly from the repository RELEASE_NOTES.md under the GitHub limit', () => {
  const releaseNotes = readFileSync(join(repoRoot, 'RELEASE_NOTES.md'), 'utf8');
  const section = extractReleaseNotesSection(releaseNotes, 'v0.1.5');
  assert.ok(section.startsWith('## v0.1.5\n\n'));
  assert.ok(section.length > 0 && section.length <= GITHUB_RELEASE_BODY_MAX_CHARS);
  assert.ok(!section.includes('\n## v0.1.4\n'));
});
