import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareApplicationSatellites } from './hub.js';
import type { ApplicationSatelliteManifest } from './manifest.js';

/** The hub-side release as the evaluated hub resolved it (`satelliteReleases`, from `declareApplicationSatelliteReleases`). */
export interface ApplicationSatellitePlanRelease {
  readonly satellite: string;
  readonly release: string;
  readonly operatorRole: string;
  readonly generatedRole?: string;
  readonly grant: readonly { readonly member: string; readonly use: string; readonly target: string | readonly string[]; readonly scope: unknown }[];
}

/** What the satellite build composed, when it ran. */
export interface ApplicationSatellitePlanRuntime {
  readonly composed: readonly string[];
  readonly stubs: readonly string[];
}

function describeScope(use: string, scope: unknown): string {
  if (use === 'emit') return 'context from certificate';
  if (scope && typeof scope === 'object') {
    // typecast: a grant scope is framework metadata; only its own keys are read.
    const record = scope as Readonly<Record<string, unknown>>;
    if (use === 'pull' && typeof record.scope === 'string') {
      // typecast: forSatellites fields map scope kinds to payload paths.
      const fields = record.fields && typeof record.fields === 'object' ? Object.values(record.fields as Readonly<Record<string, string>>) : [];
      return `scope ${record.scope}${fields.length > 0 ? ` (fields ${fields.join(', ')})` : ''}`;
    }
  }
  return scope === undefined || scope === null ? 'unscoped' : 'scope as the operator role';
}

/**
 * Renders the satellites section of the hub plan (design 01, 3.2): each
 * release's inferred grant, its generated role and, when the satellite was
 * built, the runtime pieces it composes and the hub stubs its bundle carries.
 */
export function renderApplicationSatellitePlan(
  manifests: readonly ApplicationSatelliteManifest[],
  releases: readonly ApplicationSatellitePlanRelease[],
  runtimes: Readonly<Record<string, ApplicationSatellitePlanRuntime>> = {},
): string {
  const lines: string[] = [];
  for (const manifest of manifests) {
    const release = releases.find(candidate => candidate.satellite === manifest.name && candidate.release === manifest.release);
    const scope = Object.entries(manifest.scope).map(([key, value]) => `${key}=${value}`).join(' ');
    lines.push(`satellite ${manifest.name}@${manifest.release} (role ${release?.operatorRole ?? manifest.role.export}${scope ? `, scope ${scope}` : ''})`);
    if (!release) {
      lines.push('  inferred grant: not resolved (the hub entry was not evaluated with this release)');
      continue;
    }
    lines.push(`  inferred grant -> ${release.generatedRole ? `generated role ${release.generatedRole}` : 'no hub calls (no generated role)'}`);
    const width = Math.max(0, ...release.grant.map(entry => entry.member.length));
    for (const entry of release.grant) {
      const target = Array.isArray(entry.target) ? entry.target.join(', ') : String(entry.target);
      lines.push(`    ${entry.member.padEnd(width)}  ${entry.use.padEnd(9)}  ${describeScope(entry.use, entry.scope)}  [${target}]`);
    }
    lines.push(`  within ${release.operatorRole}: yes`);
    const runtime = runtimes[manifest.name];
    if (runtime) {
      lines.push(`  runtime: ${runtime.composed.join(', ')}`);
      lines.push(`  bundle: ${runtime.stubs.length} hub stub${runtime.stubs.length === 1 ? '' : 's'} (${runtime.stubs.join(', ') || 'none'}), no hub server code`);
    }
    if (manifest.localEvents.length > 0) lines.push(`  local events: ${manifest.localEvents.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The satellites section of `archimancy plan` for a hub entry, or `undefined`
 * when the hub has no satellites. It evaluates the generated hub entry, as
 * planning evaluates any application module, to read the releases' inferred
 * grants.
 */
export async function applicationSatellitePlanSection(entrypoint: string): Promise<string | undefined> {
  const prepared = prepareApplicationSatellites({ entrypoint: resolve(entrypoint) });
  if (!prepared.ok || prepared.manifests.length === 0) return undefined;
  // static-import-exception: the generated hub entry is the application module being planned. typecast: it exports its releases.
  const hub = await import(pathToFileURL(prepared.entrypoint).href) as { readonly satelliteReleases?: readonly ApplicationSatellitePlanRelease[] };
  return renderApplicationSatellitePlan(prepared.manifests, hub.satelliteReleases ?? []);
}
