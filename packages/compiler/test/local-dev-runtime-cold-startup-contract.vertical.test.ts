// Read-only TypeScript AST closure contract; no supplier/application imports.
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {expect,it} from 'vitest';
const pipeline=fileURLToPath(new URL('../src/pipeline/',import.meta.url));
function source(path:string,override?:string){return ts.createSourceFile(path,override??readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);}
function target(path:string,name:string){return resolve(dirname(path),name.replace(/\.js$/u,'.ts'));}
function imports(path:string){const result:string[]=[];for(const n of source(path).statements){
  if(ts.isImportDeclaration(n)&&!n.importClause?.isTypeOnly&&ts.isStringLiteral(n.moduleSpecifier)&&n.moduleSpecifier.text.startsWith('.'))result.push(target(path,n.moduleSpecifier.text));
  if(ts.isExportDeclaration(n)&&!n.isTypeOnly&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier)&&n.moduleSpecifier.text.startsWith('.'))result.push(target(path,n.moduleSpecifier.text));
}return result;}
function coldRoots(text:string){const path=resolve(pipeline,'local-dev-runtime-footprint-entry.ts'),out:string[]=[];let found=0;
 const visit=(n:ts.Node)=>{if(ts.isIfStatement(n)&&n.expression.getText(source(path,text))==="mode==='cold'"){
  found++;const calls=(n:ts.Node)=>{if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword&&n.arguments.length===1&&n.arguments[0]&&ts.isStringLiteral(n.arguments[0])&&n.arguments[0].text.startsWith('.'))out.push(target(path,n.arguments[0].text));ts.forEachChild(n,calls);};calls(n.thenStatement);
 }else ts.forEachChild(n,visit);};visit(source(path,text));expect(found).toBe(1);return out;}
function missing(text:string){const seen=new Set<string>();const visit=(p:string)=>{if(seen.has(p))return;seen.add(p);for(const child of imports(p))visit(child);};for(const p of coldRoots(text))visit(p);
 return imports(resolve(pipeline,'local-dev-query-process-entry.ts')).filter(p=>!seen.has(p)).map(p=>p.slice(pipeline.length)).sort();}
it('every warm main runtime dependency is genuinely loaded by the cold graph before it is sealed',()=>{
 expect(missing(readFileSync(resolve(pipeline,'local-dev-runtime-footprint-entry.ts'),'utf8'))).toEqual([]);
});
it('removing the parent watchdog preload exposes the real previously unwitnessed dependency',()=>{
 const text=readFileSync(resolve(pipeline,'local-dev-runtime-footprint-entry.ts'),'utf8').replace("await import('./local-runtime-parent-watchdog.js');",'');
 expect(missing(text)).toContain('local-runtime-parent-watchdog.ts');
});
