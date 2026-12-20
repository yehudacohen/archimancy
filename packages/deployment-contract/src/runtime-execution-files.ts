import type { JsonObject } from '@archimancy/core';
import { digestApplicationDeploymentValue } from './serialization.js';

/** Compiler-emitted launch/build files, not a claim about arbitrary filesystem
 * access, external modules, selected authority or permission to reuse a process. */
export interface ApplicationRuntimeExecutionFile extends JsonObject {
  readonly path: string;
  readonly kind: 'entrypoint' | 'payload' | 'source-map' | 'migration-sql' | 'dockerfile' | 'dockerignore' | 'module';
  readonly bytes: number;
  readonly mode: number;
  readonly digest: `sha256:${string}`;
}
export interface ApplicationRuntimeExecutionFiles extends JsonObject {
  readonly apiVersion: 'archimancy.runtimeExecutionFiles/v1alpha1' | 'archimancy.runtimeExecutionFiles/v2alpha1';
  readonly coverage: 'emitter-managed-files';
  readonly files: readonly ApplicationRuntimeExecutionFile[];
  readonly digest: `sha256:${string}`;
}
const kinds: readonly ApplicationRuntimeExecutionFile['kind'][] = ['entrypoint', 'payload', 'source-map', 'migration-sql', 'dockerfile', 'dockerignore', 'module'];
const legacyVersion = 'archimancy.runtimeExecutionFiles/v1alpha1', closureVersion = 'archimancy.runtimeExecutionFiles/v2alpha1';
/** A workload's entry, the shared chunks it can load and its two control files.
 * A grouped family build splits shared and lazily loaded code into chunks. */
const maximumClosureFiles = 1024;
function closurePath(value: string): boolean {
  return value.length <= 512 && value.split('/').length <= 32 && value.split('/').every(part =>
    part !== '.' && part !== '..' && /^[A-Za-z0-9_.-]+$/u.test(part) && !/^\.env(?:\.|$)/iu.test(part));
}
const isKind = (value: unknown): value is ApplicationRuntimeExecutionFile['kind'] => kinds.some(kind => kind === value);
const isDigest = (value: unknown): value is `sha256:${string}` => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);

function fields(value: unknown, names: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some(key => typeof key !== 'string' || !names.includes(key))) return;
  const result: Record<string, unknown> = {};
  for (const name of names) {
    const field = Object.getOwnPropertyDescriptor(value, name);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
    result[name] = field.value;
  }
  return result;
}
function rows(value: unknown, shared: boolean): readonly ApplicationRuntimeExecutionFile[] | undefined {
  if (!Array.isArray(value)) return;
  const length: unknown = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 3 || length > (shared ? maximumClosureFiles : 6)
    || Reflect.ownKeys(value).length !== length + 1) return;
  const paths = new Set<string>(), usedKinds = new Set<string>();
  const result: ApplicationRuntimeExecutionFile[] = [];
  for (let index = 0; index < length; index++) {
    const slot = Object.getOwnPropertyDescriptor(value, String(index));
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) return;
    const row = fields(slot.value, ['path', 'kind', 'bytes', 'mode', 'digest']);
    if (!row || typeof row.path !== 'string' || !row.path || row.path === '.' || row.path === '..'
      || (shared ? !closurePath(row.path) : /[/\\:\r\n\0]/u.test(row.path)) || !isKind(row.kind) || !isDigest(row.digest)
      || !shared && row.kind === 'module'
      || shared && (!['entrypoint','module','dockerfile','dockerignore'].includes(row.kind)
        || (row.kind==='entrypoint'||row.kind==='module')&&!row.path.endsWith('.mjs'))
      || typeof row.bytes !== 'number' || !Number.isSafeInteger(row.bytes) || row.bytes < 0
      || typeof row.mode !== 'number' || !Number.isSafeInteger(row.mode) || row.mode < 0 || row.mode > 0o777
      || paths.has(row.path) || usedKinds.has(row.kind) && row.kind !== 'module'
      || row.kind === 'dockerfile' && (shared ? row.path.split('/').at(-1) !== 'Dockerfile' : row.path !== 'Dockerfile')
      || row.kind === 'dockerignore' && !shared && row.path !== '.dockerignore') return;
    paths.add(row.path); usedKinds.add(row.kind);
    result.push(Object.freeze({ path: row.path, kind: row.kind, bytes: row.bytes, mode: row.mode, digest: row.digest }));
  }
  if (shared) {
    const dockerfile = result.find(row => row.kind === 'dockerfile'), ignore = result.find(row => row.kind === 'dockerignore');
    if (!dockerfile || !ignore || ignore.path !== dockerfile.path + '.dockerignore') return;
  }
  if (!usedKinds.has('entrypoint') || !usedKinds.has('dockerfile') || !usedKinds.has('dockerignore')) return;
  return Object.freeze(result.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Pure data construction; a caller can construct this too. No nominal producer,
 * joined-writer, byte-currentness or execution-closure authority is minted here. */
export function createApplicationRuntimeExecutionFiles(input: readonly ApplicationRuntimeExecutionFile[]): ApplicationRuntimeExecutionFiles {
  let shared=false;
  if(Array.isArray(input)) {
    const length=Object.getOwnPropertyDescriptor(input,'length')?.value;
    if(typeof length==='number'&&Number.isInteger(length)&&length<=maximumClosureFiles)for(let index=0;index<length;index++) {
      const slot=Object.getOwnPropertyDescriptor(input,String(index));if(!slot||!Object.hasOwn(slot,'value'))continue;
      const row:unknown=slot.value;if(!row||typeof row!=='object')continue;
      const kind=Object.getOwnPropertyDescriptor(row,'kind')?.value,path=Object.getOwnPropertyDescriptor(row,'path')?.value;
      if(kind==='module'||typeof path==='string'&&(path.includes('/')||kind==='dockerignore'&&path==='Dockerfile.dockerignore'))shared=true;
    }
  }
  const files = rows(input, shared);
  if (!files) throw new Error('RUNTIME_EXECUTION_FILES_INVALID');
  return executionFilesSnapshot(shared ? closureVersion : legacyVersion, files);
}

function executionFilesSnapshot(apiVersion: ApplicationRuntimeExecutionFiles['apiVersion'],
  files: readonly ApplicationRuntimeExecutionFile[]): ApplicationRuntimeExecutionFiles {
  const body = { apiVersion, coverage: 'emitter-managed-files', files };
  const digest = digestApplicationDeploymentValue(body);
  if (!isDigest(digest)) throw new Error('RUNTIME_EXECUTION_FILES_INVALID');
  return Object.freeze({ apiVersion, coverage: 'emitter-managed-files', files, digest });
}

/** Strict data snapshot. Legacy omission is handled by the containing artifact;
 * a present malformed/version-mismatched contract must never become omission. */
export function parseApplicationRuntimeExecutionFiles(value: unknown): ApplicationRuntimeExecutionFiles | undefined {
  try {
    const record = fields(value, ['apiVersion', 'coverage', 'files', 'digest']);
    if ((record?.apiVersion !== legacyVersion && record?.apiVersion !== closureVersion)
      || record.coverage !== 'emitter-managed-files' || !isDigest(record.digest)) return;
    const files = rows(record.files, record.apiVersion === closureVersion); if (!files) return;
    // The validated Dockerfile/ignore pair distinguishes the versions:
    // v1 requires .dockerignore and v2 requires the Dockerfile path plus .dockerignore.
    const result = executionFilesSnapshot(record.apiVersion, files);
    return result.digest === record.digest ? result : undefined;
  } catch { return; }
}
