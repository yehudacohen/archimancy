import { types } from 'node:util';
import type { OnResolveArgs } from 'esbuild';
import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';

/** Fixed supplier recursion DATA; absence and explicit false remain distinct. */
export const nativeDiscoveryResolutionMarker = '__archimancyNativeDiscoveryResolution';
export const discoveryResolutionMarkers = ['compilerOwnedDiscoveryDependency', '__archimancyAbsoluteExternalResolution', nativeDiscoveryResolutionMarker];
const kinds = new Set(['entry-point', 'import-statement', 'require-call', 'dynamic-import', 'require-resolve', 'import-rule', 'composes-from', 'url-token']);
const plain = (value: object) => { const prototype = Object.getPrototypeOf(value); return prototype === Object.prototype || prototype === null; };
function pluginData(value: unknown): Readonly<Record<string, boolean>> | undefined {
  if (value === undefined || value === null) return Object.freeze(Object.create(null));
  if (typeof value !== 'object' || Array.isArray(value) || types.isProxy(value) || !plain(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length > discoveryResolutionMarkers.length) return undefined;
  const result: Record<string, boolean> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || !discoveryResolutionMarkers.includes(key)) return undefined;
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !Object.hasOwn(property, 'value') || typeof property.value !== 'boolean') return undefined;
    result[key] = property.value;
  }
  return Object.freeze(result);
}
export { pluginData as discoveryResolutionPluginData };
function attributes(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value) || !plain(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 64 || keys.some(key => typeof key !== 'string')) return undefined;
  const result: Record<string, string> = Object.create(null); let bytes = 0;
  for (const key of keys) {
    if (typeof key !== 'string') return undefined;
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !Object.hasOwn(property, 'value') || typeof property.value !== 'string') return undefined;
    bytes += Buffer.byteLength(key) + Buffer.byteLength(property.value);
    if (bytes > 65536) return undefined;
    Object.defineProperty(result, key, { value: property.value, enumerable: true });
  }
  return Object.freeze(result);
}
/** Same exact query for EVERY participant, including native fallthrough.
 * Only the repeated query is interned. Marker context, plugin/registration
 * identity and every observed outcome remain in the closed witness frame. */
export function discoveryResolutionQuery(args: OnResolveArgs, witness: ArtifactWitnessSession) {
  const data = pluginData(args.pluginData);
  if (!data) { witness.ineligible('plugin-unclosed'); return; }
  const withAttributes = attributes(args.with);
  if (!withAttributes || ![args.path,args.importer,args.namespace,args.resolveDir].every(value => typeof value === 'string' && value.length <= 32768)
    || !kinds.has(args.kind)) { witness.ineligible('resolution-unclosed'); return; }
  const selected = discoveryResolutionMarkers.filter(key => Object.hasOwn(data,key)).map(key => [key,data[key]]);
  const query = JSON.stringify(['discovery-resolution/v2',args.namespace,args.path,args.importer,args.resolveDir,args.kind,
    selected,Object.keys(withAttributes).sort().map(key => [key,withAttributes[key]])]);
  const bytes = Buffer.byteLength(query);
  if (bytes > 16384) { witness.bound('native-resolution-query-bytes',0,bytes,16384); return; }
  return Object.freeze({ query,data,withAttributes });
}
