import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import type { ApplicationMemberReplacementResult, ApplicationMemberSlot, ApplicationMemberSlotProvider, ApplicationVerifiedLocalCallback } from './member-slot.js';

/** The worker host preload defines this registration before the program
 * loads; the generated program registers its member targets through it. */
export const applicationLocalMemberUpdateRegistration = 'archimancy.local-member-update/v1';
export const maximumApplicationLocalCallbackBytes = 32 * 1024;
export const maximumApplicationLocalMemberUpdates = 128;
const maximumFrame = 256 * 1024;
const version = 'archimancy.local-member-update/v1';
const hash = (value: string) => /^sha256:[a-f0-9]{64}$/u.test(value);

export interface ApplicationLocalMemberUpdateRequest {
  readonly version: typeof version;
  readonly sequence: number;
  readonly pid: number;
  readonly memberId: string;
  readonly expectedGeneration: number;
  readonly expectedArtifactId: string | null;
  readonly compatibilityId: string;
  /** The callback factory's parameter names, resolved against the worker's own bindings. */
  readonly bindingNames: readonly string[];
  readonly artifact: ApplicationVerifiedLocalCallback;
}

export type ApplicationLocalMemberUpdateReply = Readonly<{
  version: typeof version;
  sequence: number;
  pid: number;
  outcome: 'replaced' | 'unchanged' | 'restart-required';
  generation: number;
  /** Why the worker did not install the callback; empty when it did. Plain
   * text, at most 256 bytes, never the callback source or binding values. */
  reason: string;
}>;

const maximumReasonBytes = 256;
/** Bounded printable text for a reply reason. */
export function applicationLocalMemberUpdateReason(value: string): string {
  const printable = value.replace(/[^\x20-\x7e]/gu, '?');
  return printable.length > maximumReasonBytes ? printable.slice(0, maximumReasonBytes - 3) + '...' : printable;
}

function fields(frame: string, names: readonly string[]): Record<string, unknown> | undefined {
  if (!frame.length || Buffer.byteLength(frame) > maximumFrame) return;
  try {
    const row: unknown = JSON.parse(frame);
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).length !== names.length || !names.every(name => Object.hasOwn(row, name))) return;
    // typecast: JSON object and exact own field set checked here; each field is narrowed below.
    return row as Record<string, unknown>;
  } catch { return undefined; }
}

export function decodeApplicationLocalMemberUpdateRequest(frame: string): ApplicationLocalMemberUpdateRequest | undefined {
  const row = fields(frame, ['version', 'sequence', 'pid', 'memberId', 'expectedGeneration', 'expectedArtifactId', 'compatibilityId', 'bindingNames', 'artifact']);
  if (!row || row.version !== version || typeof row.sequence !== 'number' || !Number.isSafeInteger(row.sequence)
    || row.sequence < 1 || row.sequence > maximumApplicationLocalMemberUpdates
    || typeof row.pid !== 'number' || !Number.isSafeInteger(row.pid) || row.pid < 2
    || typeof row.memberId !== 'string' || !/^[\w.:-]{1,1024}$/u.test(row.memberId)
    || typeof row.expectedGeneration !== 'number' || !Number.isSafeInteger(row.expectedGeneration)
    || row.expectedGeneration < 1 || row.expectedGeneration > maximumApplicationLocalMemberUpdates + 1
    || !(row.expectedArtifactId === null && row.expectedGeneration === 1
      || typeof row.expectedArtifactId === 'string' && hash(row.expectedArtifactId))
    || typeof row.compatibilityId !== 'string' || !hash(row.compatibilityId)
    || !Array.isArray(row.bindingNames) || row.bindingNames.length > 64
    || row.bindingNames.some(name => typeof name !== 'string' || !/^[A-Za-z_$][\w$]*$/u.test(name))) return;
  const artifact = row.artifact;
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact) || Object.keys(artifact).length !== 2) return;
  const digest: unknown = Object.getOwnPropertyDescriptor(artifact, 'digest')?.value;
  const module: unknown = Object.getOwnPropertyDescriptor(artifact, 'module')?.value;
  if (typeof digest !== 'string' || !hash(digest) || typeof module !== 'string' || !module.length
    || Buffer.byteLength(module) > maximumApplicationLocalCallbackBytes
    || 'sha256:' + createHash('sha256').update(module).digest('hex') !== digest) return;
  return Object.freeze({ version, sequence: row.sequence, pid: row.pid, memberId: row.memberId,
    expectedGeneration: row.expectedGeneration, expectedArtifactId: row.expectedArtifactId,
    // typecast: each name was checked as an identifier string above.
    compatibilityId: row.compatibilityId, bindingNames: Object.freeze([...row.bindingNames as string[]]), artifact: Object.freeze({ digest, module }) });
}

export function decodeApplicationLocalMemberUpdateReply(frame: string, request: ApplicationLocalMemberUpdateRequest): ApplicationLocalMemberUpdateReply | undefined {
  const row = fields(frame, ['version', 'sequence', 'pid', 'outcome', 'generation', 'reason']);
  if (!row || row.version !== version || row.sequence !== request.sequence || row.pid !== request.pid) return;
  const { outcome, generation, reason } = row;
  if (typeof reason !== 'string' || reason !== applicationLocalMemberUpdateReason(reason)) return;
  if (outcome === 'replaced' && generation === request.expectedGeneration + 1 && reason === ''
    || outcome === 'unchanged' && generation === request.expectedGeneration && reason === ''
    || outcome === 'restart-required' && generation === request.expectedGeneration && reason !== '') {
    return Object.freeze({ version, sequence: request.sequence, pid: request.pid, outcome, generation, reason });
  }
  return undefined;
}

/** Resolves a callback factory's parameter names against a member's own
 * exported binding names and values, in the factory's parameter order. */
export function resolveApplicationLocalMemberBindings(member: { readonly bindingNames: readonly string[]; readonly bindings: readonly unknown[] },
  names: readonly string[]): { readonly values: readonly unknown[] } | { readonly missing: string } {
  const values: unknown[] = [];
  for (const name of names) {
    const index = member.bindingNames.indexOf(name);
    if (index < 0) return { missing: name };
    values.push(member.bindings[index]);
  }
  return { values: Object.freeze(values) };
}

interface LocalMember<Handler, Closure extends object> {
  readonly slot: ApplicationMemberSlot<Handler, Closure>;
  readonly bindings: readonly unknown[];
  readonly bindingNames: readonly string[];
  /** The compatibility the worker's slot was seeded with at launch. */
  readonly compatibilityId?: string;
}

/** @internal One delivery on the worker: checks the member, its seeded
 * compatibility and bindings, then asks the provider to install the callback.
 * Every refusal is a reply with a reason; only the channel itself can fail. */
export async function deliverApplicationLocalMemberUpdate<Handler, Closure extends object>(
  provider: ApplicationMemberSlotProvider<Closure>, members: ReadonlyMap<string, LocalMember<Handler, Closure>>,
  selected: ApplicationLocalMemberUpdateRequest, pid: number, isCurrent: () => boolean,
): Promise<ApplicationLocalMemberUpdateReply> {
  const member = members.get(selected.memberId);
  const snapshot = member?.slot.snapshot();
  // typecast: keeps the reply frame's version literal for its closed decoder.
  const reply = { version, pid, sequence: selected.sequence, generation: selected.expectedGeneration } as const;
  const declined = (reason: string): ApplicationLocalMemberUpdateReply =>
    ({ ...reply, outcome: 'restart-required', reason: applicationLocalMemberUpdateReason(reason) || 'restart-required' });
  if (!member || !snapshot) return declined(`member ${selected.memberId} is not registered in this worker`);
  if (snapshot.generation !== selected.expectedGeneration
    || selected.expectedArtifactId !== null && selected.expectedArtifactId !== snapshot.artifactId) {
    return declined(`stale: worker serves generation ${snapshot.generation}, update expected ${selected.expectedGeneration}`);
  }
  if (member.compatibilityId !== undefined && member.compatibilityId !== selected.compatibilityId) {
    return declined(`compatibility changed: seed ${member.compatibilityId} offer ${selected.compatibilityId}`);
  }
  // Resolve the callback's named parameters against this worker's bindings.
  const resolution = resolveApplicationLocalMemberBindings(member, selected.bindingNames);
  if ('missing' in resolution) return declined(`missing binding ${resolution.missing}`);
  if (typeof provider.receiveLocalCallback !== 'function') return declined('the member provider cannot receive a Local callback');
  let result: ApplicationMemberReplacementResult;
  try {
    result = await provider.receiveLocalCallback({ slot: member.slot, bindings: resolution.values,
      expected: { artifactId: snapshot.artifactId, generation: snapshot.generation },
      compatibilityId: selected.compatibilityId, artifact: selected.artifact, isCurrent });
  } catch (cause) {
    let message = '';
    try { message = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause); } catch { message = 'unreadable'; }
    return declined(`error (${message})`);
  }
  if (result.kind === 'replaced' && result.current.generation === snapshot.generation + 1
    && result.current.artifactId === selected.artifact.digest) return { ...reply, outcome: 'replaced', generation: result.current.generation, reason: '' };
  if (result.kind === 'unchanged' && result.current.generation === snapshot.generation
    && result.current.artifactId === selected.artifact.digest) return { ...reply, outcome: 'unchanged', reason: '' };
  if (result.kind === 'restart-required') {
    return declined(`restart-required (${result.reason}${result.detail ? `: ${result.detail}` : ''})`);
  }
  return declined(`${result.kind} (provider reported generation ${result.current.generation}, worker expected ${result.kind === 'replaced' ? snapshot.generation + 1 : snapshot.generation} for this callback)`);
}

/** Host side only: the worker host preload calls this with the targets the
 * generated program registers. It reads the inherited descriptor, so it must
 * never be bundled into a member or callback module. The selected provider
 * owns module loading and replacement. */
export function bindApplicationLocalMemberUpdateWorker<Handler, Closure extends object>(
  provider: ApplicationMemberSlotProvider<Closure>, members: ReadonlyMap<string, LocalMember<Handler, Closure>>,
): void {
  const pipe = new Socket({ fd: 3, readable: true, writable: true });
  const receive = provider.receiveLocalCallback;
  if (typeof receive !== 'function') { pipe.destroy(); return; }
  let open = true, pending = false, sequence = 0, size = 0;
  const buffer = Buffer.allocUnsafe(maximumFrame);
  const close = () => { open = false; pipe.destroy(); };
  pipe.on('error', close).on('end', close).on('close', close);
  pipe.on('data', (chunk: Buffer) => {
    if (!open) return;
    const end = chunk.indexOf(10);
    if (pending || end !== -1 && end !== chunk.length - 1 || size + chunk.length > maximumFrame) { close(); return; }
    chunk.copy(buffer, size, 0, end < 0 ? chunk.length : end);
    size += end < 0 ? chunk.length : end;
    if (end < 0) return;
    let request: ApplicationLocalMemberUpdateRequest | undefined;
    try { request = decodeApplicationLocalMemberUpdateRequest(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))); }
    catch { close(); return; }
    size = 0;
    if (!request || request.pid !== process.pid || request.sequence !== sequence + 1) { close(); return; }
    sequence = request.sequence;
    pending = true;
    const selected = request;
    const deliver = () => deliverApplicationLocalMemberUpdate(provider, members, selected, process.pid, () => open && pending);
    void deliver().then(reply => {
      if (open) pipe.write(JSON.stringify(reply) + '\n', error => { pending = false; if (error) close(); });
    }, close);
  });
  pipe.unref();
}
