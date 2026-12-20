// Metadata parsing and publisher input validation without file or process access.
import {test} from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {packedCompilerPackageMetadata,packedCompilerToolchainVersion,publishPortableCompilerUnit} from './portable-compiler-unit-publication.mjs';
import {publishablePackageNames} from './publishable-packages.mjs';
import {validateMixedArchiveFamily} from './mixed-portable-member-proof.mjs';
const expected={name:'@archimancy/compiler',version:'0.1.0'};
test('retains exact metadata bytes rather than reserializing the packed object',()=>{const bytes=Buffer.from('{\n  "name": "@archimancy/compiler", "version": "0.1.0"\n}\n');const row=packedCompilerPackageMetadata(bytes,expected);assert.deepEqual(row,{...expected,bytes:bytes.length,sha256:'sha256:'+createHash('sha256').update(bytes).digest('hex')});assert(Object.isFrozen(row));});
test('distinct source and archive formatting have distinct identities',()=>{const a=Buffer.from(JSON.stringify(expected)),b=Buffer.from(JSON.stringify(expected,null,2));assert.notEqual(packedCompilerPackageMetadata(a,expected).sha256,packedCompilerPackageMetadata(b,expected).sha256);});
test('refuses wrong name or version instead of guessing a workspace rewrite',()=>{for(const value of [{...expected,name:'other'},{...expected,version:'1'},[],null])assert.throws(()=>packedCompilerPackageMetadata(Buffer.from(JSON.stringify(value)),expected),/check=metadata/);});
test('refuses malformed, empty and over-budget bytes before any publication',()=>{for(const bytes of [Buffer.alloc(0),Buffer.from('not-json'),Buffer.alloc(1024*1024+1),new Uint8Array([1])])assert.throws(()=>packedCompilerPackageMetadata(bytes,expected),/check=metadata/);});

test('takes each exact toolchain version only from packed compiler metadata',()=>{for(const version of ['0.28.1','0.28.2'])assert.equal(packedCompilerToolchainVersion(Buffer.from(JSON.stringify({name:'@archimancy/compiler',dependencies:{esbuild:version}}))),version);});
test('refuses ranges, absent/unknown declarations and other package metadata',()=>{for(const value of [{name:'other',dependencies:{esbuild:'0.28.1'}},{name:'@archimancy/compiler'},...['^0.28.1','workspace:*','*','0.28.1-beta.1',null,5].map(esbuild=>({name:'@archimancy/compiler',dependencies:{esbuild}}))])assert.throws(()=>packedCompilerToolchainVersion(Buffer.from(JSON.stringify(value))),/check=metadata/);});

test('portable publication requires exactly the maintained catalog size', async () => {
 const archives = publishablePackageNames.map(() => ({}));
 const stop = new Error('Stop at the first guard before file access');
 const beforeCommand = () => { throw stop; };
 await assert.rejects(publishPortableCompilerUnit({ archives, beforeCommand }), error => error === stop);
 for (const incomplete of [archives.slice(1), [...archives, {}]]) {
  await assert.rejects(publishPortableCompilerUnit({ archives: incomplete, beforeCommand }), /check=guard/u);
 }
});

test('mixed archive publication matches each identity in the complete catalog', () => {
 const catalog = publishablePackageNames.map((_, index) => ({ name: `@fixture/package-${index}`, version: '1.0.0' }));
 const archives = catalog.map(({ name, version }, index) => ({
  packageName: name,
  version,
  path: `/fixture/package-${index}.tgz`,
  bytes: 1,
  sha256: 'a'.repeat(64),
 }));
 assert.deepEqual(validateMixedArchiveFamily(catalog, archives), archives);
 assert.throws(() => validateMixedArchiveFamily(catalog, archives.slice(1)), /check=input/u);
 assert.throws(() => validateMixedArchiveFamily(catalog, [...archives.slice(1), archives[1]]), /check=archive/u);
});
