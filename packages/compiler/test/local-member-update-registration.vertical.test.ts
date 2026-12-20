import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

const memberSlot = new URL('../../runtime/src/member-slot.ts', import.meta.url).pathname;

it('keeps the host-side member update receiver out of a member module, which stays refresh-eligible', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-member-registration-')));
  try {
    const entry = join(root, 'members.generated.ts');
    // The generated program's member slots, provider selection and registration.
    await writeFile(entry, `import { createApplicationMemberSlot, invokeApplicationMember } from '@archimancy/runtime/member-slot';
const memberSlotProvider = { create: definition => createApplicationMemberSlot(definition) };
const slot = createApplicationMemberSlot({ compatibilityId: 'neutral', initial: { artifactId: 'neutral', generation: 1, handler: async () => 1 } }, memberSlotProvider);
{ const registerLocalMemberUpdates = globalThis[Symbol.for("archimancy.local-member-update/v1")];
if (typeof registerLocalMemberUpdates === 'function') registerLocalMemberUpdates(Object.freeze({ provider: memberSlotProvider, members: new Map([["query.neutral", { slot, bindings: [] }]]) })); }
export const run = () => invokeApplicationMember(slot, handler => handler());
`);
    const outfile = join(root, 'members.mjs');
    await build({ entryPoints: [entry], outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22', minify: true,
      alias: { '@archimancy/runtime/member-slot': memberSlot }, logLevel: 'silent' });
    const source = await readFile(outfile, 'utf8');
    expect(source).not.toContain('fd:3');
    expect(source).not.toMatch(/process\.argv/u);
    expect(observeLocalRuntimeModuleLocation(source)).toEqual({ independent: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});
