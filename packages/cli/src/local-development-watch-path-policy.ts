import { isAbsolute, relative, sep } from 'node:path';

type PathOperations = {
  readonly relative: (from: string, to: string) => string;
  readonly isAbsolute: (value: string) => boolean;
  readonly sep: string;
};
const nativePath: PathOperations = { relative, isAbsolute, sep };

function containsPath(base: string, target: string, paths: PathOperations): boolean {
  const part = paths.relative(base, target);
  return part === '' || (part !== '..' && !part.startsWith(`..${paths.sep}`) && !paths.isAbsolute(part));
}

/** Pure path classification for the existing Local watcher; no filesystem IO. */
export function localDevelopmentPathIgnored(
  projectRoot: string,
  outDir: string,
  path: string,
  paths: PathOperations = nativePath,
): boolean {
  if (!containsPath(projectRoot, path, paths) && !containsPath(path, projectRoot, paths)) return true;
  const parts = paths.relative(projectRoot, path).split(paths.sep);
  return containsPath(outDir, path, paths)
    || parts.some(part => /^\.archimancy-tmp-discovery-[A-Za-z0-9]{6}$/u.test(part))
    || parts[0] === '.git'
    || parts[0] === 'node_modules';
}
