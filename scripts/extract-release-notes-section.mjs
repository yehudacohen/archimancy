import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const GITHUB_RELEASE_BODY_MAX_CHARS = 125_000;

export function extractReleaseNotesSection(markdown, tag, options = {}) {
  if (typeof tag !== 'string' || tag.trim() === '' || /[\r\n]/u.test(tag)) {
    throw new Error(`Invalid release tag: ${JSON.stringify(tag)}.`);
  }
  const normalizedTag = tag.trim();
  const maxChars = options.maxChars ?? GITHUB_RELEASE_BODY_MAX_CHARS;
  const normalized = markdown.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
  const lines = normalized.split('\n');
  const targetHeading = `## ${normalizedTag}`;

  let inFence = false;
  let matchCount = 0;
  let startIndex = -1;
  let endIndex = lines.length;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^(?:```|~~~)/u.test(line.trimStart())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (line.startsWith('## ')) {
      if (startIndex !== -1 && endIndex === lines.length) {
        endIndex = i;
      }
      if (line.trimEnd() === targetHeading) {
        matchCount += 1;
        if (matchCount === 1) {
          startIndex = i;
        }
      }
    }
  }

  if (matchCount === 0 || startIndex === -1) {
    throw new Error(`Missing release notes section for "${normalizedTag}".`);
  }
  if (matchCount > 1) {
    throw new Error(`Duplicate release notes section for "${normalizedTag}" (${matchCount} headings found).`);
  }

  const body = lines.slice(startIndex + 1, endIndex).join('\n').trim();
  if (body.length === 0) {
    throw new Error(`Release notes section for "${normalizedTag}" is empty.`);
  }

  const section = `${targetHeading}\n\n${body}\n`;
  if (section.length > maxChars) {
    throw new Error(
      `Release notes section for "${normalizedTag}" exceeds GitHub's ${maxChars}-character limit (${section.length} characters).`,
    );
  }
  return section;
}

function parseCliArgs(argv) {
  const positional = [];
  let outputPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--output') {
      outputPath = argv[i + 1];
      if (!outputPath) throw new Error('Missing file path after --output.');
      i += 1;
    } else if (arg?.startsWith('--output=')) {
      outputPath = arg.slice('--output='.length);
      if (!outputPath) throw new Error('Missing file path after --output=.');
    } else if (arg !== undefined) {
      positional.push(arg);
    }
  }
  const [tag, inputPath = 'RELEASE_NOTES.md'] = positional;
  if (!tag || positional.length > 2) {
    throw new Error('Usage: node scripts/extract-release-notes-section.mjs <tag> [release-notes-path] [--output <path>]');
  }
  return { tag, inputPath, outputPath };
}

function main() {
  const { tag, inputPath, outputPath } = parseCliArgs(process.argv.slice(2));
  const markdown = readFileSync(inputPath, 'utf8');
  const section = extractReleaseNotesSection(markdown, tag);
  if (outputPath) {
    writeFileSync(outputPath, section, 'utf8');
  } else {
    process.stdout.write(section);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
