import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { archimancyDevelopmentSkills, installArchimancyDevelopmentSkills } from '../src/skills.js';

const source = fileURLToPath(new URL('../skills/archimancy-authoring-review/', import.meta.url));
const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-dev-skill-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('installs the bundled release and adds one pointer while preserving repo guidance', async () => {
  const root = await fixture();
  const customSkill = join(root, '.claude/skills/example/SKILL.md');
  await mkdir(dirname(customSkill), { recursive: true });
  await writeFile(customSkill, 'Repository skill\n');
  const agents = join(root, 'AGENTS.md');
  await writeFile(agents, '# Repository instructions\r\n');

  const result = installArchimancyDevelopmentSkills(root);
  const skill = dirname(result.skillPath);
  const pointer = await readFile(agents, 'utf8');
  expect(pointer).toMatch(/^# Repository instructions\r\n\r\n/);
  expect(pointer).toContain('](.claude/skills/archimancy-authoring-review/SKILL.md)');
  expect(result.release).toBe(archimancyDevelopmentSkills().release);
  expect(await readFile(customSkill, 'utf8')).toBe('Repository skill\n');
  for (const asset of ['SKILL.md', 'references/building-blocks.md', 'scripts/check-public-surface.mjs']) {
    expect(await readFile(join(skill, asset))).toEqual(await readFile(join(source, asset)));
  }
  const stamp = join(skill, '.archimancy-dev-skill.json');
  expect(JSON.parse(await readFile(stamp, 'utf8')).release).toBe(result.release);
  const first = await stat(stamp);
  expect(installArchimancyDevelopmentSkills(root)).toEqual(result);
  expect((await stat(stamp)).ino).toBe(first.ino);
  expect(await readFile(agents, 'utf8')).toBe(pointer);
});

it('updates an older managed skill and removes files retired by the package', async () => {
  const root = await fixture();
  const skill = join(root, '.claude/skills/archimancy-authoring-review');
  await mkdir(skill, { recursive: true });
  const stale = 'Former catalog\n';
  await writeFile(join(skill, 'old.md'), stale);
  await writeFile(join(skill, '.archimancy-dev-skill.json'), JSON.stringify({
    release: '0.8.0',
    files: { 'old.md': createHash('sha256').update(stale).digest('hex') },
  }));
  const result = installArchimancyDevelopmentSkills(root);
  expect(await readFile(result.skillPath)).toEqual(await readFile(join(source, 'SKILL.md')));
  await expect(stat(join(skill, 'old.md'))).rejects.toThrow();
});

it('preserves unmanaged skill content and local edits to an installed skill', async () => {
  const root = await fixture();
  const skill = join(root, '.claude/skills/archimancy-authoring-review');
  await mkdir(skill, { recursive: true });
  const entry = join(skill, 'SKILL.md');
  await writeFile(entry, 'Repository-specific skill\n');
  expect(() => installArchimancyDevelopmentSkills(root)).toThrow('managed outside');
  expect(await readFile(entry, 'utf8')).toBe('Repository-specific skill\n');
  await expect(stat(join(root, 'AGENTS.md'))).rejects.toThrow();

  await rm(skill, { recursive: true });
  installArchimancyDevelopmentSkills(root);
  await writeFile(entry, 'Local addition\n', { flag: 'a' });
  expect(() => installArchimancyDevelopmentSkills(root)).toThrow('contains local changes');
  expect(await readFile(entry, 'utf8')).toContain('Local addition');
});
