import {chmod,lstat,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {expect,it} from 'vitest';
import {requiredColdUnitRefusalRecorder,writeLocalDevPrivateUnitRefusal} from '../src/pipeline/local-dev-private-unit-refusal.js';

it('selects the negative policy only for the existing explicit required-cold input',()=>{
  const outDir='/NOT-OPENED-BY-SELECTION';
  expect(requiredColdUnitRefusalRecorder('cold',{outDir})).toBeUndefined();
  expect(requiredColdUnitRefusalRecorder('warm',{outDir})).toBeUndefined();
  expect(requiredColdUnitRefusalRecorder('warm',{outDir,requireRootQueryBaseline:true})).toBeUndefined();
  expect(requiredColdUnitRefusalRecorder('cold',{outDir,requireRootQueryBaseline:true})).toBeTypeOf('function');
});

it('writes only bounded private operand metadata, never reads the named supplier or grants qualification',async()=>{
  const root=await mkdtemp(join(tmpdir(), 'neutral-unit-refusal-'));await chmod(root,0o700);
  try{
    const url='file:///NEVER-OPEN-THIS/supplier.js';writeLocalDevPrivateUnitRefusal(root,{url,role:'unlisted'});
    const file=join(root,'compiler-unit-refusal.private.json'),info=await lstat(file),value=JSON.parse(await readFile(file,'utf8'));
    expect(info.mode&0o777).toBe(0o600);expect(info.nlink).toBe(1);
    expect(value).toEqual({schema:'archimancy.private-unit-refusal/v1',url,role:'unlisted'});
    expect(value).not.toHaveProperty('source');expect(value).not.toHaveProperty('compilerUnit');
    expect(()=>writeLocalDevPrivateUnitRefusal(root,{url:'file:///OTHER.js',role:'sealed-asset'})).toThrow();
    expect(JSON.parse(await readFile(file,'utf8'))).toEqual(value);
  }finally{await rm(root,{recursive:true,force:true});}
});

it.each(['mode','root-link','existing-file','existing-link'] as const)('refuses %s without repairing paths or replacing retained bytes',async kind=>{
  const root=await mkdtemp(join(tmpdir(), 'neutral-unit-refusal-'));await chmod(root,0o700);
  const file=join(root,'compiler-unit-refusal.private.json'),victim=join(root,'retained.json');let selected=root;
  try{
    await writeFile(victim,'retained',{mode:0o600});
    if(kind==='mode')await chmod(root,0o750);
    if(kind==='root-link'){selected=join(root,'alias');await symlink(root,selected);}
    if(kind==='existing-file')await writeFile(file,'original',{mode:0o600});
    if(kind==='existing-link')await symlink(victim,file);
    expect(()=>writeLocalDevPrivateUnitRefusal(selected,{url:'file:///NEVER-OPEN-THIS/supplier.js',role:'unlisted'})).toThrow();
    expect(await readFile(victim,'utf8')).toBe('retained');
    if(kind==='existing-file')expect(await readFile(file,'utf8')).toBe('original');
  }finally{await rm(root,{recursive:true,force:true});}
});

it.each(['https://example.invalid/module.js','file:///private/module.js?private=value','file:///private/module.js#value','file:///'+ 'x'.repeat(32769)])('refuses noncanonical or unbounded URL metadata before writing',async url=>{
  const root=await mkdtemp(join(tmpdir(), 'neutral-unit-refusal-'));await chmod(root,0o700);
  try{expect(()=>writeLocalDevPrivateUnitRefusal(root,{url,role:'unlisted'})).toThrow();await expect(lstat(join(root,'compiler-unit-refusal.private.json'))).rejects.toMatchObject({code:'ENOENT'});}
  finally{await rm(root,{recursive:true,force:true});}
});
