/** @internal SDK-consumption correspondence for the current build
 * owner. This module creates no build, file read, cache eligibility or grant. */
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';
import { isProxy } from 'node:util/types';
import type { Metafile } from 'esbuild';
import type { ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import { hasEmptyApplicationBuildImportAttributes } from './application-build-import-attributes.js';
import { applicationBuildResolutionQueryKey, applicationBuildResolutionWire } from './application-build-resolution-wire.js';

const maximumRows = 16384, maximumBytes = 16 * 1024 * 1024;
const edgeKinds = ['import-statement', 'require-call', 'dynamic-import', 'require-resolve'] as const;
type EdgeKind = typeof edgeKinds[number];
type QueryKind = 'entry-point' | EdgeKind;
interface Query { readonly specifier: string; readonly importer: string; readonly resolveDir: string; readonly kind: QueryKind; }
type Row = ArtifactWitnessSnapshot['resolutions'][number];
interface ConsumedResolution { readonly query: Query; readonly path: string; readonly external: boolean; }

const text = (value: unknown, maximum = 32768): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\0\r\n]/u.test(value);
const canonicalPath = (value: unknown): value is string => text(value) && isAbsolute(value) && resolve(value) === value;
const edgeKind = (value: unknown): value is EdgeKind => edgeKinds.some(kind => kind === value);

function plain(value: unknown): value is object {
  return !!value && typeof value === 'object' && !isProxy(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function field(value: unknown, key: string): unknown {
  if (!plain(value)) throw Error('UNAVAILABLE');
  const own = Object.getOwnPropertyDescriptor(value, key);
  if (own && !Object.hasOwn(own, 'value')) throw Error('UNAVAILABLE');
  return own?.value;
}
function list(value: unknown, maximum = maximumRows): readonly unknown[] {
  if (!value || typeof value !== 'object' || isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum
    || Reflect.ownKeys(value).length !== value.length + 1) throw Error('UNAVAILABLE');
  const items: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const item = Object.getOwnPropertyDescriptor(value, String(index));
    if (!item || !Object.hasOwn(item, 'value')) throw Error('UNAVAILABLE');
    items.push(item.value);
  }
  return items;
}
function consumedRow(row: unknown): Readonly<{ wire: Row; detail: ConsumedResolution }> {
  const encodedQuery = field(row, 'query'), encodedOutcome = field(row, 'outcome');
  if (!text(encodedQuery, 128 * 1024) || !text(encodedOutcome, 64 * 1024)) throw Error('UNAVAILABLE');
  const query: unknown = JSON.parse(encodedQuery), outcome: unknown = JSON.parse(encodedOutcome);
  if (!Array.isArray(query) || query.length !== 5 || query[0] !== 'esbuild-resolve/v1'
    || !Array.isArray(outcome) || outcome.length !== 5) throw Error('UNAVAILABLE');
  const [, specifier, importer, resolveDir, kind] = query;
  const [path, namespace, suffix, external, sideEffects] = outcome;
  if (!text(specifier) || !canonicalPath(resolveDir) || (kind !== 'entry-point' && !edgeKind(kind))
    || (kind === 'entry-point' ? importer !== '' : !canonicalPath(importer) || dirname(importer) !== resolveDir)
    || typeof external !== 'boolean' || typeof sideEffects !== 'boolean' || suffix !== ''
    || (external ? ((namespace !== '' && namespace !== 'file') || !text(path) || path !== specifier || !isBuiltin(path))
      : namespace !== 'file' || !canonicalPath(path))) throw Error('UNAVAILABLE');
  const selected: Query = Object.freeze({ specifier, importer, resolveDir, kind });
  const wire = applicationBuildResolutionWire(selected, { path, namespace, suffix, external, sideEffects });
  if (wire.query !== encodedQuery || wire.outcome !== encodedOutcome) throw Error('UNAVAILABLE');
  return Object.freeze({ wire, detail: Object.freeze({ query: selected, path, external }) });
}

export interface ApplicationBuildResolutionCoverage {
  readonly workingDirectory: string;
  readonly queries: readonly Query[];
  /** Exact, immutable build-consumed rows. These are not a fresh replay. */
  readonly consumed: readonly Row[];
}

/** Check the scoped file entries against the actual consumed callback rows.
 * Unobserved/default resolution, virtual namespaces, nonbuiltin externals and
 * extra callback outcomes stay unclosed. The outer driver must still close
 * configuration, plugin bytes, compiler unit and current source independently.
 * Nothing here interprets cached rows as permission to resolve or read a path. */
type ApplicationBuildMetafileResolutionInput = Readonly<{
  readonly workingDirectory: string;
  readonly metafile: Metafile;
} & ({ readonly entrypoint: string } | { readonly entrypoints: readonly string[] })>;
export type ApplicationBuildResolutionCoverageInput = Readonly<ApplicationBuildMetafileResolutionInput & {
  witness: ArtifactWitnessSnapshot;
}>;
const covered = new WeakSet<ApplicationBuildResolutionCoverage>();
export interface ApplicationBuildMetafileResolutionObservation {
  readonly paths: readonly ConsumedResolution[];
  readonly runtimeMarkers: readonly string[];
}

/** What esbuild reports it selected, without interposing on the resolver or
 * changing its plugin/load policy. Metafiles omit resolution attributes such
 * as sideEffects and do not account for package/configuration probes. This is
 * bounded path correspondence only; it is never a complete resolver witness. */
export function observeApplicationBuildMetafileResolutions(input: ApplicationBuildMetafileResolutionInput): ApplicationBuildMetafileResolutionObservation | undefined {
  try {
    let budget = 0;
    const charge = (value: string) => { budget += Buffer.byteLength(value) + 32; if (budget > maximumBytes) throw Error('UNAVAILABLE'); };
    const rows = new Map<string, ConsumedResolution>(), runtimeMarkers: string[] = [];
    const complete = visitMetafileResolutions(input, charge, row => {
      const key = applicationBuildResolutionQueryKey(row.query);
      const previous = rows.get(key);
      if (previous) return previous.path === row.path && previous.external === row.external;
      charge(JSON.stringify(row));
      rows.set(key, row);
      return true;
    }, importer => { charge(importer); runtimeMarkers.push(importer); });
    return complete ? Object.freeze({ paths: Object.freeze([...rows.values()]), runtimeMarkers: Object.freeze(runtimeMarkers) }) : undefined;
  } catch { return undefined; }
}
function visitMetafileResolutions(input: ApplicationBuildMetafileResolutionInput, charge: (value: string) => void,
  visit: (row: ConsumedResolution) => boolean, recordRuntimeMarker?: (importer: string) => void): boolean {
  const entrypoint = field(input, 'entrypoint'), additional = field(input, 'entrypoints');
  const workingDirectory = field(input, 'workingDirectory'), metafile = field(input, 'metafile');
  if (!canonicalPath(workingDirectory) || (entrypoint !== undefined) === (additional !== undefined)) return false;
  const entrypoints = new Set<string>();
  for (const entry of entrypoint === undefined ? list(additional, 32) : [entrypoint]) {
    if (!canonicalPath(entry) || entrypoints.has(entry)) return false;
    entrypoints.add(entry);
  }
  if (!entrypoints.size) return false;
  const outputs = field(metafile, 'outputs');
  if (!plain(outputs)) return false;
  let outputCount = 0;
  const remainingEntries = new Set(entrypoints);
  for (const name in outputs) {
    if (!Object.hasOwn(outputs, name)) continue;
    if (++outputCount > maximumRows || !text(name)) return false;
    charge(name);
    const entry = field(field(outputs, name), 'entryPoint');
    if (entry !== undefined) {
      if (!text(entry) || !remainingEntries.delete(resolve(workingDirectory, entry))) return false;
      charge(entry);
    }
  }
  if (remainingEntries.size) return false;
  const inputs = field(metafile, 'inputs');
  if (!plain(inputs)) return false;
  const membership = new Map<string, readonly unknown[]>();
  let members = 0, edges = 0;
  for (const name in inputs) {
    if (!Object.hasOwn(inputs, name)) continue;
    if (++members > maximumRows || !text(name) || /^[a-z][a-z0-9+.-]*:/iu.test(name)) return false;
    charge(name);
    const path = resolve(workingDirectory, name);
    if (membership.has(path)) return false;
    const sdkInput = field(inputs, name);
    const attributes = field(sdkInput, 'with');
    if (attributes !== undefined && !hasEmptyApplicationBuildImportAttributes(attributes)) return false;
    const imports = list(field(sdkInput, 'imports'), maximumRows - edges);
    edges += imports.length;
    membership.set(path, imports);
  }
  for (const path of entrypoints) {
    if (!membership.has(path)) return false;
    const query: Query = Object.freeze({ specifier: path, importer: '', resolveDir: workingDirectory, kind: 'entry-point' });
    if (!visit(Object.freeze({ query, path, external: false }))) return false;
  }
  for (const [importer, imports] of membership) {
    for (const row of imports) {
      const path = field(row, 'path'), original = field(row, 'original'), kind = field(row, 'kind'), external = field(row, 'external');
      const attributes = field(row, 'with');
      if (!text(path) || !edgeKind(kind)
        || (external !== undefined && typeof external !== 'boolean')
        || (original !== undefined && !text(original))
        || (attributes !== undefined && !hasEmptyApplicationBuildImportAttributes(attributes))) return false;
      // This exact SDK marker has no original import specifier. Report it
      // separately for observation, never as a resolved edge or complete proof.
      if (recordRuntimeMarker && path === '<runtime>' && external === true && original === undefined && kind === 'import-statement') {
        recordRuntimeMarker(importer);
        continue;
      }
      const specifier = original ?? (external === true && isBuiltin(path) ? path : undefined);
      if (!text(specifier)) return false;
      charge(specifier); charge(path);
      const selectedPath = external ? path : resolve(workingDirectory, path);
      if (external ? !isBuiltin(path) || path !== specifier : !membership.has(selectedPath)) return false;
      const query = Object.freeze({ specifier, importer, resolveDir: dirname(importer), kind });
      if (!visit(Object.freeze({ query, path: selectedPath, external: external === true }))) return false;
    }
  }
  return true;
}

export function observeApplicationBuildResolutionCoverage(input: ApplicationBuildResolutionCoverageInput): ApplicationBuildResolutionCoverage | undefined {
  try {
    const workingDirectory = field(input, 'workingDirectory'), witness = field(input, 'witness');
    if (!canonicalPath(workingDirectory) || list(field(witness, 'ineligible')).length || field(witness, 'resolutionEncoding') !== undefined) return;
    const selected = new Map<string, ReturnType<typeof consumedRow>>();
    let budget = 0;
    const charge = (value: string) => { budget += Buffer.byteLength(value) + 32; if (budget > maximumBytes) throw Error('UNAVAILABLE'); };
    for (const row of list(field(witness, 'resolutions'))) {
      const consumed = consumedRow(row);
      charge(consumed.wire.query); charge(consumed.wire.outcome);
      if (selected.has(consumed.wire.query)) return;
      selected.set(consumed.wire.query, consumed);
    }
    const used = new Set<string>();
    const complete = visitMetafileResolutions(input, charge, row => {
      const key = applicationBuildResolutionQueryKey(row.query);
      const consumed = selected.get(key);
      if (!consumed || consumed.detail.path !== row.path || consumed.detail.external !== row.external) return false;
      used.add(key);
      return true;
    });
    if (!complete || used.size !== selected.size) return;
    const rows = [...selected.values()].sort((a, b) => a.wire.query < b.wire.query ? -1 : a.wire.query > b.wire.query ? 1 : 0);
    const coverage = Object.freeze({
      workingDirectory,
      queries: Object.freeze(rows.map(row => row.detail.query)),
      consumed: Object.freeze(rows.map(row => row.wire)),
    });
    covered.add(coverage);
    return coverage;
  } catch { return undefined; }
}

/** Decode the bounded plain resolution wire into private replay candidates.
 * This defines neither a read scope nor any closed compiler proof. */
export function decodeApplicationBuildResolutionRows(input: readonly Row[], entrypoints = 1) {
  try {
    const queries: Query[] = [], files = new Set<string>(), seen = new Set<string>();
    let bytes = 0;
    for (const value of list(input)) {
      const { wire, detail } = consumedRow(value);
      bytes += Buffer.byteLength(wire.query) + Buffer.byteLength(wire.outcome) + 64;
      if (bytes > maximumBytes || seen.has(wire.query)) return;
      seen.add(wire.query);
      queries.push(detail.query);
      if (!detail.external) files.add(detail.path);
    }
    if (!queries.length || !files.size || queries.filter(query => query.kind === 'entry-point').length !== entrypoints) return;
    return Object.freeze({ queries: Object.freeze(queries), files: Object.freeze([...files].sort()) });
  } catch { return undefined; }
}

/** Compare the paths reported by the ordinary build with real fresh callback
 * outcomes. This comparison has no original side-effect or implicit-options
 * proof. Never use it to mark the wider resolution/configuration closed. */
export function sameApplicationBuildMetafilePaths(observed: ApplicationBuildMetafileResolutionObservation, fresh: readonly Row[]): boolean {
  try {
    if (observed.paths.length === 0 || observed.paths.length > maximumRows + 1) return false;
    const remaining = new Map(observed.paths.map(row => [applicationBuildResolutionQueryKey(row.query), row]));
    if (remaining.size !== observed.paths.length) return false;
    let bytes = 0;
    for (const value of list(fresh)) {
      const { wire, detail } = consumedRow(value);
      const expected = remaining.get(wire.query);
      bytes += Buffer.byteLength(wire.query) + Buffer.byteLength(wire.outcome) + 64;
      if (bytes > maximumBytes || !expected || detail.path !== expected.path || detail.external !== expected.external) return false;
      remaining.delete(wire.query);
    }
    return remaining.size === 0;
  } catch { return false; }
}

/** Fresh replay DATA must agree with every consumed row after the resolver
 * owner's join. The caller must supply the real replay, not a copied baseline. */
export function sameApplicationBuildResolutionReplay(coverage: ApplicationBuildResolutionCoverage, fresh: readonly Row[]): boolean {
  try {
    if (!covered.has(coverage)) return false;
    const required = new Map(coverage.consumed.map(row => [row.query, row.outcome]));
    let bytes = 0;
    for (const value of list(fresh)) {
      const { wire } = consumedRow(value);
      bytes += Buffer.byteLength(wire.query) + Buffer.byteLength(wire.outcome) + 64;
      if (bytes > maximumBytes || required.get(wire.query) !== wire.outcome) return false;
      required.delete(wire.query);
    }
    return required.size === 0;
  } catch { return false; }
}
