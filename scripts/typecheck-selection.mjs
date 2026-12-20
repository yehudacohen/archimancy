import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** The `.ts` files under `directory`, sorted: the files the script shards partition. */
export function collectTypeScriptFiles(directory) {
  const output = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...collectTypeScriptFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.ts')) output.push(path);
  }
  return output.sort();
}

export function partition(values, count) {
  const shards = Array.from({ length: Math.min(count, values.length) }, () => []);
  for (const [index, value] of values.entries()) shards[index % shards.length].push(value);
  return shards;
}

// A change to any of these can change every unit's result.
const fullCheckPatterns = [
  [/^tsconfig[^/]*$/u, 'root tsconfig'],
  [/(^|\/)package\.json$/u, 'package manifest'],
  [/^bun\.lock$/u, 'lockfile'],
  [/^scripts\/typecheck-[^/]*$/u, 'typecheck runner'],
];

const workspaceImport = /@archimancy\/([a-z0-9-]+)|(?:\.\.\/)+([a-z0-9-]+)\/(?:src|test)\//gu;

function packageNames(root) {
  return readdirSync(join(root, 'packages'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

function packageSources(directory) {
  const output = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...packageSources(path));
    else if (/\.tsx?$/u.test(entry.name)) output.push(path);
  }
  return output;
}

/** For each package, the other workspace packages its TypeScript imports. */
function dependencies(root, names) {
  const known = new Set(names);
  return new Map(names.map((name) => {
    const imported = new Set();
    for (const file of packageSources(join(root, 'packages', name))) {
      for (const match of readFileSync(file, 'utf8').matchAll(workspaceImport)) {
        const target = match[1] ?? match[2];
        if (target && target !== name && known.has(target)) imported.add(target);
      }
    }
    return [name, imported];
  }));
}

/**
 * Which typecheck units a change needs. A package is checked when it changed or imports (transitively)
 * a changed package; a script shard when one of its files changed. Returns `{ full: reason }` when a
 * change can affect every unit, and `{ units: [] }` when nothing type-checkable changed.
 */
export function selectTypecheckUnits({ root, changedFiles, scriptShardCount = 4 }) {
  const files = changedFiles.map((file) => file.split(sep).join('/'));
  for (const file of files) {
    for (const [pattern, why] of fullCheckPatterns) {
      if (pattern.test(file)) return { full: `${file} changed (${why})`, units: [] };
    }
  }
  const names = packageNames(root);
  const changed = new Set(names.filter((name) => files.some((file) => file.startsWith(`packages/${name}/`))));
  const dependsOn = dependencies(root, names);
  const reasons = new Map([...changed].map((name) => [name, 'changed']));
  for (let grew = true; grew;) {
    grew = false;
    for (const name of names) {
      if (reasons.has(name)) continue;
      const via = [...dependsOn.get(name) ?? []].find((dependency) => reasons.has(dependency));
      if (via) {
        const origin = reasons.get(via) === 'changed' ? via : reasons.get(via).replace(/^depends on package:/u, '');
        reasons.set(name, `depends on package:${origin}`);
        grew = true;
      }
    }
  }
  const units = names.filter((name) => reasons.has(name)).map((name) => ({ name: `package:${name}`, reason: reasons.get(name) }));
  const shards = partition(collectTypeScriptFiles(join(root, 'scripts')).map((file) => relative(root, file).split(sep).join('/')), scriptShardCount);
  shards.forEach((shard, index) => {
    const hit = shard.find((file) => files.includes(file));
    if (hit) units.push({ name: `scripts:${index + 1}`, reason: `${hit} changed` });
  });
  if (files.some((file) => /^vitest[^/]*\.config\.ts$/u.test(file))) units.push({ name: 'workspace-config', reason: 'a vitest config changed' });
  return { units };
}

export const defaultTypecheckBaseRefs = Object.freeze(['origin/main', 'main', 'HEAD~1']);

/**
 * Returns the explicit `envBaseRef` if it resolves and shares history with `HEAD`, or the first
 * candidate ref that does. Returns `undefined` when no base ref is available (e.g. shallow clone or
 * single root commit).
 */
export function resolveTypecheckBaseRef(
  root,
  { envBaseRef = process.env.ARCHIMANCY_TYPECHECK_BASE_REF, candidates = defaultTypecheckBaseRefs } = {},
) {
  const usable = (ref) => {
    if (!ref) return false;
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['merge-base', 'HEAD', ref], { cwd: root, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  if (envBaseRef) return usable(envBaseRef) ? envBaseRef : undefined;
  return candidates.find(usable);
}

/** The changed files (committed since the merge base, staged, unstaged and untracked) relative to `baseRef`. */
export function changedFilesSince(root, baseRef) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const base = git('merge-base', 'HEAD', baseRef).trim();
  return [...new Set([
    ...git('diff', '--name-only', base).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard').split('\n'),
  ])].filter(Boolean);
}
