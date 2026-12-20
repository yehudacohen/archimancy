import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { NativeRuntimeInstallation } from '../bundling/native-runtime-installation.js';

const bunMusl = 'oven/bun:1.3.13-alpine@sha256:4de475389889577f346c636f956b42a5c31501b654664e9ae5726f94d7bb5349';
const bunGlibc = 'oven/bun:1.3.13-debian@sha256:e95356cb8e1de62ad69ab3bd3584ba947013d27650a226804d2fc0af4e17dac2';
export const nativeRuntimeDockerfileSyntax = '# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e';
const nativeInstallDirectory = '/archimancy-native';

/** The dependency stage shares the runtime base's Node, target CPU and libc. */
export function generatedNativeRuntimeInstallStage(baseImage: string, install: NativeRuntimeInstallation): readonly string[] {
  return [
    `FROM ${bunMusl} AS archimancy-bun-musl`,
    `FROM ${bunGlibc} AS archimancy-bun-glibc`,
    `FROM ${baseImage} AS archimancy-native-dependencies`,
    'USER root',
    `WORKDIR ${nativeInstallDirectory}`,
    'COPY --from=archimancy-bun-musl /usr/local/bin/bun /opt/archimancy/musl/bun',
    'COPY --from=archimancy-bun-glibc /usr/local/bin/bun /opt/archimancy/glibc/bun',
    "COPY <<'ARCHIMANCY_PACKAGE_JSON' package.json",
    install.manifest,
    'ARCHIMANCY_PACKAGE_JSON',
    "COPY <<'ARCHIMANCY_BUN_LOCK' bun.lock",
    install.lockfile,
    'ARCHIMANCY_BUN_LOCK',
    ...install.files.flatMap(({ file, bytes }) => [
      "RUN <<'ARCHIMANCY_INSTALL_INPUT'",
      `mkdir -p ${file.split('/')[0]}`,
      `base64 -d > ${file} <<'ARCHIMANCY_BASE64'`,
      ...(bytes.toString('base64').match(/.{1,76}/gu) ?? []),
      'ARCHIMANCY_BASE64',
      'ARCHIMANCY_INSTALL_INPUT',
    ]),
    "RUN <<'ARCHIMANCY_INSTALL_NATIVE_PACKAGES'",
    'set -eu',
    `libc=$(node -p "process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'")`,
    ...(install.needsBuildTools ? [
      'if command -v apk >/dev/null 2>&1; then',
      '  apk add --no-cache python3 make g++',
      'elif command -v apt-get >/dev/null 2>&1; then',
      '  apt-get update',
      '  apt-get install -y --no-install-recommends python3 make g++',
      'fi',
    ] : []),
    'PATH="/opt/archimancy/$libc:$PATH" bun --no-env-file install --frozen-lockfile --production --linker isolated --backend copyfile --no-progress',
    'ARCHIMANCY_INSTALL_NATIVE_PACKAGES',
  ];
}

export function copyGeneratedNativeRuntimeInstallation(directory: string, owner: string): string {
  const normalized = directory === '/' ? '' : directory.replace(/\/+$/u, '');
  return `COPY --from=archimancy-native-dependencies --chown=${owner} ${nativeInstallDirectory}/node_modules/ ${normalized}/node_modules/`;
}

function commonPosixDirectory(directories: readonly string[]): string {
  const normalized = directories.map(directory => posix.resolve('/', directory));
  const [first, ...rest] = normalized;
  if (!first) return '/';
  let prefix = first === '/' ? [] : first.slice(1).split('/');
  for (const candidate of rest) {
    const segments = candidate === '/' ? [] : candidate.slice(1).split('/');
    let matched = 0;
    while (matched < prefix.length && matched < segments.length && prefix[matched] === segments[matched]) {
      matched += 1;
    }
    prefix = prefix.slice(0, matched);
    if (prefix.length === 0) return '/';
  }
  return prefix.length === 0 ? '/' : `/${prefix.join('/')}`;
}

/**
 * Place retained native `node_modules` at the common ancestor of the entrypoint
 * directory and every emitted module-closure directory so Node ESM package
 * resolution from sibling shared chunks (e.g. `/shared/<hash>/chunk-*.mjs`)
 * always reaches `@archimancy-native/pkg-*`.
 */
export function generatedNativeRuntimeInstallationDirectory(
  sourceFile: string,
  moduleFiles: readonly string[],
  destinationDirectory: string,
): string {
  const own = posix.dirname(sourceFile);
  const targetDirectories = [
    destinationDirectory,
    ...moduleFiles.map(file => posix.dirname(posix.resolve(destinationDirectory, posix.relative(own, file)))),
  ];
  return commonPosixDirectory(targetDirectories);
}

/** @internal Pure maintained OCI layout/identity rules. No file, process, image
 * publication, executable origin or authority is granted by these data helpers. */
export function generatedContainerDockerfile(options: { readonly baseImage: string; readonly sourceFile: string; readonly destinationFile: string; readonly payloadFile?: string; readonly sourceMapFile?: string; readonly destinationDirectory: string; readonly command: readonly string[]; readonly migrationRuntime?: { readonly nodeImage: string; readonly sqlFile: string }; readonly moduleFiles?:readonly string[]; readonly nativeInstallation?: NativeRuntimeInstallation }): string {
  const baseImageArgument = ['$', '{ARCHIMANCY_BASE_IMAGE}'].join('');
  const nativeStage = options.nativeInstallation
    ? generatedNativeRuntimeInstallStage(options.migrationRuntime?.nodeImage ?? baseImageArgument, options.nativeInstallation) : [];
  const nativeInstallTarget = generatedNativeRuntimeInstallationDirectory(
    options.sourceFile,
    options.moduleFiles ?? [],
    options.destinationDirectory,
  );
  return [
    ...(options.nativeInstallation ? [nativeRuntimeDockerfileSyntax] : []),
    ...(options.migrationRuntime ? [
      'ARG TARGETPLATFORM',
      ...nativeStage,
      `FROM --platform=$TARGETPLATFORM ${options.migrationRuntime.nodeImage} AS node-runtime`,
      `FROM --platform=$TARGETPLATFORM ${options.baseImage}`,
      'COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node',
      // Build fails rather than installing libraries or hiding an ABI mismatch.
      'RUN node --version && psql --version',
    ] : [`ARG ARCHIMANCY_BASE_IMAGE=${options.baseImage}`, ...nativeStage, `FROM ${baseImageArgument}`]),
    `WORKDIR ${options.destinationDirectory}`,
    ...(options.nativeInstallation ? [copyGeneratedNativeRuntimeInstallation(nativeInstallTarget, '1000:1000')] : []),
    // Keep the shared module layers ahead of the component-specific entry.
    // Sibling Dockerfiles with the same module table then have an identical
    // build prefix; changing one entry does not invalidate that shared prefix.
    ...generatedContainerModuleCopies(options.sourceFile, options.moduleFiles ?? [], options.destinationDirectory),
    `COPY --chown=1000:1000 ${options.sourceFile} ${options.destinationDirectory}/${options.destinationFile}`,
    ...(options.payloadFile ? [`COPY --chown=1000:1000 ${options.payloadFile} ${options.destinationDirectory}/${options.payloadFile}`] : []),
    ...(options.sourceMapFile ? [`COPY --chown=1000:1000 ${options.sourceMapFile} ${options.destinationDirectory}/${options.sourceMapFile}`] : []),
    ...(options.migrationRuntime ? [`COPY --chown=1000:1000 ${options.migrationRuntime.sqlFile} ${options.destinationDirectory}/${options.migrationRuntime.sqlFile}`] : []),
    'USER 1000:1000',
    `CMD ${JSON.stringify(options.command)}`,
    '',
  ].join('\n');
}

/** One layer per directory of a module closure. Its dockerignore admits only
 * this workload's chunks, so a directory COPY carries exactly that closure.
 * Paths keep their position relative to the entry, so the entry's relative
 * imports resolve in the image exactly as they do in the artifact directory.
 * A module beside the entry is copied by name, never with its control files. */
function generatedContainerModuleCopies(sourceFile: string, moduleFiles: readonly string[], destination: string): readonly string[] {
  const own = posix.dirname(sourceFile), directories = new Set<string>(), copies: string[] = [];
  const target = (path: string) => posix.resolve(destination, posix.relative(own, path));
  for (const file of moduleFiles) {
    const directory = posix.dirname(file);
    if (directory === own) copies.push(`COPY --chown=1000:1000 ${file} ${target(file)}`);
    else if (!directories.has(directory)) {
      directories.add(directory);
      copies.push(`COPY --chown=1000:1000 ${directory}/ ${target(directory)}/`);
    }
  }
  return copies;
}

/** Image layout of a module closure rooted at a family directory: the entry
 * runs as `/app/<file>` like every standalone workload, with its chunks placed
 * where its relative imports point. */
export function generatedModuleClosureContainerLayout(entryPath: string) {
  const destinationFile = posix.basename(entryPath), entrypoint = `/app/${destinationFile}`;
  return Object.freeze({ destinationFile, entrypoint, command: Object.freeze(['node', entrypoint]) });
}

function containerImageName(graphName: string, role: string, workloadName: string): string {
  const segment = (value: string) => value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '') || 'application';
  return `archimancy/${segment(graphName)}-${segment(role)}-${segment(workloadName)}`;
}

export function generatedContainerDockerignore(options: {
  readonly sourceFile: string; readonly payloadFile?: string; readonly sourceMapFile?: string; readonly sqlFile?: string;
  readonly moduleFiles?:readonly string[]; readonly dockerfile?:string;
}): string {
  if(options.moduleFiles) {
    const paths=[options.sourceFile,...options.moduleFiles,options.dockerfile??'Dockerfile',(options.dockerfile??'Dockerfile')+'.dockerignore'];
    const parents=new Set<string>();
    for(const path of paths){const parts=path.split('/');for(let n=1;n<parts.length;n++)parents.add(parts.slice(0,n).join('/'));}
    // Opening a parent must not include its unselected descendants. Re-exclude
    // each parent's contents, then allow only exact observed files at the end.
    return ['**',...[...parents].flatMap(path=>['!'+path+'/',path+'/**']),...paths.map(path=>'!'+path),''].join('\n');
  }
  return ['*', `!${options.sourceFile}`, ...(options.payloadFile ? [`!${options.payloadFile}`] : []),
    ...(options.sourceMapFile ? [`!${options.sourceMapFile}`] : []), ...(options.sqlFile ? [`!${options.sqlFile}`] : []),
    '!Dockerfile', '!.dockerignore', ''].join('\n');
}

export function generatedContainerBuildIdentity(input: {
  readonly graphName: string; readonly role: string; readonly workloadName: string;
  readonly sourceDigest: string; readonly dockerfile: string;
  readonly payload?: Uint8Array; readonly sourceMap?: Uint8Array;
  readonly migration?: { readonly runtime: Uint8Array; readonly sql: Uint8Array };
}) {
  const imageName = containerImageName(input.graphName, input.role, input.workloadName);
  const hash = createHash('sha256').update(input.sourceDigest).update('\0').update(input.dockerfile).update('\0')
    .update(input.payload ?? '').update('\0').update(input.sourceMap ?? '');
  // Preserve the original migration v2 input order, including zero-byte files.
  if (input.migration) hash.update('\0').update(input.migration.runtime).update('\0').update(input.migration.sql);
  const digest = hash.digest('hex'), tag = `sha-${digest}`;
  const sourceDigest: `sha256:${string}` = `sha256:${digest}`;
  return Object.freeze({ imageName, tag, image: `${imageName}:${tag}`, sourceDigest });
}
