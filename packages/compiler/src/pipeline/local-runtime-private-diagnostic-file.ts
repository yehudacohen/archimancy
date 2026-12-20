import {constants,closeSync,fsyncSync,fstatSync,lstatSync,openSync,realpathSync,writeSync,type Stats} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
const same=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode;
/** Private compiler-output DATA only. Fixed filenames, exclusive bounded writes,
 * no content read, overwrite, cleanup or execution/retirement authority. */
export function writeLocalRuntimePrivateDiagnostic(root:string,bytes:Uint8Array):void {
  const fail=()=>new Error('LOCAL_DEV_PRIVATE_UNIT_REFUSAL_UNAVAILABLE');
  if(typeof root!=='string'||root.length>32768||!isAbsolute(root)||resolve(root)!==root||/[\0\r\n]/u.test(root)
    ||bytes.byteLength>65536)throw fail();
  const before=lstatSync(root);
  if(!before.isDirectory()||before.isSymbolicLink()||before.uid!==process.geteuid?.()||(before.mode&0o777)!==0o700||realpathSync(root)!==root)throw fail();
  const file=join(root,'compiler-unit-refusal.private.json');
  const fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
  try {
    const opened=fstatSync(fd);
    if(!opened.isFile()||opened.uid!==process.geteuid?.()||opened.nlink!==1||(opened.mode&0o777)!==0o600
      ||!same(before,lstatSync(root))||realpathSync(root)!==root)throw fail();
    let offset=0;
    while(offset<bytes.byteLength){const count=writeSync(fd,bytes,offset,bytes.byteLength-offset);if(count<=0)throw fail();offset+=count;}
    fsyncSync(fd);
    const after=fstatSync(fd),named=lstatSync(file);
    if(!same(opened,after)||!same(after,named)||after.nlink!==1||after.size!==bytes.byteLength
      ||!same(before,lstatSync(root))||realpathSync(root)!==root)throw fail();
  } finally {closeSync(fd);}
}
