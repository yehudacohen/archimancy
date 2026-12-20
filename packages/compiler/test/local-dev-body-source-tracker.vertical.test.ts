import { expect, it } from 'vitest';
import { createLocalDevModuleBodyTracker, rebaseLocalDevModuleBodyTracker, type LocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';

function position(source: string, expression: string) {
  const offset = source.indexOf(expression); if (offset < 0) throw new Error('MISSING_NEUTRAL_CALLBACK');
  const prefix = source.slice(0, offset).split('\n'); return { line: prefix.length, column: (prefix.at(-1)?.length ?? 0) + 1 };
}
function tracker(source: string, expressions: readonly string[]): LocalDevModuleBodyTracker {
  const captured = createLocalDevModuleBodyTracker({ sourceName: 'neutral-module.ts', source,
    callbacks: expressions.map(expression => position(source, expression)) });
  if (captured.kind !== 'captured') throw new Error('NEUTRAL_BASELINE_NOT_CAPTURED:' + captured.reason);
  return captured;
}
const expression = 'async (context: { value: number }) =>';
const baseline = `import {read} from './helper.js';
export const query = view({ run: ${expression} { return read(context.value); } });
`;

it('finds one response-changing body without evaluating imports/module initializers or claiming final eligibility', () => {
  const source = `globalThis.NEUTRAL_DEV_BODY_EXECUTED = true; throw Error('MUST_NOT_EXECUTE');\n` + baseline;
  const owned = tracker(source, [expression]), next = source.replace('return read(context.value);', 'return read(context.value) + 1;');
  const candidate = owned.inspect(next);
  expect(candidate).toMatchObject({ kind: 'body-candidate', baselineSourceDigest: owned.baselineSourceDigest,
    callbackSource: expression + ' { return read(context.value) + 1; }',
    remainingChecks: ['capture-closure', 'affected-artifact-closure', 'selected-envelope', 'source-currentness', 'module-resolution'] });
  if (candidate.kind !== 'body-candidate') throw new Error('MISSING_NEUTRAL_CANDIDATE');
  expect(candidate.nextSourceDigest).not.toBe(candidate.baselineSourceDigest);
  expect(Object.isFrozen(candidate)).toBe(true); expect(Object.isFrozen(candidate.remainingChecks)).toBe(true);
  expect(Reflect.has(globalThis, 'NEUTRAL_DEV_BODY_EXECUTED')).toBe(false);
});

it('keeps a repeat/no-op source distinct from a candidate and does not advance the immutable baseline', () => {
  const owned = tracker(baseline, [expression]);
  expect(owned.inspect(baseline)).toEqual({ kind: 'unchanged', sourceDigest: owned.baselineSourceDigest });
  const changed = baseline.replace('return read(context.value);', 'return 2;');
  expect(owned.inspect(changed).kind).toBe('body-candidate');
  expect(owned.inspect(baseline)).toEqual({ kind: 'unchanged', sourceDigest: owned.baselineSourceDigest });
});

it.each([
  ["'./helper.js'", "'./different.js'"],
  ['view({ run:', 'differentAuthority({ run:'],
  ['context: { value: number }', 'context: { value: string }'],
  ['export const query', 'export const another'],
])('requires a checkpoint when the non-body envelope changes: %s', (before, after) => {
  expect(tracker(baseline, [expression]).inspect(baseline.replace(before, after))).toEqual({ kind: 'checkpoint-required', reason: 'outside-callback-body' });
});

it('does not ignore module-level comment pragmas or other formatting changes', () => {
  const source = '/* @__PURE__ */\n' + baseline, owned = tracker(source, [expression]);
  expect(owned.inspect(source.replace('@__PURE__', 'changed'))).toEqual({ kind: 'checkpoint-required', reason: 'outside-callback-body' });
  expect(owned.inspect(source + ' ')).toEqual({ kind: 'checkpoint-required', reason: 'outside-callback-body' });
});

it('refuses malformed replacement bodies and syntactically valid escapes across the callback boundary', () => {
  const source = 'export const query = register(async (context) => { return 1; });';
  const owned = tracker(source, ['async (context)']);
  expect(owned.inspect(source.replace('return 1;', 'return );'))).toEqual({ kind: 'checkpoint-required', reason: 'module-syntax' });
  const escaped = source.replace('{ return 1; }', '{}); sideEffect(); register(async (context) => {}');
  expect(owned.inspect(escaped)).toEqual({ kind: 'checkpoint-required', reason: 'callback-boundary' });
});

it('allows a direct arrow expression to become a block and a named function-expression body to change', () => {
  const source = 'export const q = register((x: number) => x + 1);';
  expect(tracker(source, ['(x: number)']).inspect(source.replace('x + 1', '{ return x + 2; }')).kind).toBe('body-candidate');
  const fn = 'export const q = register(function named(x: number) { return x + 1; });';
  expect(tracker(fn, ['function named']).inspect(fn.replace('x + 1', 'x + 2')).kind).toBe('body-candidate');
});

it('supports parenthesized direct expressions but refuses identifier/import alias reconstruction', () => {
  const source = 'export const q = register(((x: number) => { return x + 1; }));';
  expect(tracker(source, ['((x: number)']).inspect(source.replace('x + 1', 'x + 2')).kind).toBe('body-candidate');
  const alias = 'import {handler} from "./handler.js"; export const q = register(handler);';
  expect(createLocalDevModuleBodyTracker({ sourceName: 'neutral.ts', source: alias,
    callbacks: [position(alias, 'handler);')] })).toEqual({ kind: 'checkpoint-required', reason: 'callback-location' });
});

it('requires a checkpoint for two changed bodies and for nested/duplicate callback ambiguity', () => {
  const source = 'export const a = register((x) => { return x + 1; }); export const b = register((y) => { return y + 1; });';
  const owned = tracker(source, ['(x)', '(y)']);
  expect(owned.inspect(source.replaceAll('+ 1', '+ 2'))).toEqual({ kind: 'checkpoint-required', reason: 'outside-callback-body' });
  const nested = 'export const a = register((x) => { return register((y) => { return y + 1; }); });';
  expect(tracker(nested, ['(x)', '(y)']).inspect(nested.replace('y + 1', 'y + 2'))).toEqual({ kind: 'checkpoint-required', reason: 'ambiguous-callback-body' });
  expect(tracker(baseline, [expression, expression]).inspect(baseline.replace('read(context.value)', '2'))).toEqual({ kind: 'checkpoint-required', reason: 'ambiguous-callback-body' });
});

it('leaves new identifiers and dynamic imports subject to explicit capture/resolution reproof', () => {
  const next = baseline.replace('return read(context.value);', 'return newlyCaptured(await import("./new-module.js"));');
  const candidate = tracker(baseline, [expression]).inspect(next);
  expect(candidate.kind).toBe('body-candidate');
  if (candidate.kind !== 'body-candidate') throw new Error('MISSING_NEUTRAL_CANDIDATE');
  expect(candidate.remainingChecks).toContain('capture-closure'); expect(candidate.remainingChecks).toContain('module-resolution');
  expect(candidate).not.toHaveProperty('eligible'); expect(candidate).not.toHaveProperty('graph'); expect(candidate).not.toHaveProperty('authority');
});

it('bounds module bytes/registered positions and refuses invalid parser locations', () => {
  const selected = position(baseline, expression), callbacks = [selected];
  expect(createLocalDevModuleBodyTracker({ sourceName: 'neutral.ts', source: 'a'.repeat(4 * 1024 * 1024 + 1), callbacks })).toEqual({ kind: 'checkpoint-required', reason: 'source-size' });
  expect(tracker(baseline, [expression]).inspect('a'.repeat(4 * 1024 * 1024 + 1))).toEqual({ kind: 'checkpoint-required', reason: 'source-size' });
  for (const positions of [[], Array.from({ length: 257 }, () => selected)]) {
    expect(createLocalDevModuleBodyTracker({ sourceName: 'neutral.ts', source: baseline, callbacks: positions })).toEqual({ kind: 'checkpoint-required', reason: 'callback-count' });
  }
  for (const location of [{ line: 0, column: 1 }, { line: 9999, column: 1 }, { line: 1, column: 9999 }]) {
    expect(createLocalDevModuleBodyTracker({ sourceName: 'neutral.ts', source: baseline, callbacks: [location] })).toEqual({ kind: 'checkpoint-required', reason: 'callback-location' });
  }
  expect(createLocalDevModuleBodyTracker({ sourceName: 'neutral.ts', source: 'export const = ;', callbacks })).toEqual({ kind: 'checkpoint-required', reason: 'module-syntax' });
});

const two = 'export const a = register((x) => { return x + 1; });\nexport const b = register((y) => { return y + 1; });\n';
function captured(value: ReturnType<typeof rebaseLocalDevModuleBodyTracker>): LocalDevModuleBodyTracker {
  if(value.kind!=='captured')throw Error('NEUTRAL_REBASE_REQUIRED:'+value.reason);return value;
}
function candidate(value: ReturnType<LocalDevModuleBodyTracker['inspect']>) {
  if(value.kind!=='body-candidate')throw Error('NEUTRAL_BODY_REQUIRED');return value;
}
it('keeps committed earlier edits while finding a later callback after line/length offsets change',()=>{
 const original=tracker(two,['(x)','(y)']),first=two.replace('return x + 1;','const longer = x + 100;\n return longer;');
 const a=candidate(original.inspect(first)),afterA=captured(rebaseLocalDevModuleBodyTracker(original,a));
 expect(original.inspect(two)).toEqual({kind:'unchanged',sourceDigest:original.baselineSourceDigest});
 expect(afterA.inspect(first).kind).toBe('unchanged');expect(afterA.baselineSourceDigest).toBe(original.baselineSourceDigest);
 const second=first.replace('return y + 1;','return y + 200;'),b=candidate(afterA.inspect(second));
 expect(b.position).toEqual(position(two,'(y)'));expect(b.baselineCallbackSource).toBe('(y) => { return y + 1; }');expect(b.callbackSource).toBe('(y) => { return y + 200; }');
 expect(b.baselineSourceDigest).toBe(original.baselineSourceDigest);expect(b.nextSourceDigest).not.toBe(a.nextSourceDigest);expect(b.remainingChecks).toEqual(a.remainingChecks);
 const afterB=captured(rebaseLocalDevModuleBodyTracker(afterA,b)),third=second.replace('x + 100','x + 300');
 const again=candidate(afterB.inspect(third));expect(again.position).toEqual(position(two,'(x)'));expect(again.baselineCallbackSource).toBe('(x) => { return x + 1; }');expect(again.callbackSource).toContain('x + 300');
 expect(Object.isFrozen(afterB)).toBe(true);for(const key of ['authority','ready','eligible','graph'])expect(afterB).not.toHaveProperty(key);
});
it('does not advance after inspect alone or infer adoption from a staged syntax candidate',()=>{
 const original=tracker(two,['(x)','(y)']),first=two.replace('x + 1','x + 111'),second=first.replace('y + 1','y + 222');
 candidate(original.inspect(first));expect(original.inspect(second)).toEqual({kind:'checkpoint-required',reason:'outside-callback-body'});
 const after=captured(rebaseLocalDevModuleBodyTracker(original,candidate(original.inspect(first))));expect(after.inspect(second).kind).toBe('body-candidate');
});
it('refuses cloned, foreign and stale candidate origins before reading their fields',()=>{
 const one=tracker(two,['(x)','(y)']),other=tracker(two,['(x)','(y)']),text=two.replace('x + 1','x + 111');
 const a=candidate(one.inspect(text)),foreign=candidate(other.inspect(text));
 for(const [owner,value]of [[one,{...a}],[{...one},a],[one,foreign],[captured(rebaseLocalDevModuleBodyTracker(one,a)),a]])expect(rebaseLocalDevModuleBodyTracker(owner,value)).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});
 let reads=0;const deny=()=>{reads++;throw Error('MUST_NOT_READ');};
 for(const value of [Object.defineProperty({},'sourceName',{get:deny}),new Proxy({},{get:deny,getOwnPropertyDescriptor:deny,ownKeys:deny})])expect(rebaseLocalDevModuleBodyTracker(one,value)).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});expect(reads).toBe(0);
});
it('continues to require a checkpoint for structural changes or simultaneous new body edits after rebase',()=>{
 const one=tracker(two,['(x)','(y)']),first=two.replace('x + 1','x + 111'),after=captured(rebaseLocalDevModuleBodyTracker(one,candidate(one.inspect(first))));
 for(const text of [first.replace('export const b','export const different'),first+' ',first.replace('x + 111','x + 333').replace('y + 1','y + 444')])expect(after.inspect(text).kind).toBe('checkpoint-required');
});
it('refuses to preserve a nested callback identity through an outer body change',()=>{
 const text='export const a = register((x) => { return register((y) => { return y + 1; }); });',one=tracker(text,['(x)','(y)']);
 const edited=text.replace('return register','const inserted = 1; return register'),a=candidate(one.inspect(edited));
 expect(rebaseLocalDevModuleBodyTracker(one,a)).toEqual({kind:'checkpoint-required',reason:'callback-boundary'});
});
it('keeps the original logical identity for parenthesized and expression-body callbacks',()=>{
 const text='export const a = register(((x: number) => x + 1));\nexport const b = register(function next(y: number) { return y + 1; });',one=tracker(text,['((x: number)','function next']);
 const first=text.replace('x + 1','{\nreturn x + 222;\n}'),after=captured(rebaseLocalDevModuleBodyTracker(one,candidate(one.inspect(first))));
 const b=candidate(after.inspect(first.replace('y + 1','y + 333')));expect(b.position).toEqual(position(text,'function next'));expect(b.baselineCallbackSource).toBe('function next(y: number) { return y + 1; }');expect(b.callbackSource).toContain('y + 333');
});

import{refreshLocalDevModuleBodyCandidate as refreshCurrent}from'../src/pipeline/local-dev-body-source-tracker.js';
it('does not project an overlay through a structurally equal but foreign cold lineage',()=>{
 const source='export const value=(x)=>{return x+1;};',offset=source.indexOf('(x)'),callbacks=[{line:1,column:offset+1}],one=createLocalDevModuleBodyTracker({sourceName:'neutral.ts',source,callbacks}),two=createLocalDevModuleBodyTracker({sourceName:'neutral.ts',source,callbacks});
 if(one.kind!=='captured'||two.kind!=='captured')throw Error('fixture');const candidate=one.inspect(source.replace('x+1','x+2'));
 expect(refreshCurrent(two,candidate)).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});expect(refreshCurrent(one,{...candidate})).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});
});
it('does not invoke proxy hooks when refusing a projected overlay origin',()=>{
 let calls=0;const proxy=new Proxy({},{get(){calls++;throw Error('hook');},getPrototypeOf(){calls++;throw Error('hook');}});expect(refreshCurrent(proxy,proxy)).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});expect(calls).toBe(0);
});
