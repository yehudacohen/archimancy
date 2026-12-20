/** Supplier-owned canonical-producer intake. These original public identities
 * are independent of a not-yet-produced portable publication. They grant DATA
 * acquisition only: only the private publisher's re-proved output can execute.
 * Unknown versions/platforms require a new explicit source contract. No ENV,
 * consumer field, manifest supplied by a caller or edited build selects hashes. */
const row=(bytes:number,sha256:string)=>Object.freeze({bytes,sha256:`sha256:${sha256}`});
// The esbuild API package is the same on every host; each host has its own native package (npm-published, lock-pinned).
const api=Object.freeze({apiMetadata:row(3980,'9d0bc453f4e791553c4cc2298ba023b409241fd9801e494741666eb0f6051490'),
 apiProgram:row(97463,'61ec0ba144ff93f4bf0e96ad6fab6f430ede0aa13e27ace8063ed63ba416b3cd')});
const contracts:Readonly<Record<string,Readonly<{version:string;name:string;apiMetadata:ReturnType<typeof row>;apiProgram:ReturnType<typeof row>;nativeMetadata:ReturnType<typeof row>;nativeProgram:ReturnType<typeof row>}>>>=Object.freeze({
 'darwin:arm64':Object.freeze({version:'0.28.2',name:'@esbuild/darwin-arm64',...api,
  nativeMetadata:row(382,'4e652c9e4410daf03da852a664940153601fac397233cdcf276b4b1a312454b9'),
  nativeProgram:row(10590882,'10b6243df618d374bb2d5c9cfbe7052e1405f6aa4e53a6164f11a91b9f2e1384')}),
 'linux:arm64':Object.freeze({version:'0.28.2',name:'@esbuild/linux-arm64',...api,
  nativeMetadata:row(380,'0ee05403f9b919e3ac6108bf555ec0fa3e04c4dd493aede4c72ac9bf57e95b75'),
  nativeProgram:row(10289264,'90bd269553d258e80b19e3ccab4f98f0831f87442a2f056510ce24fd1b425fc2')}),
});
export function canonicalCompilerToolchainContract(platform:string,arch:string){
 const key=`${platform}:${arch}`;
 if(!Object.hasOwn(contracts,key))throw new Error('COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=toolchain');
 const contract=contracts[key];if(!contract)throw new Error('COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=toolchain');
 return contract;
}
