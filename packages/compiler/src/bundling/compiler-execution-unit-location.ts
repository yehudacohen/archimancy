import {fileURLToPath,pathToFileURL} from 'node:url';
import {basename,dirname,resolve} from 'node:path';
/** Private own-location DATA. This does not open a unit, validate ownership or grant a
 * loader exemption. Production must pass only its own import.meta.url and keep
 * all existing package/layout/file/source/currentness proofs. No caller root. */
export function deriveOwnCompilerUnitLocation(moduleURL:string){
 const fail=():never=>{throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=installation');};
 if(typeof moduleURL!=='string'||moduleURL.length>32768)fail();
 let url:URL,path:string|undefined;try{url=new URL(moduleURL);if(url.protocol!=='file:'||url.search||url.hash||url.href!==moduleURL)fail();path=fileURLToPath(url);}catch{fail();}
 if(path===undefined)return fail();if(pathToFileURL(path).href!==moduleURL)fail();
 if(/[\\\0\r\n]/u.test(path))fail();
 const compilerPackageRoot=resolve(dirname(path),'../..');
 if(basename(compilerPackageRoot)!=='compiler')fail();
 let installationRoot:string,shape:'workspace'|'installed';
 if(basename(dirname(compilerPackageRoot))==='packages'){
  installationRoot=resolve(compilerPackageRoot,'../..');shape='workspace';
 }else{
  if(basename(dirname(compilerPackageRoot))!=='@archimancy'||basename(dirname(dirname(compilerPackageRoot)))!=='node_modules')fail();
  let ancestor=dirname(dirname(compilerPackageRoot)),outermost:string|undefined,reachedRoot=false;
  for(let depth=0;depth<128;depth++){
   if(basename(ancestor)==='node_modules')outermost=ancestor;
   const parent=dirname(ancestor);if(parent===ancestor){reachedRoot=true;break;}ancestor=parent;
  }
  if(!reachedRoot||outermost===undefined)return fail();installationRoot=dirname(outermost);shape='installed';
 }
 if(installationRoot==='/'||installationRoot===compilerPackageRoot)fail();
 return Object.freeze({compilerPackageRoot,installationRoot,manifestFile:resolve(compilerPackageRoot,'dist/compiler-execution-unit.json'),portableManifestFile:resolve(compilerPackageRoot,'dist/compiler-execution-unit-portable.json'),shape,executionClosureQualified:false});
}

/** Production derives only its own maintained module URL; no caller/root option. */
export function fixedCompilerExecutionUnitLocation(){return deriveOwnCompilerUnitLocation(import.meta.url);}
