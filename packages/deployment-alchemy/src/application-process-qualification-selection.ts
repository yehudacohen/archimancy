import { isAbsolute, resolve } from 'node:path';
import type { ApplicationProcessProps } from './application-process-resource.js';
import type { ApplicationProcessQualificationBinder } from './application-process-qualification-continuation.js';
interface SelectionData {
  readonly path: string;
  readonly digest: string;
  readonly bind: ApplicationProcessQualificationBinder;
}
export interface ApplicationProcessQualificationSelection { readonly kind: 'private-workflow-qualification-channel'; }
const selections = new WeakMap<object, SelectionData>();
/** @internal Source-only component selection. No package entrypoint, public
 * profile/env selector, credential or process identity. The future native owner
 * must first prove qualification artifact provenance; this is not that proof.
 * bind registers handlers and returns any accepted setup promise; the same
 * process owner retains and joins it. Never begin unretained work. */
export function prepareApplicationProcessQualificationSelection(input: SelectionData): ApplicationProcessQualificationSelection {
  const { path,digest,bind } = input;
  if (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path) || resolve(path) !== path
    || !path.endsWith('.mjs') || /[\0\r\n]/u.test(path) || typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)
    || typeof bind !== 'function') throw new Error('APPLICATION_PROCESS_QUALIFICATION_SELECTION_INVALID');
  const selection = Object.freeze({ kind:'private-workflow-qualification-channel' as const });
  selections.set(selection,Object.freeze({ path,digest,bind })); return selection;
}
export function inspectApplicationProcessQualificationSelection(value: ApplicationProcessQualificationSelection, props?: ApplicationProcessProps) {
  const selected = selections.get(value);
  if (!selected) throw new Error('APPLICATION_PROCESS_QUALIFICATION_SELECTION_UNREGISTERED');
  if (props && (process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined
    || props.executable !== process.execPath || props.sourceArtifact?.path !== selected.path || props.sourceArtifact?.digest !== selected.digest
    || props.args.length !== 1 || props.args[0] !== selected.path)) throw new Error('APPLICATION_PROCESS_QUALIFICATION_SOURCE_MISMATCH');
  return selected;
}
