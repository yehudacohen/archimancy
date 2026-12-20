import { expect, it } from 'vitest';
import { applicationDeploymentCanonicalJsonV1Policy, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { digestLocalNativeValue as digestWithPolicy } from '../src/local-native-value-digest.js';

const digestLocalNativeValue = (value: unknown) => digestWithPolicy(value, applicationDeploymentCanonicalJsonV1Policy);

it('keeps portable deployment canonical bytes for UTF-8, block boundaries and large values', () => {
  const values: unknown[] = [null,true,false,0,-0,1.2,'',
    ...[55,56,63,64,65].map(length=>'x'.repeat(length)),
    'é漢字🙂','\ud800', {a:1,B:2,é:3,Ω:[null,undefined,-0]},
    [undefined,{x:undefined}], {nested:{a:[1,2,3]}}, 'x'.repeat(1024*1024)];
  for (const value of values) expect(digestLocalNativeValue(value)).toBe(digestApplicationDeploymentValue(value));
  expect(digestLocalNativeValue({B:2,a:1})).toBe(digestLocalNativeValue({a:1,B:2}));
  expect(digestLocalNativeValue({a:1})).not.toBe(digestLocalNativeValue({a:2}));
});
it('re-enters the same canonical policy on every call, including mutable inputs and refusals', () => {
  const value={nested:['before']}, before=digestLocalNativeValue(value); value.nested[0]='after';
  expect(digestLocalNativeValue(value)).not.toBe(before);
  expect(digestLocalNativeValue(value)).toBe(digestApplicationDeploymentValue(value));
  const cycle:{self?:unknown}={};cycle.self=cycle;
  for (const invalid of [NaN,Infinity,cycle]) {
    expect(()=>digestApplicationDeploymentValue(invalid)).toThrow();
    expect(()=>digestLocalNativeValue(invalid)).toThrow();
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
    expect(observe(digestLocalNativeValue,value)).toEqual(expected);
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
  const sharedSemantic = freezeDeep({
    nodes: Array.from({ length: 16 }, (_, index) => ({ id: `node-${index}`, score: index === 0 ? -0 : index, label: `é${index}\ud800X` })),
    metadata: { version: 'v1', flags: [true, false, null] },
  });
  const sharedNodes = freezeDeep(Array.from({ length: 12 }, (_, index) => ({ id: `phys-${index}`, ports: [8000 + index] })));
  const baseline = freezeDeep({
    semantic: sharedSemantic,
    physical: { nodes: sharedNodes, nativePlans: [{ id: 'plan-1', contentDigest: 'sha256:aaa' }] },
  });
  const updated = Object.freeze({
    ...baseline,
    physical: Object.freeze({
      ...baseline.physical,
      nativePlans: Object.freeze([Object.freeze({ id: 'plan-1', contentDigest: 'sha256:bbb' })]),
    }),
  });
  expect(digestLocalNativeValue(baseline)).toBe(digestApplicationDeploymentValue(baseline));
  expect(digestLocalNativeValue(updated)).toBe(digestApplicationDeploymentValue(updated));
  expect(digestLocalNativeValue(updated)).not.toBe(digestLocalNativeValue(baseline));
});
