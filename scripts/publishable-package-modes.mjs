// Public build copy only. Permission writes use an exclusively CREATED file
// descriptor; directory observations never grant chmod over existing members.
import {constants} from 'node:fs';
import {lstat,mkdir,open,opendir,realpath} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {publishablePackageNames} from './publishable-packages.mjs';
export class PublicPackageOutputError extends Error{constructor(check,options){super(`PUBLISHABLE_PACKAGE_MODE_INVALID check=${check}`,options);this.name='PublicPackageOutputError';}}
const fail=check=>new PublicPackageOutputError(check);
const same=(a,b)=>['dev','ino','mode','uid','gid','nlink','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
const owned=(s,directory)=>s.uid===process.geteuid()&&(directory?s.isDirectory():s.isFile()&&s.nlink===1)&&!(s.mode&0o7022);
const executable=(name,path)=>['cli','create-archimancy','dev'].includes(name)&&path==='bin.js';
function selected(name,path){if(typeof name!=='string'||typeof path!=='string'||!publishablePackageNames.includes(name)||!isAbsolute(path)||resolve(path)!==path||path==='/')throw fail('root');}
function member(name,path){if(!path||isAbsolute(path)||/[\\\0\r\n]/u.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'))throw fail('member');if(/^\.env(?:\.|$)/iu.test(path.split('/').at(-1)??'')&&!(name==='start-agentic'&&['templates/lean/.env.example','templates/product/.env.example','templates/research/.env.example'].includes(path)))throw fail('private');}
async function checked(path,directory){const s=await lstat(path);if(!owned(s,directory)||s.isSymbolicLink()||await realpath(path)!==path)throw fail('ownership');return s;}
async function newFile(path,mode,use){
 await checked(dirname(path),true);let fd;
 try{fd=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}catch(cause){throw new PublicPackageOutputError(cause?.code==='EEXIST'?'exists':'create',{cause});}
 try{const initial=await fd.stat();if(!owned(initial,false)||!same(initial,await lstat(path))||await realpath(path)!==path)throw fail('changed');
  const bytes=await use(fd);await fd.sync();
  // This fd came from the successful EXCL creation, not a later pathname open.
  // Even replacement during use cannot redirect this chmod to an existing file.
  await fd.chmod(mode);const after=await fd.stat();
  if(after.dev!==initial.dev||after.ino!==initial.ino||after.uid!==initial.uid||after.gid!==initial.gid||after.nlink!==1||after.size!==bytes||(after.mode&0o7777)!==mode||!same(after,await lstat(path))||await realpath(path)!==path)throw fail('changed');
  return Object.freeze(Object.fromEntries(['dev','ino','mode','uid','gid','nlink','size','mtimeMs','ctimeMs'].map(key=>[key,after[key]])));
 }catch(cause){throw cause instanceof PublicPackageOutputError?cause:new PublicPackageOutputError('write',{cause});}finally{await fd.close();}
}
/** New public metadata/bundle bytes only. Existing paths always refuse. */
export async function writeNewPublicPackageFile(path,bytes){if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||!(bytes instanceof Uint8Array))throw fail('input');try{await newFile(path,0o644,async fd=>{await fd.writeFile(bytes);return bytes.byteLength;});}catch(cause){throw cause instanceof PublicPackageOutputError?cause:new PublicPackageOutputError('write',{cause});}}
/** Same source/asset selection as the maintained build copy. Bytes are forwarded
 * opaquely, never evaluated/inspected/logged. Literal public scaffold copies
 * retain that existing role; mode checking itself never reads any body. */
async function copyMember(name,source,destination,part){
 selected(name,source);selected(name,destination);member(name,part);const before=await checked(source,false);if(before.size>64*1024*1024)throw fail('capacity');
 const input=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const opened=await input.stat();if(!same(before,opened)||!same(opened,await lstat(source))||await realpath(source)!==source)throw fail('changed');
  return await newFile(destination,executable(name,part)?0o755:0o644,async output=>{
   const buffer=Buffer.allocUnsafe(65536);let count=0;
   while(count<opened.size){const row=await input.read(buffer,0,Math.min(buffer.length,opened.size-count),count);if(!row.bytesRead)throw fail('changed');let written=0;while(written<row.bytesRead){const next=await output.write(buffer,written,row.bytesRead-written,count+written);if(!next.bytesWritten)throw fail('write');written+=next.bytesWritten;}count+=row.bytesRead;}
   if(!same(opened,await input.stat())||!same(opened,await lstat(source))||await realpath(source)!==source)throw fail('changed');return count;
  });
 }finally{await input.close();}
}
export async function copyNewPublicPackageFile(name,source,destination,part){try{await copyMember(name,source,destination,part);}catch(cause){throw cause instanceof PublicPackageOutputError?cause:new PublicPackageOutputError('copy',{cause});}}
/** Creates each destination exclusively. There is no directory token, member
 * adoption, directory chmod, overwrite or final normalization walk. */
export async function copyNewPublicPackageTree(name,source,destination,prefix=''){
 selected(name,source);selected(name,destination);const state={entries:0},files=new Map(),directories=new Map();
 const visit=async(from,to,part,depth)=>{
  if(depth>64)throw fail('capacity');const before=await checked(from,true);await checked(dirname(to),true);
  try{await mkdir(to,{mode:0o700});}catch(cause){throw new PublicPackageOutputError('create',{cause});}
  const created=await checked(to,true);directories.set(to,Object.freeze({dev:created.dev,ino:created.ino,mode:created.mode,uid:created.uid,gid:created.gid}));
  // An unexpected replacement cannot cause us to adopt its existing members.
  for await(const unused of await opendir(to)){void unused;throw fail('exists');}
  for await(const entry of await opendir(from)){
   if(++state.entries>10000)throw fail('capacity');const child=part?part+'/'+entry.name:entry.name;member(name,child);
   if(entry.isDirectory()){if(/^\.env(?:\.|$)/iu.test(entry.name))throw fail('private');await visit(join(from,entry.name),join(to,entry.name),child,depth+1);}
   else files.set(join(to,entry.name),await copyMember(name,join(from,entry.name),join(to,entry.name),child));
  }
  if(!same(before,await checked(from,true)))throw fail('changed');
 };
 try{await visit(source,destination,prefix,0);
 const seenFiles=new Set(),seenDirectories=new Set();const verify=async path=>{
  const expected=directories.get(path),current=await checked(path,true);if(!expected||!Object.keys(expected).every(key=>expected[key]===current[key]))throw fail('changed');seenDirectories.add(path);
  for await(const entry of await opendir(path)){const child=join(path,entry.name);if(entry.isDirectory())await verify(child);else{const stamp=files.get(child);if(!stamp||!same(stamp,await checked(child,false)))throw fail('changed');seenFiles.add(child);}}
 };await verify(destination);if(seenFiles.size!==files.size||seenDirectories.size!==directories.size)throw fail('changed');
 }catch(cause){throw cause instanceof PublicPackageOutputError?cause:new PublicPackageOutputError('copy',{cause});}
}

/** Bun preserves this mode in the archive but installs regular metadata as
 * 0644. Require matching inputs before packing. Never chmod the source. */
export async function assertPublishableManifestMode(packageDirectory) {
 const manifest=await checked(join(packageDirectory,'package.json'),false);
 if ((manifest.mode&0o7777)!==0o644) throw fail('manifest');
}

/** Read-only pre-pack metadata gate; never repairs a prior build. Producer
 * directories may be private0700 or public0755; archive members are files. */
export async function assertPublishableDistModes(name,path){
 selected(name,path);let entries=0;const visit=async(current,depth)=>{if(depth>64)throw fail('capacity');const before=await checked(current,true);
  for await(const entry of await opendir(current)){if(++entries>10000)throw fail('capacity');const child=join(current,entry.name),part=relative(path,child);member(name,part);
   if(entry.isDirectory()){if(/^\.env(?:\.|$)/iu.test(entry.name))throw fail('private');await visit(child,depth+1);}else{const row=await checked(child,false);if((row.mode&0o7777)!==(executable(name,part)?0o755:0o644))throw fail('member');}
  }if(!same(before,await checked(current,true)))throw fail('changed');
 };await visit(path,0);
}
