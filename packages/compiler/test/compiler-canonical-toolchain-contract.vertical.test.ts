import {expect,it} from 'vitest';
import {canonicalCompilerToolchainContract} from '../src/bundling/compiler-canonical-toolchain-contract.js';
it('has one source-owned immutable original pair, not caller-selected hashes or a portable publication',()=>{
 const contract=canonicalCompilerToolchainContract('darwin','arm64');expect(contract.version).toBe('0.28.2');expect(contract.name).toBe('@esbuild/darwin-arm64');
 expect(contract.nativeProgram).toEqual({bytes:10590882,sha256:'sha256:10b6243df618d374bb2d5c9cfbe7052e1405f6aa4e53a6164f11a91b9f2e1384'});
 expect(Object.isFrozen(contract)).toBe(true);for(const row of [contract.apiMetadata,contract.apiProgram,contract.nativeMetadata,contract.nativeProgram]){expect(Object.isFrozen(row)).toBe(true);expect(row.sha256).toMatch(/^sha256:[a-f0-9]{64}$/u);}
});
it('pins the Linux arm64 native pair beside the same API package (the cloud installation packs and compiles there)',()=>{
 const linux=canonicalCompilerToolchainContract('linux','arm64'),darwin=canonicalCompilerToolchainContract('darwin','arm64');
 expect(linux.name).toBe('@esbuild/linux-arm64');expect(linux.version).toBe(darwin.version);
 expect(linux.apiProgram).toEqual(darwin.apiProgram);expect(linux.apiMetadata).toEqual(darwin.apiMetadata);
 expect(linux.nativeProgram).toEqual({bytes:10289264,sha256:'sha256:90bd269553d258e80b19e3ccab4f98f0831f87442a2f056510ce24fd1b425fc2'});
 expect(Object.isFrozen(linux)).toBe(true);
});
it.each([['linux','x64'],['constructor',''],['darwin','x64'],['unknown','arm64'],['darwin','arm64x']])('does not silently infer or download an unpinned %s/%s pair',(platform,arch)=>{expect(()=>canonicalCompilerToolchainContract(platform,arch)).toThrow('check=toolchain');});
