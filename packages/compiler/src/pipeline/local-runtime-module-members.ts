import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isProxy } from 'node:util/types';

/** Private generated-file membership restriction only. No file is read and no
 * source, currentness, publication or execution authority is issued here. */
/** A workload's entry and shared chunks: its execution-file table less its two control files. */
const maximumGeneratedRuntimeModuleMembers = 1022;

export function snapshotGeneratedRuntimeModuleMembers(value: unknown, root: unknown, source: unknown): readonly string[] | undefined {
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root
    || typeof source !== 'string' || isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const fields = Object.getOwnPropertyDescriptors(value), size: unknown = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > maximumGeneratedRuntimeModuleMembers || Reflect.ownKeys(fields).length !== size + 1) return undefined;
  const members: string[] = [];
  for (let index = 0; index < size; index++) {
    const field = fields[String(index)], path: unknown = field && Object.hasOwn(field, 'value') ? field.value : undefined;
    if (!field?.enumerable || typeof path !== 'string' || path.length > 32768 || /[\0\r\n]/u.test(path)
      || !isAbsolute(path) || resolve(path) !== path || !path.endsWith('.mjs')) return undefined;
    const child = relative(root, path);
    if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child) || members.includes(path)) return undefined;
    members.push(path);
  }
  return members.includes(source) ? Object.freeze(members) : undefined;
}
