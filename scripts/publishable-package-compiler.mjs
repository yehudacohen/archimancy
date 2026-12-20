import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { createPublishableSourceInputs, assertPublishableSourceInputsRoot, publishableSourceInputFailure } from './publishable-source-inputs.mjs';
const programInputs = new WeakMap();

export function publishablePackageConfiguration(root, inputs) {
  assertPublishableSourceInputsRoot(inputs, root);
  const configPath = resolve(root, 'tsconfig.publish.json');
  const source = ts.readJsonConfigFile(configPath, path => inputs.readFile(path));
  const parsed = ts.parseJsonSourceFileConfigFileContent(source, {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: (...args) => inputs.readDirectory(...args),
    readFile: path => inputs.readFile(path), fileExists: path => inputs.fileExists(path),
  }, dirname(configPath), {}, configPath);
  assertNoCompilerErrors(parsed.errors, 'Cannot read the publish compiler configuration');
  return { source, parsed, files: [configPath, ...(source.extendedSourceFiles ?? [])] };
}

export function createPublishablePackageProgram(root, packageName, options = {}) {
  const inputs = options.sourceInputs ?? createPublishableSourceInputs(root);
  assertPublishableSourceInputsRoot(inputs, root);
  const { parsed } = publishablePackageConfiguration(root, inputs);
  const packageSourceRoot = packageName === undefined ? undefined : resolve(root, 'packages', packageName, 'src');
  const rootNames = packageSourceRoot === undefined ? parsed.fileNames : parsed.fileNames.filter(path => isWithin(packageSourceRoot, path));
  if (rootNames.length === 0) throw new Error(`Publishable package ${packageName ?? 'cohort'} has no declared TypeScript sources.`);
  const compilerOptions = { ...parsed.options, rootDir: resolve(root),
    ...(options.outDir === undefined ? { noEmit: true } : { declaration: true, declarationMap: false,
      noEmit: false, outDir: resolve(options.outDir), sourceMap: false }) };
  const host = createPublishablePackageCompilerHost(root, compilerOptions, inputs);
  if (packageName !== undefined && options.outDir !== undefined) {
    // Keep the full program for diagnostics and provenance, but only write
    // output that the selected package build will publish.
    const outputRoot = resolve(options.outDir, 'packages', packageName, 'src');
    const writeFile = host.writeFile;
    host.writeFile = (path, ...args) => {
      if (isWithin(outputRoot, path)) writeFile(path, ...args);
    };
  }
  const program = ts.createProgram({ rootNames, options: compilerOptions, projectReferences: parsed.projectReferences, host });
  programInputs.set(program, inputs);
  return program;
}

/** Maintainer-only guarded host; used by the real build and its neutral controls. */
export function createPublishablePackageCompilerHost(root, compilerOptions, inputs) {
  assertPublishableSourceInputsRoot(inputs, root);
  const host = ts.createCompilerHost(compilerOptions);
  // Declaration emit must not depend on the build host's filesystem. On a case-insensitive filesystem (macOS APFS)
  // TypeScript names an inferred type's module through the package's own node_modules link, elsewhere (Linux) by its
  // relative path, so the same source packed different .d.ts bytes per host. Sources are read by their exact
  // canonical paths, so the host is case-sensitive everywhere.
  host.useCaseSensitiveFileNames = () => true;
  host.getCanonicalFileName = name => name;
  host.readFile = path => inputs.readFile(path);
  host.fileExists = path => {
    try { return inputs.fileExists(path); } catch (error) {
      const refusal = publishableSourceInputFailure(error);
      // Declaration naming probes optional ancestor package metadata. Close
      // that filesystem boundary as absent, never by reading a foreign body.
      // Input/config/source readers and every other refusal stay strict.
      if (refusal?.check === 'outside' && refusal.operation === 'file-exists'
        && refusal.memberKind === 'package-metadata') return false;
      throw error;
    }
  };
  host.directoryExists = path => inputs.directoryExists(path);
  host.getDirectories = path => inputs.getDirectories(path);
  host.readDirectory = (...args) => inputs.readDirectory(...args);
  // createCompilerHost's default source reader closes over its original FS.
  // Replace it as well: imports/references never bypass the same input guard.
  host.getSourceFile = (path, languageVersion) => {
    const text = inputs.readFile(path);
    return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersion, true);
  };
  return host;
}

export function publishablePackageProgramInputs(program) {
  const inputs = programInputs.get(program);
  if (!inputs) throw new Error('PUBLISHABLE_SOURCE_INPUT_INVALID check=program');
  return inputs;
}

export function publishablePackageSourceClosure(root, packageName, program) {
  assertPublishableSourceInputsRoot(publishablePackageProgramInputs(program), root);
  const recordedWorkspaceRoot = resolve(root);
  const workspaceRoot = realpathSync(recordedWorkspaceRoot);
  const packageSourceRoot = realpathSync(
    resolve(recordedWorkspaceRoot, 'packages', packageName, 'src'),
  );
  const dependencyRoot = realpathSync(resolve(recordedWorkspaceRoot, 'node_modules'));
  const compilerLibraryRoot = realpathSync(dirname(
    ts.getDefaultLibFilePath(program.getCompilerOptions()),
  ));
  const closure = [];
  for (const sourceFile of program.getSourceFiles()) {
    const path = realpathSync(resolve(sourceFile.fileName));
    if (isWithin(packageSourceRoot, path)) continue;
    if (isWithin(dependencyRoot, path)) continue;
    if (
      program.isSourceFileDefaultLibrary(sourceFile)
      && isWithin(compilerLibraryRoot, path)
    ) continue;
    if (!isWithin(workspaceRoot, path)) {
      throw new Error(
        `Publishable package ${packageName} imports unsupported local source outside the workspace: ${path}.`,
      );
    }
    closure.push(resolve(recordedWorkspaceRoot, relative(workspaceRoot, path)));
  }
  return closure.sort();
}

export function assertNoCompilerErrors(diagnostics, context) {
  const errors = diagnostics.filter(({ category }) => category === ts.DiagnosticCategory.Error);
  if (errors.length === 0) return;
  const host = {
    getCanonicalFileName: (path) => path,
    getCurrentDirectory: () => process.cwd(),
    getNewLine: () => '\n',
  };
  throw new Error(`${context}:\n${ts.formatDiagnostics(errors, host)}`);
}

function isWithin(directory, path) {
  const child = relative(directory, resolve(path));
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}
