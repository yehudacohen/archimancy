import { join, relative } from 'node:path';

/**
 * The tsconfig for one typecheck unit, written into `configDirectory`. A unit
 * is either a file list or include globs. A file list clears the root config's
 * `include`, which `extends` otherwise inherits: without that, every file unit
 * checks the whole workspace and runs out of heap.
 */
export function typecheckUnitConfig(root, configDirectory, unit) {
  return {
    extends: join(root, 'tsconfig.json'),
    compilerOptions: {
      noEmit: true,
      typeRoots: [join(root, 'node_modules/@types')],
    },
    ...(unit.files
      ? { files: unit.files.map((path) => relative(configDirectory, path)), include: [] }
      : { include: unit.include.map((path) => relative(configDirectory, path)) }),
  };
}
