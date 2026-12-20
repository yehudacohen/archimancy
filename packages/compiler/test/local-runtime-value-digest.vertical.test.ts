// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { expect, it, vi } from 'vitest';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { captureLocalRuntimeValueComparison, digestLocalRuntimeValue } from '../src/pipeline/local-runtime-value-digest.js';

it('keeps portable deployment canonical bytes for UTF-8, block boundaries and large values', () => {
  const values: unknown[] = [null,true,false,0,-0,1.2,'',
    ...[55,56,63,64,65].map(length=>'x'.repeat(length)),
    'é漢字🙂','\ud800', {a:1,B:2,é:3,Ω:[null,undefined,-0]},
    [undefined,{x:undefined}], {nested:{a:[1,2,3]}}, 'x'.repeat(1024*1024)];
  for (const value of values) expect(digestLocalRuntimeValue(value)).toBe(digestApplicationDeploymentValue(value));
  expect(digestLocalRuntimeValue({B:2,a:1})).toBe(digestLocalRuntimeValue({a:1,B:2}));
  expect(digestLocalRuntimeValue({a:1})).not.toBe(digestLocalRuntimeValue({a:2}));
});
it('re-enters the same canonical policy on every call, including mutable inputs and refusals', () => {
  const value={nested:['before']}, before=digestLocalRuntimeValue(value); value.nested[0]='after';
  expect(digestLocalRuntimeValue(value)).not.toBe(before);
  expect(digestLocalRuntimeValue(value)).toBe(digestApplicationDeploymentValue(value));
  const cycle:{self?:unknown}={};cycle.self=cycle;
  for (const invalid of [NaN,Infinity,cycle]) {
    expect(()=>digestApplicationDeploymentValue(invalid)).toThrow();
    expect(()=>digestLocalRuntimeValue(invalid)).toThrow();
  }
});

it('differentially matches seeded nested UTF-16 keys, values and refusal cases', () => {
  let seed=0x45a1b2c3;
  const next=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
  const text=()=>Array.from({length:next()%25},()=>String.fromCharCode(next()&0xffff)).join('');
  const tree=(depth:number):unknown=>{
    const kind=next()%(depth?8:5);
    if(kind===0)return null;if(kind===1)return Boolean(next()&1);
    if(kind===2)return (next()&1)?next()/17:-0;if(kind===3)return text();if(kind===4)return undefined;
    if(kind===5)return Array.from({length:next()%5},()=>tree(depth-1));
    const row:Record<string,unknown>=Object.create(null);
    for(let count=next()%5;count>0;count--)row[text()]=tree(depth-1);
    return row;
  };
  const observe=(digest:(value:unknown)=>string,value:unknown)=>{
    try{return {digest:digest(value)};}
    catch(cause){if(!(cause instanceof Error))throw cause;return {error:cause.name,message:cause.message};}
  };
  let accepted=0,refused=0;
  for(let index=0;index<512;index++){
    // An ASCII neighbour forces these high/low surrogates to stay unpaired.
    // Use a null prototype so even generated __proto__ keys are ordinary data.
    const row:Record<string,unknown>=Object.create(null);
    row[`key${String.fromCharCode(0xd800+(next()%1024))}X`]=`value${String.fromCharCode(0xdc00+(next()%1024))}Y`;
    row[text()]=tree(3);row.nested=[tree(3),{value:tree(2)}];
    const value=index%31===0?undefined:row;
    const expected=observe(digestApplicationDeploymentValue,value);
    expect(observe(digestLocalRuntimeValue,value)).toEqual(expected);
    if(expected.digest)accepted++;else refused++;
  }
  expect(accepted).toBe(495);expect(refused).toBe(17);
});

it('checks nested values and falls back to canonical equality after identity or shape changes', () => {
  const sample = { nodes: [{ source: 'return 42;', optional: undefined as string | undefined }],
    order: { a: 1, b: 2 } };
  const matches = captureLocalRuntimeValueComparison(sample);
  expect(matches()).toBe(true);
  sample.nodes[0]!.source = 'return 43;';
  expect(matches()).toBe(false);
  sample.nodes = [{ source: 'return 42;', optional: undefined }];
  sample.order = { b: 2, a: 1 };
  expect(matches()).toBe(true);
  sample.nodes.length = 0;
  expect(matches()).toBe(false);
});

it('matches the original issued digest even if the value drifted before capture', () => {
  const value = { graph: { members: ['original'] } };
  const issued = digestLocalRuntimeValue(value);
  const good = captureLocalRuntimeValueComparison(value, issued);
  value.graph.members = ['different'];
  expect(good()).toBe(false);
  const changedAtCapture = captureLocalRuntimeValueComparison(value, issued);
  expect(changedAtCapture()).toBe(false);
  value.graph = { members: ['original'] };
  expect(changedAtCapture()).toBe(true);
  expect(good()).toBe(true);
});

it('uses canonical fallback when an original data property becomes an accessor', () => {
  const sample = { source: { text: 'before' } };
  const matches = captureLocalRuntimeValueComparison(sample);
  let reads = 0;
  Object.defineProperty(sample.source, 'text', {
    enumerable: true,
    get() { reads++; return 'after'; },
  });
  expect(matches()).toBe(false);
  expect(reads).toBe(1);
});


it('rechecks mutable descendants without rereading frozen own data', () => {
  const mutable = { text: 'before' };
  const entry = Object.freeze({ mutable, value: 'fixed' });
  const nodes = Object.freeze([entry]);
  const graph = Object.freeze({ nodes });
  const matches = captureLocalRuntimeValueComparison(graph);
  const descriptor = vi.spyOn(Object, 'getOwnPropertyDescriptor');
  try {
    expect(matches()).toBe(true);
    const reads = descriptor.mock.calls.filter(([value]) => value === graph || value === nodes || value === entry || value === mutable);
    expect(reads).toEqual([[mutable, 'text']]);
  } finally {
    descriptor.mockRestore();
  }
  mutable.text = 'after';
  expect(matches()).toBe(false);
  mutable.text = 'before';
  expect(matches()).toBe(true);
});

it('keeps the canonical fallback for a frozen accessor', () => {
  let source = 'before';
  const snapshot = Object.freeze({ get value() { return source; } });
  const matches = captureLocalRuntimeValueComparison(snapshot);
  expect(matches()).toBe(true);
  source = 'after';
  expect(matches()).toBe(false);
});

it('compares a primitive getter by its own result without re-encoding unchanged data', () => {
  let target = 'model';
  const relationship = { name: 'owner', get target() { return target; } };
  const graph = { nodes: Array.from({ length: 64 }, (_, index) => ({ id: `node-${index}`, relationships: [relationship] })) };
  const matches = captureLocalRuntimeValueComparison(graph);
  const encode = vi.spyOn(JSON, 'stringify');
  try {
    expect(matches()).toBe(true);
    expect(encode).not.toHaveBeenCalled();
    target = 'renamed';
    expect(matches()).toBe(false);
    expect(encode).toHaveBeenCalled();
    target = 'model';
    expect(matches()).toBe(true);
  } finally { encode.mockRestore(); }
  Object.defineProperty(relationship, 'target', { enumerable: true, get: () => 'model' });
  expect(matches()).toBe(true);
});

it('keeps the canonical fallback for a getter that returns an object or throws', () => {
  let inner = { value: 'before' };
  const objectGetter = { get nested() { return inner; } };
  const matches = captureLocalRuntimeValueComparison(objectGetter);
  expect(matches()).toBe(true);
  inner = { value: 'after' };
  expect(matches()).toBe(false);
  let fail = false;
  const throwing = { get value() { if (fail) throw new Error('NEUTRAL_GETTER'); return 'stable'; } };
  const guarded = captureLocalRuntimeValueComparison(throwing);
  fail = true;
  expect(() => guarded()).toThrow('NEUTRAL_GETTER');
});

it('deduplicates retained comparison snapshots across 64 captures of a large mutable graph within bounded heap', () => {
  const graph = {
    nodes: Array.from({ length: 64 }, (_, index) => ({
      id: `query.neutral-${index}`,
      schema: {
        properties: Object.fromEntries(Array.from({ length: 60 }, (__, fieldIndex) => [
          `field_${fieldIndex}`,
          { type: 'string', tags: ['alpha', 'beta'], meta: { slot: fieldIndex } },
        ])),
      },
    })),
  };
  const before = process.memoryUsage().heapUsed;
  const retained = Array.from({ length: 64 }, () => captureLocalRuntimeValueComparison(graph));
  const after = process.memoryUsage().heapUsed;
  expect(retained.every(check => check())).toBe(true);
  expect(after - before).toBeLessThan(64 * 1024 * 1024);

  const lastNode = graph.nodes[63];
  const lastField = lastNode?.schema.properties.field_59;
  if (!lastField) throw new Error('Expected neutral field.');
  lastField.tags[1] = 'mutated';
  expect(retained.every(check => !check())).toBe(true);

  // A new capture after mutation tracks the updated state independently without reviving stale checkers.
  const updated = captureLocalRuntimeValueComparison(graph);
  expect(updated()).toBe(true);
  expect(retained[0]?.()).toBe(false);
});
