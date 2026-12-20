// Metadata-only resolution: no target module or authored code evaluation.
import {existsSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {applicationAdmittedDurableHandlerModulePaths,applicationBundledRuntimeAdapterModulePaths,applicationCompiledRuntimeModulePaths} from '../src/application-runtime-bundle-modules.js';
const existing=(...paths:string[])=>new Set(paths.map(path=>fileURLToPath(new URL(path,import.meta.url))).flatMap(path=>existsSync(path)?[realpathSync(path)]:[]));
it('names exactly the dist/source framework modules from the installed package, built or not',()=>{
 const source=realpathSync(fileURLToPath(new URL('../../archimancy/src/application-compiled-runtime.ts',import.meta.url)));
 // The workspace source path is named whether or not the package has been built.
 expect(applicationCompiledRuntimeModulePaths()).toContain(source);
 expect(applicationCompiledRuntimeModulePaths()).toEqual(existing('../../archimancy/src/application-compiled-runtime.ts','../../archimancy/dist/application-compiled-runtime.js'));
 expect(applicationAdmittedDurableHandlerModulePaths()).toEqual(existing('../../archimancy/src/application-admitted-durable-handlers.ts','../../archimancy/dist/application-admitted-durable-handlers.js'));
 expect(applicationBundledRuntimeAdapterModulePaths()).toEqual(existing('../../archimancy/src/application-bundled-runtime-adapters.ts','../../archimancy/dist/application-bundled-runtime-adapters.js'));
});
