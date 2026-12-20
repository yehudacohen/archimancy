/** @internal Exact parser-byte observation DATA shared by the
 * owning byte loader and baseline adapter. A label is not producer issuance,
 * filesystem/currentness authority or a complete plugin/Native load proof. */
import { isAbsolute, resolve } from 'node:path';
export type ApplicationBuildInputLoader = 'js' | 'jsx' | 'ts' | 'tsx' | 'json';
export interface ApplicationBuildInputObservation { readonly path: string; readonly loader: ApplicationBuildInputLoader; readonly bytes: number; }
export const applicationBuildInputObservationPrefix = '["outer-file-input/v2",';
export function isProtectedApplicationBuildInputPath(path: string): boolean {
  return path.split('/').some(part => /^\.env(?:\.|$)/iu.test(part))
    || /\/packages\/start-agentic\/src\/account\.tsx$/iu.test(path);
}
const maximumLabelBytes = 128 * 1024;
function supported(value: unknown): value is ApplicationBuildInputLoader { return value === 'js' || value === 'jsx' || value === 'ts' || value === 'tsx' || value === 'json'; }
export function encodeApplicationBuildInputObservation(value: ApplicationBuildInputObservation): string | undefined {
  if (typeof value.path !== 'string' || !value.path || value.path.length > 32768 || /[\0\r\n]/u.test(value.path)
    || !isAbsolute(value.path) || resolve(value.path) !== value.path || !supported(value.loader)
    || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || value.bytes > 256 * 1024 * 1024) return;
  // Primitive encoding only: do not invoke inherited array/object toJSON hooks.
  const label = applicationBuildInputObservationPrefix + JSON.stringify(value.path) + ',' + JSON.stringify(value.loader) + ',' + String(value.bytes) + ']';
  return Buffer.byteLength(label) <= maximumLabelBytes ? label : undefined;
}
export function decodeApplicationBuildInputObservation(label: unknown): ApplicationBuildInputObservation | undefined {
  try {
    if (typeof label !== 'string' || label.length > maximumLabelBytes || Buffer.byteLength(label) > maximumLabelBytes
      || !label.startsWith(applicationBuildInputObservationPrefix)) return;
    const row: unknown = JSON.parse(label);
    if (!Array.isArray(row) || row.length !== 4 || row[0] !== 'outer-file-input/v2' || typeof row[1] !== 'string'
      || !supported(row[2]) || typeof row[3] !== 'number') return;
    const value = Object.freeze({ path: row[1], loader: row[2], bytes: row[3] });
    return encodeApplicationBuildInputObservation(value) === label ? value : undefined;
  } catch { return undefined; }
}


/** Known plugin-owned parser input DATA on the SAME witness virtual carrier.
 * Never reinterpret this coordinate as a filesystem path or read permission. */
export interface ApplicationBuildPluginInputObservation {
  readonly namespace: string; readonly path: string; readonly loader: ApplicationBuildInputLoader; readonly bytes: number;
}
export const applicationBuildPluginInputObservationPrefix = '["outer-plugin-input/v1",';
export function encodeApplicationBuildPluginInputObservation(value: ApplicationBuildPluginInputObservation): string | undefined {
  if (typeof value.namespace !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,255}$/u.test(value.namespace) || value.namespace === 'file'
    || typeof value.path !== 'string' || !value.path || value.path.length > 32768 || /[\\\0\r\n:]/u.test(value.path)
    || isAbsolute(value.path) || value.path.split('/').some(part => !part || part === '.' || part === '..')
    || !supported(value.loader) || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || value.bytes > 256 * 1024 * 1024) return;
  const label = applicationBuildPluginInputObservationPrefix + JSON.stringify(value.namespace) + ',' + JSON.stringify(value.path)
    + ',' + JSON.stringify(value.loader) + ',' + String(value.bytes) + ']';
  return Buffer.byteLength(label) <= maximumLabelBytes ? label : undefined;
}
export function decodeApplicationBuildPluginInputObservation(label: unknown): ApplicationBuildPluginInputObservation | undefined {
  try {
    if (typeof label !== 'string' || label.length > maximumLabelBytes || Buffer.byteLength(label) > maximumLabelBytes
      || !label.startsWith(applicationBuildPluginInputObservationPrefix)) return;
    const row: unknown = JSON.parse(label);
    if (!Array.isArray(row) || row.length !== 5 || row[0] !== 'outer-plugin-input/v1' || typeof row[1] !== 'string'
      || typeof row[2] !== 'string' || !supported(row[3]) || typeof row[4] !== 'number') return;
    const value = Object.freeze({ namespace: row[1], path: row[2], loader: row[3], bytes: row[4] });
    return encodeApplicationBuildPluginInputObservation(value) === label ? value : undefined;
  } catch { return undefined; }
}
export function applicationBuildPluginInputName(value: ApplicationBuildPluginInputObservation): string {
  return value.namespace + ':' + value.path;
}
