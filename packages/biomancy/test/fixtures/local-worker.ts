// A neutral Local worker: Archimancy's runtime owns the slots and the inherited
// update descriptor (fd 3); the adapter is the selected provider.
import { bindApplicationLocalMemberUpdateWorker, createApplicationMemberSlot, invokeApplicationMember } from '@archimancy/runtime/member-slot';
import { localMemberSlotProvider } from '../../src/member-slot.js';

type Handler = (input: string) => string;
const database = { rows: ['row'] };
const helper = (db: typeof database, input: string) => `${db.rows[0]}:${input}`;
const slot = createApplicationMemberSlot<Handler, object>({ compatibilityId: 'sha256:' + 'c'.repeat(64),
  initial: { artifactId: 'sha256:' + 'a'.repeat(64), generation: 1, handler: input => `old:${input}` } }, localMemberSlotProvider);
bindApplicationLocalMemberUpdateWorker(localMemberSlotProvider,
  new Map([['query', { slot, bindings: [database, helper], bindingNames: ['database', 'helper'] }]]));
process.stdin.on('data', async () => {
  process.stdout.write(JSON.stringify(await invokeApplicationMember(slot, handler => handler('x'))) + '\n');
});
process.stdout.write('"ready"\n');
