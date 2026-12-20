import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCohortPackArguments} from './cohort-pack-arguments.mjs';
import {publishPortableCompilerUnit} from './portable-compiler-unit-publication.mjs';
import {publishCompilerCheckpointBootstrap} from './compiler-checkpoint-bootstrap-publication.mjs';

const output='/neutral/cohort-pack-proof';
test('the packer keeps its existing forms and passes an explicit proof deadline to the portable unit',()=>{
 assert.deepEqual(parseCohortPackArguments([output]),{output,portableCompilerUnit:false});
 assert.deepEqual(parseCohortPackArguments([output,'--portable-compiler-unit']),{output,portableCompilerUnit:true});
 assert.deepEqual(parseCohortPackArguments([output,'--portable-compiler-unit','--proof-deadline-ms','90000']),
  {output,portableCompilerUnit:true,proofDeadlineMs:90000});
});
test('the packer refuses a deadline outside the host policy range or without the portable unit',()=>{
 for(const value of ['0','120001','30s','-1','1.5',undefined])
  assert.throws(()=>parseCohortPackArguments([output,'--portable-compiler-unit','--proof-deadline-ms',...(value===undefined?[]:[value])]),/1 through 120000/u);
 assert.throws(()=>parseCohortPackArguments([output,'--proof-deadline-ms','60000']),/only with --portable-compiler-unit/u);
 assert.throws(()=>parseCohortPackArguments([output,'--portable-compiler-unit','--portable-compiler-unit']),/Unsupported/u);
 assert.throws(()=>parseCohortPackArguments(['relative/cohort-pack-proof']),/absolute/u);
});
test('publication steps refuse an invalid proof deadline before any command or proof runs',async()=>{
 let commands=0;const beforeCommand=async()=>{commands++;};
 await assert.rejects(publishPortableCompilerUnit({archives:[],beforeCommand,proofDeadlineMs:0}),/COMPILER_PORTABLE_PUBLICATION_UNAVAILABLE check=guard/u);
 await assert.rejects(publishCompilerCheckpointBootstrap({beforeCommand,proofDeadlineMs:120001}),/COMPILER_CHECKPOINT_BOOTSTRAP_PUBLICATION_UNAVAILABLE check=guard/u);
 assert.equal(commands,0);
});
