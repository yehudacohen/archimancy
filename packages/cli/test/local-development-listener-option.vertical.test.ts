import { expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

it('documents and parses repeatable explicit exclusions without running a dev lifetime',async()=>{
  const stdout:string[]=[],stderr:string[]=[];
  const code=await runCli(['dev','--exclude-native-port','27037','--exclude-native-port','27036','--help'],{
    cwd:'/directory-that-must-not-be-read',stdout:line=>stdout.push(line),stderr:line=>stderr.push(line),
  });
  expect(code).toBe(0);expect(stderr).toEqual([]);expect(stdout.join('\n')).toContain('--exclude-native-port <port>');
});

it.each(['0','65536','-1','1.5','1e3','27036tail','Infinity',''])('refuses non-port command values %j before the dev action',async port=>{
  const stderr:string[]=[];
  const code=await runCli(['dev','--exclude-native-port',port],{
    cwd:'/directory-that-must-not-be-read',stdout(){},stderr:line=>stderr.push(line),
  });
  expect(code).not.toBe(0);expect(stderr.join('\n')).toContain('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
});

it('refuses duplicates and over-capacity flags before the dev action',async()=>{
  for(const ports of [[27036,27036],Array.from({length:257},(_,index)=>index+1)]){
    const stderr:string[]=[];
    const code=await runCli(['dev',...ports.flatMap(port=>['--exclude-native-port',String(port)])],{
      cwd:'/directory-that-must-not-be-read',stdout(){},stderr:line=>stderr.push(line),
    });
    expect(code).not.toBe(0);expect(stderr.join('\n')).toContain('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
  }
});

it('documents the core budget flag and its neutral environment name',async()=>{
  const stdout:string[]=[];
  const code=await runCli(['dev','--max-parallelism','4','--help'],{cwd:'/directory-that-must-not-be-read',stdout:line=>stdout.push(line),stderr(){}});
  expect(code).toBe(0);expect(stdout.join('\n')).toContain('--max-parallelism <cores>');expect(stdout.join('\n')).toContain('ARCHIMANCY_MAX_PARALLELISM');
});

it('documents the explicit retained output budget for dev', async () => {
  const stdout: string[] = [];
  const code = await runCli(['dev', '--retained-output-budget-bytes', '1073741824', '--help'], {
    cwd: '/directory-that-must-not-be-read', stdout: line => stdout.push(line), stderr() {},
  });
  expect(code).toBe(0);
  expect(stdout.join('\n')).toContain('--retained-output-budget-bytes <bytes>');
});

it.each(['0','1025','-1','1.5','4cores','',' 4'])('refuses a non-budget flag or environment value %j before the dev action',async value=>{
  for(const [args,env] of [[['dev','--max-parallelism',value],undefined],[['dev'],value]] as const){
    const stderr:string[]=[];
    const previous=process.env.ARCHIMANCY_MAX_PARALLELISM;
    if(env===undefined)delete process.env.ARCHIMANCY_MAX_PARALLELISM;else process.env.ARCHIMANCY_MAX_PARALLELISM=env;
    try{
      const code=await runCli([...args],{cwd:'/directory-that-must-not-be-read',stdout(){},stderr:line=>stderr.push(line)});
      expect(code).not.toBe(0);expect(stderr.join('\n')).toContain('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
    }finally{if(previous===undefined)delete process.env.ARCHIMANCY_MAX_PARALLELISM;else process.env.ARCHIMANCY_MAX_PARALLELISM=previous;}
  }
});
