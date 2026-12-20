import { digestApplicationDeploymentValue, sha256Hex } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { digestApplicationDeploymentValue as digestLocalRuntimeValue, sha256Hex as nodeSha256Hex } from '../src/value-digest.node.js';

it('matches portable sha256Hex across ASCII, UTF-8, surrogate pairs, and lone surrogates', () => {
  const inputs = [
    '',
    'hello',
    ...[55, 56, 63, 64, 65].map(length => 'x'.repeat(length)),
    'é漢字Ω',
    'emoji 🙂🚀',
    '\ud800',
    '\udc00',
    'prefix\ud800suffix',
    'prefix\udc00suffix',
    'x'.repeat(256 * 1024),
  ];
  for (const input of inputs) {
    expect(nodeSha256Hex(input)).toBe(sha256Hex(input));
  }
});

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

it('matches portable canonical digests when wrapping shared deeply-frozen subtrees', () => {
  const freezeDeep = <T>(value: T): T => {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freezeDeep(child);
      Object.freeze(value);
    }
    return value;
  };
  const sharedProcesses = freezeDeep(Array.from({ length: 16 }, (_, index) => ({
    nodeId: `proc-${index}`,
    props: { port: 9000 + index, negativeZero: index === 0 ? -0 : index, tag: `Ω-${index}-\ud800X` },
  })));
  const baseline = freezeDeep({ processes: sharedProcesses, contribution: { nodes: sharedProcesses, edges: [] } });
  const updated = Object.freeze({
    ...baseline,
    processes: Object.freeze([
      ...sharedProcesses.slice(0, 15),
      freezeDeep({ nodeId: 'proc-15', props: { port: 9099, negativeZero: 15, tag: 'updated' } }),
    ]),
  });
  expect(digestLocalRuntimeValue(baseline)).toBe(digestApplicationDeploymentValue(baseline));
  expect(digestLocalRuntimeValue(updated)).toBe(digestApplicationDeploymentValue(updated));
  expect(digestLocalRuntimeValue(updated)).not.toBe(digestLocalRuntimeValue(baseline));
});
