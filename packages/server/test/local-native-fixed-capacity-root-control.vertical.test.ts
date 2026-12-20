// Executes narrow pure source seams; no compiler worker/provider/host effect.
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { applicationLocalFixedCapacityBacking, applicationLocalFixedCapacityDockerContextSupported, applicationLocalFixedCapacityHostKind,
  assertApplicationLocalFixedCapacityBackingRoot } from '@archimancy/deployment-contract';

const root = '/private/tmp/source-owned-capacity-root';
const implementationId = 'neutral-managed-events';
async function source(name: string): Promise<ts.SourceFile> {
  const text = await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
}
function fn(file: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const value = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!value || !ts.isFunctionDeclaration(value) || !value.body) throw new Error(`Missing source function ${name}`);
  return value;
}
function variable(body: ts.Block, name: string): ts.VariableStatement {
  const value = body.statements.find(node => ts.isVariableStatement(node)
    && node.declarationList.declarations.some(item => ts.isIdentifier(item.name) && item.name.text === name));
  if (!value || !ts.isVariableStatement(value)) throw new Error(`Missing source declaration ${name}`);
  return value;
}
function evaluate<T>(text: string, namespace: Record<string, unknown>): T {
  const javascript = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return compileFunction(javascript + '\nreturn capture;', Object.keys(namespace))(...Object.values(namespace));
}

async function issuerBacking(platform: string) {
  const file = await source('local-native-compiler-issuer');
  const original = fn(file, 'selectedFixedCapacityBacking').getText(file);
  const factory = vi.fn(applicationLocalFixedCapacityBacking);
  const capture = evaluate<(size: unknown, path: string, id: string, context: string) => unknown>(
    original + '\nconst capture = selectedFixedCapacityBacking;', {
      process: { platform }, applicationLocalFixedCapacityBacking: factory, assertApplicationLocalFixedCapacityBackingRoot,
      applicationLocalFixedCapacityHostKind, applicationLocalFixedCapacityDockerContextSupported,
      invalid: (code: string) => { throw new Error(`LOCAL_NATIVE_COMPILER_${code}`); },
    });
  return { capture, factory };
}
async function privateRootGuard() {
  const file = await source('local-native-execution-dispatch'), body = fn(file, 'validatedNativeExecution').body;
  if (!body) throw new Error('Missing validated source function body');
  const descriptor = variable(body, 'rootDescriptor'), value = variable(body, 'privateArtifactRoot');
  const guard = body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(file).includes('rootDescriptor'));
  const backing = variable(body, 'assertBackingRoot');
  if (!guard) throw new Error('Missing actual closed root guard');
  // Extract actual root guard/backing closure only. This intentionally does not
  // claim nominal requirements/lease admission or full zero-PG API support.
  return evaluate<(compiler: object) => { privateArtifactRoot: string; assertBackingRoot(allocation: object): void }>(
    `function capture(compiler) { ${descriptor.getText(file)}\n${value.getText(file)}\n${guard.getText(file)}\n${backing.getText(file)}\nreturn { privateArtifactRoot, assertBackingRoot }; }`,
    { Object, isAbsolute, resolve, sep, assertApplicationLocalFixedCapacityBackingRoot });
}

test('issuer derives only deliberate 1Gi from the single shared factory, with the host platform\'s backing', async () => {
  const { capture, factory } = await issuerBacking('darwin');
  expect(capture('1Gi', root, implementationId, 'orbstack')).toEqual(applicationLocalFixedCapacityBacking(root, implementationId, 'darwin-apfs-sparseimage-1gi'));
  expect(factory).toHaveBeenCalledExactlyOnceWith(root, implementationId, 'darwin-apfs-sparseimage-1gi');
  factory.mockClear();
  for (const size of [undefined, '2Gi', '1024Mi', 1073741824]) expect(capture(size, root, implementationId, 'orbstack')).toBeUndefined();
  expect(factory).not.toHaveBeenCalled();
  // macOS: only OrbStack's daemon sees the host's attached images.
  expect(() => capture('1Gi', root, implementationId, 'foreign-context')).toThrow('FIXED_CAPACITY_BACKING_HOST_UNSUPPORTED');
  // Linux: a loop-attached ext4 image, bound by the host's own daemon under whatever context name selects it.
  const linux = await issuerBacking('linux');
  for (const context of ['orbstack', 'default']) {
    expect(linux.capture('1Gi', root, implementationId, context)).toEqual(applicationLocalFixedCapacityBacking(root, implementationId, 'linux-ext4-loop-1gi'));
  }
  expect(linux.factory).toHaveBeenCalledWith(root, implementationId, 'linux-ext4-loop-1gi');
  expect(linux.capture('2Gi', root, implementationId, 'default')).toBeUndefined();
  const other = await issuerBacking('win32');
  expect(() => other.capture('1Gi', root, implementationId, 'default')).toThrow('FIXED_CAPACITY_BACKING_HOST_UNSUPPORTED');
  expect(other.factory).not.toHaveBeenCalled();
});

test('actual private compiler object expression carries the root captured once before any worker await', async () => {
  const file = await source('local-native-compiler-issuer'), body = fn(file, 'createApiLocalNativeCompilerIssuer').body;
  if (!body) throw new Error('Missing validated source function body');
  const captured = variable(body, 'privateArtifactRoot');
  let compiler: ts.VariableDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'compilerExecution') compiler = node;
    ts.forEachChild(node, visit);
  };
  visit(body);
  if (!compiler?.initializer) throw new Error('Missing private compiler execution object');
  const make = evaluate<(input: object, mutate: () => void) => { privateArtifactRoot: string }>(
    `function capture(input, mutate) { ${captured.getText(file)} mutate(); return (${compiler.initializer.getText(file)}); }`, {
      Object, dirname, plan: {}, issued: {}, compiled: { artifact: { contributions: [] }, digest: 'neutral-digest' },
      nativeIds: new Set(), runtimeConnections: [], workloads: undefined, bindings: [],
    });
  let reads = 0, currentRoot = root;
  const input = { get privateArtifactRoot() { reads++; return currentRoot; } };
  const result = make(input, () => { currentRoot = '/private/tmp/retargeted-root'; });
  expect(result.privateArtifactRoot).toBe(root); expect(reads).toBe(1); expect(Object.isFrozen(result)).toBe(true);
});

test('backing root check has no dependency on PostgreSQL artifactDirectories', async () => {
  const capture = await privateRootGuard();
  const compiler = Object.freeze({ privateArtifactRoot: root, artifactDirectories: [] });
  const checked = capture(compiler);
  expect(checked.privateArtifactRoot).toBe(root);
  expect(() => checked.assertBackingRoot({ implementationId, fixedCapacityBacking: applicationLocalFixedCapacityBacking(root, implementationId, 'darwin-apfs-sparseimage-1gi') })).not.toThrow();
  expect(() => checked.assertBackingRoot({ implementationId, fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/tmp/foreign-root', implementationId, 'darwin-apfs-sparseimage-1gi') })).toThrow('ALLOCATION_INVALID');
});

test('closed private root guard refuses missing/inherited/accessor/malformed coordinates', async () => {
  const capture = await privateRootGuard(); let getterReads = 0;
  const accessor = { get privateArtifactRoot() { getterReads++; return root; } };
  for (const compiler of [{}, Object.create({ privateArtifactRoot: root }), accessor,
    ...[undefined, null, false, '', 'relative', '/', '/private/../foreign', '/private/tmp/line\nroot'].map(privateArtifactRoot => ({ privateArtifactRoot }))]) {
    expect(() => capture(compiler)).toThrow('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
  }
  expect(getterReads).toBe(0);
});
