import { isAbsolute, relative, resolve, sep } from 'node:path';
import { types } from 'node:util';
/** @internal Bounded descriptive IPC only. Decoding never reconstructs the
 * emitter's exact-artifact receipt, writer completion or native authority. */
export interface LocalDevWorkflowEmissionData {
  readonly kind: 'qualification-emission-candidate'; readonly workerId: string;
  readonly sourcePath: string; readonly digest: string; readonly sizeBytes: number;
  readonly generatedSourceDigest: string; readonly membershipDigest: string;
}
const refused = () => new Error('LOCAL_DEV_WORKFLOW_EMISSION_UNCONFIRMED check=data');
export function localDevWorkflowQualificationWorkerId(value: unknown): string {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > 4096 || /[\0\r\n]/u.test(value)) throw refused();
  return value;
}
export function snapshotLocalDevWorkflowEmissionData(value: unknown): Readonly<LocalDevWorkflowEmissionData> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)
    || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw refused();
  const fields = ['kind','workerId','sourcePath','digest','sizeBytes','generatedSourceDigest','membershipDigest'];
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key))) throw refused();
  const data: Record<string,unknown> = Object.create(null);
  for (const name of fields) {
    const property = Object.getOwnPropertyDescriptor(value,name);
    if (!property?.enumerable || !Object.hasOwn(property,'value')) throw refused();
    data[name] = property.value;
  }
  const workerId = localDevWorkflowQualificationWorkerId(data.workerId), sourcePath = data.sourcePath;
  if (data.kind !== 'qualification-emission-candidate' || typeof sourcePath !== 'string' || Buffer.byteLength(sourcePath) > 32768
    || /[\0\r\n]/u.test(sourcePath) || !isAbsolute(sourcePath) || resolve(sourcePath) !== sourcePath || !sourcePath.endsWith('.mjs')
    || typeof data.sizeBytes !== 'number' || !Number.isSafeInteger(data.sizeBytes) || data.sizeBytes < 1) throw refused();
  const hash = (value: unknown) => { if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) throw refused(); return value; };
  return Object.freeze({ kind:'qualification-emission-candidate',workerId,sourcePath,sizeBytes:data.sizeBytes,
    digest:hash(data.digest),generatedSourceDigest:hash(data.generatedSourceDigest),membershipDigest:hash(data.membershipDigest) });
}
/** Input/result correspondence only; no filesystem access or executable grant. */
export function localDevWorkflowEmissionMatchesInput(data: LocalDevWorkflowEmissionData | undefined,
  workerId: string | undefined, outDir: string, retainedOutputBudgetBytes: number): boolean {
  if (workerId === undefined) return data === undefined;
  if (!data || data.workerId !== workerId || data.sizeBytes > retainedOutputBudgetBytes) return false;
  const path = relative(outDir,data.sourcePath);
  return path.length > 0 && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
