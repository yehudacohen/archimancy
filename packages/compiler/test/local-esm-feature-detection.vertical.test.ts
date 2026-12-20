import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, expect, it } from 'vitest';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';

const exec = promisify(execFile);
const node = process.env.ARCHIMANCY_TEST_NODE ?? (process.versions.bun ? 'node' : process.execPath);
const workload = 'http:provider.neutral-host:server/_libs/feature-detection.mjs';
const options = { env: { PATH: process.env.PATH ?? '' }, timeout: 5000, maxBuffer: 16_384 };
beforeAll(async () => {
  const { stdout } = await exec(node, ['--version'], options);
  expect(stdout.trim()).toMatch(/^v22\./u);
});

interface Example { readonly label: string; readonly source: string; }
// typecast: Fixed loader names keep the same finite literal cases throughout the differential fixture.
const names = ['module', 'exports', 'require', '__dirname', '__filename'] as const;
// Public neutral 490-byte supplier repro, not a copied application artifact.
const publicAliasRepro = `// Neutral ESM: loader feature detection is guarded, never executed without globals.
const freeExports = typeof exports === 'object' && exports && !exports.nodeType && exports;
const freeModule = freeExports && typeof module === 'object' && module && !module.nodeType && module;
const isCommonJS = Boolean(freeModule && freeModule.exports === freeExports);
if (isCommonJS) throw Error('Unexpected CommonJS loader in neutral ESM');
console.log('neutral-esm-guarded-loader-detection=false');`;
const safe: readonly Example[] = [
  { label: 'public 490-byte guarded alias-chain repro', source: publicAliasRepro },
  ...names.flatMap(name => [
    { label: `bare typeof ${name}`, source: `console.log(typeof ${name});` },
    { label: `guarded conjunction ${name}`, source: `if (typeof ${name} !== 'undefined' && ${name}) throw new Error('UNREACHABLE'); console.log('accepted');` },
    { label: `guarded disjunction ${name}`, source: `console.log(typeof ${name} === 'undefined' || ${name});` },
    { label: `guarded ternary ${name}`, source: `console.log(typeof ${name} === 'undefined' ? 'accepted' : ${name});` },
    { label: `guarded branch ${name}`, source: `if (typeof ${name} !== 'undefined') console.log(${name}); else console.log('accepted');` },
  ]),
  { label: 'UMD-style combined module and exports probe', source:
    `typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = { accepted: false } : console.log('accepted');` },
  { label: 'guarded require call', source:
    `if (typeof require === 'function') require('node:path'); console.log('accepted');` },
  { label: 'guarded dirname method', source:
    `console.log(typeof __dirname === 'string' ? __dirname.slice(0, 1) : 'accepted');` },
  { label: 'bound wrapper parameters and shorthand', source:
    `((module, exports, require, __dirname) => { const bound = {module, exports, require, __dirname}; console.log(bound.module.exports, require()); })({exports:'accepted'}, {}, () => 'accepted', '/neutral');` },
  { label: 'block and function lexical bindings', source:
    `{ const module = {exports: 'accepted'}; console.log(module.exports); } function bound(require) { return require(); } console.log(bound(() => 'accepted'));` },
  { label: 'bound ESM require from maintained Node builtin', source:
    `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); console.log(require('node:path').sep);` },
  { label: 'literal property names including optional properties', source:
    `const value = {module: 1, exports: 2, require: 3, __dirname: 4}; console.log(value.module, value?.exports, typeof value.require);` },
  { label: 'computed keys and strings are data', source:
    `const value = {['module']: 'exports', ['require']: '__dirname'}; console.log(value['module']); // module.exports = require('NEVER');` },
  { label: 'safe constant dead branch', source:
    `if (false) { module.exports = require('NEVER'); } console.log('accepted');` },
  { label: 'constant alias of guarded module detection', source:
    `const present = typeof module !== 'undefined'; if (present) module.exports = {}; console.log('accepted');` },
  { label: 'constant aliases of combined UMD flags', source:
    `const hasExports = typeof exports === 'object', hasModule = typeof module !== 'undefined'; const common = hasExports && hasModule; if (common) module.exports = exports; console.log('accepted');` },
  // typecast: This finite subset distinguishes initialization-only loader checks from module/exports checks.
  ...(['require', '__dirname', '__filename'] as const).flatMap(name => [
    { label: `dormant optional helper ${name} (invocation unqualified)`, source:
      `export function optionalHelper() { return ${name}; } console.log('accepted');` },
    { label: `dormant instance initializer ${name} (instantiation unqualified)`, source:
      `export class Optional { field = ${name}; } console.log(typeof Optional);` },
    { label: `dormant method and default parameter ${name} (invocation unqualified)`, source:
      `export class Optional { method(input = ${name}) { return input; } } console.log(typeof Optional);` },
  ]),
];
const unsafe: readonly Example[] = [
  ...names.flatMap(name => [
    { label: `escaped ASCII loader identifier ${name}`, source:
      `console.log(\\u${name.charCodeAt(0).toString(16).padStart(4, '0')}${name.slice(1)});` },
    { label: `braced escaped ASCII loader identifier ${name}`, source:
      `console.log(\\u{${name.charCodeAt(0).toString(16)}}${name.slice(1)});` },
  ]),
  ...['module', 'exports'].flatMap(name => [
    { label: `discarded bare read ${name}`, source: `${name};` },
    { label: `direct write target ${name}`, source: `${name} = 1;` },
    { label: `update target ${name}`, source: `${name}++;` },
    { label: `array destructuring write ${name}`, source: `[${name}] = [1];` },
    { label: `object destructuring write ${name}`, source: `({a: ${name}} = {a: 1});` },
    { label: `iteration write target ${name}`, source: `for (${name} of [1]) {}` },
    { label: `called empty arrow default ${name}`, source: `((a = ${name}) => {})();` },
    { label: `called empty named default read ${name}`, source: `function f(a = ${name}) {} f();` },
    { label: `discarded void read ${name}`, source: `void ${name};` },
    { label: `discarded comma read ${name}`, source: `(${name}, 1);` },
    { label: `empty conditional read ${name}`, source: `if (${name}) {}` },
    { label: `discarded array read ${name}`, source: `[${name}];` },
    { label: `discarded object read ${name}`, source: `({a: ${name}});` },
    { label: `empty called function argument ${name}`, source: `(function() {})(${name});` },
    { label: `called empty default parameter property ${name}`, source: `function f(a = ${name}.value) {} f();` },
    { label: `called empty default parameter ${name}`, source: `(function(a = ${name}) {})();` },
    { label: `called helper discarded read ${name}`, source: `function f() { ${name}; } f();` },
    { label: `IIFE discarded read ${name}`, source: `(() => { ${name}; })();` },
  ]),
  { label: 'pure-annotated unguarded module read', source: `/* @__PURE__ */ module.exports;` },
  { label: 'pure-annotated unguarded module call', source: `/* @__PURE__ */ module.exports();` },
  { label: 'pure-annotated unguarded module constructor', source: `/* #__PURE__ */ new module.exports();` },
  { label: 'pure-annotated unguarded IIFE module read', source: `/* #__PURE__ */ (() => module.exports)();` },
  { label: 'pure-annotated unguarded require call', source: `/* @__PURE__ */ require('node:path');` },
  ...names.flatMap(name => [
    { label: `free read ${name}`, source: `console.log(${name});` },
    { label: `free shorthand ${name}`, source: `console.log({${name}});` },
    { label: `free optional property ${name}`, source: `console.log(${name}?.value);` },
    { label: `typeof free property ${name}`, source: `console.log(typeof ${name}.value);` },
    { label: `typeof free optional property ${name}`, source: `console.log(typeof ${name}?.value);` },
  ]),
  { label: 'free module assignment', source: `module.exports = {};` },
  { label: 'free exports assignment', source: `exports.result = true;` },
  { label: 'free require call', source: `require('node:path');` },
  { label: 'free optional require call', source: `require?.('node:path');` },
  { label: 'free dirname method', source: `__dirname.slice(0, 1);` },
  { label: 'unsafe true branch after undefined detection', source:
    `typeof module === 'undefined' && console.log(module.exports);` },
  { label: 'safe typeof does not license later free use', source:
    `console.log(typeof exports); exports.result = true;` },
  // typecast: This finite subset distinguishes initialization-only loader checks from module/exports checks.
  ...(['require', '__dirname', '__filename'] as const).flatMap(name => [
    { label: `eager object computed method name ${name}`, source: `const value = { [${name}]() {} }; console.log(value);` },
    { label: `eager class computed method name ${name}`, source: `class Value { [${name}]() {} } console.log(Value);` },
    { label: `eager class computed instance field name ${name}`, source: `class Value { [${name}] = 1; } console.log(Value);` },
    { label: `eager static initializer ${name}`, source: `class Value { static field = ${name}; } console.log(Value);` },
    { label: `direct arrow IIFE ${name}`, source: `(() => console.log(${name}))();` },
    { label: `direct function IIFE ${name}`, source: `(function() { console.log(${name}); })();` },
    { label: `direct IIFE call ${name}`, source: `(function() { console.log(${name}); }).call(null);` },
  ]),
];

async function fixture(code: string) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-esm-feature-'));
  const source = join(root, 'feature-detection.mjs'); await writeFile(source, `${code}\n`);
  const digest = `sha256:${createHash('sha256').update(`${code}\n`).digest('hex')}`;
  return { root, source, input: { workload, source, digest, importRoot: root } };
}

it.each(safe)('agrees with real Node22 parse/evaluation for $label', async ({ source }) => {
  const f = await fixture(source);
  try {
    await expect(exec(node, ['--check', f.source], options)).resolves.toMatchObject({ stderr: '' });
    await expect(exec(node, [f.source], options)).resolves.toMatchObject({ stderr: '' });
    // Exactly the same authored bytes enter the production parse-only validator.
    await expect(assertLocalRuntimeEntrypoint(f.input)).resolves.toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(unsafe)('preserves Node22 runtime failure and preflight refusal for $label', async ({ source }) => {
  const f = await fixture(source);
  try {
    await expect(exec(node, ['--check', f.source], options)).resolves.toMatchObject({ stderr: '' });
    await expect(exec(node, [f.source], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('ReferenceError') });
    await expect(assertLocalRuntimeEntrypoint(f.input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps validation non-executing and checks the exact digest before inspecting feature detection', async () => {
  const f = await fixture(`typeof module !== 'undefined' && module.exports; throw new Error('NEUTRAL_VALIDATOR_MUST_NOT_EXECUTE');`);
  try {
    await expect(assertLocalRuntimeEntrypoint(f.input)).resolves.toBeUndefined();
    await expect(assertLocalRuntimeEntrypoint({ ...f.input, digest: `sha256:${'0'.repeat(64)}` })).rejects.toThrow('ENTRYPOINT_CHANGED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('pins the public alias-chain repro bytes and validates its original shape under Node22', async () => {
  const f = await fixture(publicAliasRepro);
  try {
    expect(Buffer.byteLength(`${publicAliasRepro}\n`)).toBe(490);
    expect(f.input.digest).toBe('sha256:6a10272556a9e65c8a982c39d0dddd64895d61a3177f0af15f1a9d874076dd32');
    await expect(exec(node, [f.source], options)).resolves.toMatchObject({ stdout: 'neutral-esm-guarded-loader-detection=false\n', stderr: '' });
    await expect(assertLocalRuntimeEntrypoint(f.input)).resolves.toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('agrees with actual Node22 syntax refusal without treating it as guarded feature detection', async () => {
  const f = await fixture('if (typeof module !== "undefined" { console.log(module); }');
  try {
    await expect(exec(node, ['--check', f.source], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('SyntaxError') });
    await expect(assertLocalRuntimeEntrypoint(f.input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('rejects ESM top-level return using the same actual Node grammar', async () => {
  const f = await fixture('return 1;');
  try {
    await expect(exec(node, ['--check', f.source], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('SyntaxError') });
    await expect(assertLocalRuntimeEntrypoint(f.input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(['module', 'exports'])('keeps the prior strict %s policy even in a dormant helper', async name => {
  const f = await fixture(`export function dormant() { return ${name}; } console.log('accepted');`);
  try {
    // Successful module initialization does not qualify invocation of a helper.
    await expect(exec(node, [f.source], options)).resolves.toMatchObject({ stderr: '' });
    await expect(assertLocalRuntimeEntrypoint(f.input)).rejects.toThrow('MODULE_FORMAT_UNSUPPORTED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each([
  { label: 'named require helper called at initialization', source: `function f() { return require('node:path'); } globalThis.result = f();` },
  { label: 'require callback invoked at initialization', source: `[1].map(() => require('node:path'));` },
  { label: 'dirname constructor invoked at initialization', source: `class A { constructor() { globalThis.result = __dirname; } } new A();` },
  { label: 'filename instance field initialized at initialization', source: `class A { field = __filename; } new A();` },
])('records unqualified indirect loader invocation: $label', async ({ source }) => {
  const f = await fixture(source);
  try {
    await expect(exec(node, [f.source], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('ReferenceError') });
    // This parser is not a call-graph evaluator; direct initialization checks
    // do not qualify indirect function/callback/constructor invocation.
    await expect(assertLocalRuntimeEntrypoint(f.input)).resolves.toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
