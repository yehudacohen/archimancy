import { createHash } from 'node:crypto';
import {
  appendFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const authoringEntrypoint = 'skills/archimancy-authoring-review/SKILL.md';
const markerName = '.archimancy-dev-skill.json';
const pointerStart = '<!-- archimancy-development-skill:start -->';
const pointer = [
  pointerStart,
  '## Archimancy authoring',
  '',
  `For Archimancy work, read the [authoring and review skill](.claude/${authoringEntrypoint}) and its building-blocks catalog before implementing or reviewing a capability.`,
  '<!-- archimancy-development-skill:end -->',
].join('\n');

function installedRelease(): string {
  const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  if (typeof version !== 'string' || !version) throw new Error('Expected an installed @archimancy/dev version.');
  return version;
}

export interface ArchimancyDevelopmentSkillCatalog {
  readonly apiVersion: 'archimancy.devSkills/v1alpha1';
  readonly release: string;
  readonly topics: readonly { readonly id: string; readonly publicPackages: readonly string[]; readonly introspection: readonly string[]; readonly guidance?: readonly string[]; readonly entrypoint?: string }[];
}

/** Catalog labels do not attest that a consumer has installed or qualified this release. */
export function archimancyDevelopmentSkills(release = installedRelease()): ArchimancyDevelopmentSkillCatalog {
  return {
    apiVersion: 'archimancy.devSkills/v1alpha1', release,
    topics: [
      { id: 'authoring-and-review', publicPackages: ['@archimancy/archimancy', '@archimancy/testing', '@archimancy/dev'], introspection: ['operation-catalog', 'application-graph', 'application-plan'], entrypoint: authoringEntrypoint, guidance: [
        'Find the capability in references/building-blocks.md before writing code. Fix reusable gaps in Archimancy with a neutral regression test.',
        'The entrypoint is relative to the installed @archimancy/dev package root. Read its bundled references and verify the exact consumer artifact before selecting APIs; the release label alone is not compatibility evidence.',
      ] },
      { id: 'models-and-events', publicPackages: ['@archimancy/archimancy'], introspection: ['application.explain', 'operation-catalog', 'application-graph'], guidance: [
        'Model.find keeps its 1..101 bound. Use Model.findPage({where,limit,cursor}) for 1..100 raw-row pages only inside the same active Model.edit participant transaction; opaque cursors cannot be copied or transferred.',
        'Applications own total quotas and overflow decisions. READ COMMITTED pages need an authored lock contract followed by all competing writers for a consistent rowset; see docs/native-participant-paging.md.',
      ] },
      { id: 'workflows-schedules-actors', publicPackages: ['@archimancy/archimancy'], introspection: ['application-plan', 'runtime-access'] },
      { id: 'profiles-and-targets', publicPackages: ['@archimancy/deployment-contract'], introspection: ['target-compatibility', 'provider-guarantees', 'application-plan'] },
      { id: 'agentic-start', publicPackages: ['@archimancy/start-agentic'], introspection: ['package-catalog', 'generated-route-inventory'] },
    ],
  };
}

function skillEntries(directory: string) {
  const entries = new Map<string, string | null>();
  for (const entry of readdirSync(directory, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(directory, path).split(sep).join('/');
    if (name === markerName) continue;
    if (!entry.isDirectory() && !entry.isFile()) throw new Error(`Unsupported skill asset: ${name}`);
    entries.set(name, entry.isFile() ? path : null);
  }
  return entries;
}

function fingerprint(entries: ReadonlyMap<string, string | null>) {
  return Object.fromEntries([...entries.keys()].sort().map(name => {
    const path = entries.get(name);
    return [name, path ? createHash('sha256').update(readFileSync(path)).digest('hex') : null];
  }));
}

function previousSkill(directory: string) {
  const marker = join(directory, markerName);
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Existing skill at ${directory} is managed outside @archimancy/dev.`);
  }
  const { files, release } = JSON.parse(readFileSync(marker, 'utf8'));
  const entries = skillEntries(directory);
  if (!files || Object.keys(files).length !== entries.size || [...entries.keys()].some(name => !Object.hasOwn(files, name))
    || JSON.stringify(files) !== JSON.stringify(fingerprint(entries))) {
    throw new Error(`Existing skill at ${directory} contains local changes.`);
  }
  return { files, release };
}

/**
 * Install the bundled authoring skill into a consumer repository and register it in AGENTS.md.
 * Re-run from the consumer's installed package after upgrading @archimancy/dev.
 */
export function installArchimancyDevelopmentSkills(projectRoot = process.cwd()): {
  readonly release: string;
  readonly skillPath: string;
  readonly instructionsPath: string;
} {
  const root = resolve(projectRoot);
  const release = archimancyDevelopmentSkills().release;
  const source = dirname(join(packageRoot, authoringEntrypoint));
  const skillPath = join(root, '.claude', authoringEntrypoint);
  const destination = dirname(skillPath);
  const skills = dirname(destination);
  const instructionsPath = join(root, 'AGENTS.md');
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Expected an existing repository directory: ${root}`);
  }
  const existing = lstatSync(instructionsPath, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error(`Expected a regular file: ${instructionsPath}`);
  const instructions = existing ? readFileSync(instructionsPath, 'utf8') : '';
  if (instructions.includes(pointerStart) && !instructions.replaceAll('\r\n', '\n').includes(pointer)) {
    throw new Error(`Existing Archimancy instructions in ${instructionsPath} contain local changes.`);
  }

  for (const directory of [dirname(skills), skills, destination]) {
    const stats = lstatSync(directory, { throwIfNoEntry: false });
    if (stats && !stats.isDirectory()) throw new Error(`Expected a real directory: ${directory}`);
  }
  const prior = lstatSync(destination, { throwIfNoEntry: false }) ? previousSkill(destination) : undefined;
  const files = fingerprint(skillEntries(source));
  if (prior?.release !== release || JSON.stringify(prior.files) !== JSON.stringify(files)) {
    mkdirSync(skills, { recursive: true });
    const stage = mkdtempSync(join(skills, '.archimancy-skill-'));
    const replacement = join(stage, 'next');
    const backup = join(stage, 'previous');
    let installed = false;
    try {
      cpSync(source, replacement, { recursive: true, force: false, errorOnExist: true });
      writeFileSync(join(replacement, markerName), `${JSON.stringify({ release, files }, null, 2)}\n`, { flag: 'wx' });
      if (prior) renameSync(destination, backup);
      try {
        renameSync(replacement, destination);
        installed = true;
      } catch (error) {
        if (prior && !lstatSync(destination, { throwIfNoEntry: false })) renameSync(backup, destination);
        throw error;
      }
    } finally {
      // Retain the previous installation if a concurrent write prevented restoring it.
      if (installed || !lstatSync(backup, { throwIfNoEntry: false })) rmSync(stage, { recursive: true, force: true });
    }
  }

  if (!instructions.includes(pointerStart)) {
    const newline = instructions.includes('\r\n') ? '\r\n' : '\n';
    const separator = instructions ? (instructions.endsWith('\n') ? newline : newline + newline) : '';
    appendFileSync(instructionsPath, separator + pointer.replaceAll('\n', newline) + newline);
  }
  return { release, skillPath, instructionsPath };
}
