import { realpathSync } from 'node:fs';
import { chmod, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { assertInjectedCompilerGateClaim, prepareNeutralCompilerClaim } from './fixtures/local-dev-compiler-neutral-claim.js';
async function fixture() { return realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-qualified-compiler-'))); }
it('uses only its own neutral token file and prevents overwrite of an existing fixture',async () => {
  const root=await fixture();
  try {
    const check=prepareNeutralCompilerClaim(root); expect(check()).toBeUndefined();
    const data=JSON.parse(await readFile(join(root,'compiler-component-claim.json'),'utf8'));
    expect(data.scope).toBe('neutral-component-only'); expect(data.token).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.keys(data)).toEqual(['scope','token']); expect(() => prepareNeutralCompilerClaim(root)).toThrow();
  } finally { await rm(root,{ recursive:true,force:true }); }
});
it.each(['changed','missing','symlink','mode'] as const)('refuses %s neutral correlation without a process or foreign-claim read',async mode => {
  const root=await fixture();
  try {
    const check=prepareNeutralCompilerClaim(root),path=join(root,'compiler-component-claim.json');
    if (mode==='changed') await writeFile(path,'{}');
    else if (mode==='mode') await chmod(path,0o644);
    else {
      const original=await readFile(path); await unlink(path);
      if (mode==='symlink') { const other=join(root,'same-bytes.json'); await writeFile(other,original,{ mode:0o600 }); await symlink(other,path); }
    }
    expect(check).toThrow(/^NEUTRAL_COMPONENT_CLAIM_REQUIRED$/u);
  } finally { await rm(root,{ recursive:true,force:true }); }
});
it('rejects a non-neutral root before writing a component file',async () => {
  expect(() => prepareNeutralCompilerClaim(realpathSync(tmpdir()))).toThrow('NEUTRAL_COMPONENT_CLAIM_REQUIRED');
});


it.each(['current','owner','claim','inactive','missing','symlink','oversized'] as const)('checks %s injected claim data using only neutral self-written files',async mode => {
  const root=await fixture(),proof=join(root,'proof.json'),state=join(root,'state.json');
  try {
    const data={ owner:'neutral-component-owner',claimId:'neutral-component-claim' };
    await writeFile(proof,JSON.stringify(data),{ mode:0o600 });
    await writeFile(state,JSON.stringify({ active:{ ...data,...(mode==='owner' ? { owner:'other-neutral-owner' } : mode==='claim' ? { claimId:'other-neutral-claim' } : {}) } }),{ mode:0o600 });
    if (mode==='inactive') await writeFile(state,'{"active":null}');
    else if (mode==='missing') await unlink(state);
    else if (mode==='symlink') { const copy=join(root,'copy.json'); await writeFile(copy,await readFile(state),{ mode:0o600 }); await unlink(state); await symlink(copy,state); }
    else if (mode==='oversized') await writeFile(state,' '.repeat(65537));
    const check=() => assertInjectedCompilerGateClaim(proof,state);
    if (mode==='current') expect(check()).toBeUndefined(); else expect(check).toThrow(/^NEUTRAL_COMPONENT_CLAIM_REQUIRED$/u);
  } finally { await rm(root,{ recursive:true,force:true }); }
});
