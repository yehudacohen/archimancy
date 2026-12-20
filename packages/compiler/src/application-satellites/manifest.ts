import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { SatelliteDiagnostic, SatelliteRelayedContract, SatelliteSourceAnalysis } from './analysis.js';

/**
 * The satellite manifest (design 01, 3.3): what pass 1 knows about a
 * satellite without evaluating it. The hub build reads it (pass 2) to bind
 * relayed contracts before any hub module runs and to declare the release's
 * generated role. Paths are relative to the hub project root, so a manifest
 * is byte-identical across fresh checkouts.
 */
export interface ApplicationSatelliteManifest {
  readonly schemaVersion: 'archimancy.satelliteManifest/v1alpha1';
  readonly name: string;
  readonly release: string;
  readonly entry: string;
  readonly satelliteExport: string;
  readonly membersModule: string;
  readonly role: { readonly export: string; readonly module: string };
  readonly scope: Readonly<Record<string, string>>;
  /** Hub members the satellite calls, or passes on as handles in a plain record. */
  readonly calls: readonly string[];
  /**
   * Hub members the satellite pulls, with the subscription ids it declares on
   * each, and each subscription's `where(...)` predicate as standalone
   * JavaScript the hub's build compiles in (G13).
   */
  readonly pulls: readonly { readonly member: string; readonly subscriptions: readonly string[]; readonly predicates?: Readonly<Record<string, string>> }[];
  /** Hub members the satellite mirrors into a local read table (design 3.4, G14). */
  readonly mirrors?: readonly { readonly member: string; readonly id: string; readonly scope?: 'shared' | 'workspace' | 'site' }[];
  /** The relay manifest: contracts the satellite emits and the hub accepts, each with its contracts module. */
  readonly relay: readonly (Omit<SatelliteRelayedContract, 'module'> & { readonly module: string })[];
  /** Events that stay on the machine. */
  readonly localEvents: readonly string[];
  readonly usesMe: boolean;
  /** Hub modules the satellite's included satellite modules require (design 3.7); the hub build checks it includes them. */
  readonly requires: readonly string[];
  /** Digest of the satellite's sources, its satellite modules and its contracts modules. */
  readonly sourceDigest: string;
}

export class ApplicationSatelliteBuildError extends Error {
  readonly code = 'SATELLITE_BUILD_REFUSED';
  constructor(readonly diagnostics: readonly SatelliteDiagnostic[]) {
    super(`SATELLITE_BUILD_REFUSED: ${diagnostics.map(diagnostic => `${diagnostic.code}${diagnostic.file ? ` (${diagnostic.file}:${diagnostic.line ?? 0})` : ''}: ${diagnostic.message}`).join('\n')}`);
    this.name = 'ApplicationSatelliteBuildError';
  }
}

function portable(root: string, path: string): string {
  return path.startsWith('/') ? relative(root, path).split(sep).join('/') : path;
}

/**
 * Builds the manifest from a clean analysis. The release is the hub's version
 * plus the source digest, so a satellite whose code or grant changes gets a
 * new release (and a new generated role) without a version bump.
 */
export function applicationSatelliteManifest(analysis: SatelliteSourceAnalysis, options: { readonly root: string; readonly version?: string }): ApplicationSatelliteManifest {
  if (analysis.diagnostics.length > 0) throw new ApplicationSatelliteBuildError(analysis.diagnostics);
  const digest = createHash('sha256');
  const inputs = [...new Set([...analysis.files, ...analysis.moduleFiles, ...analysis.relayed.map(contract => contract.module)])].sort();
  for (const file of inputs) digest.update(portable(options.root, file)).update('\0').update(readFileSync(file)).update('\0');
  const sourceDigest = `sha256:${digest.digest('hex')}`;
  const pulls = new Map<string, Set<string>>();
  const predicates = new Map<string, Record<string, string>>();
  const mirrors = new Map<string, { readonly member: string; readonly id: string; readonly scope?: 'shared' | 'workspace' | 'site' }>();
  for (const use of analysis.hubUses) {
    if (use.use === 'mirror' && use.subscription) {
      mirrors.set(use.member, { member: use.member, id: use.subscription, ...(use.mirrorScope ? { scope: use.mirrorScope } : {}) });
      continue;
    }
    if (use.use !== 'pull' || !use.subscription) continue;
    const subscriptions = pulls.get(use.member) ?? new Set<string>();
    subscriptions.add(use.subscription);
    pulls.set(use.member, subscriptions);
    if (use.predicate) predicates.set(use.member, { ...predicates.get(use.member), [use.subscription]: use.predicate });
  }
  const mirrorList = [...mirrors.values()].sort((a, b) => a.member.localeCompare(b.member));
  return Object.freeze({
    schemaVersion: 'archimancy.satelliteManifest/v1alpha1',
    name: analysis.name,
    release: `${options.version ?? '0.0.0'}+${sourceDigest.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    entry: portable(options.root, analysis.entry),
    satelliteExport: analysis.satelliteExport,
    membersModule: portable(options.root, analysis.membersModule),
    role: { export: analysis.role.export, module: portable(options.root, analysis.role.module) },
    scope: analysis.scope,
    calls: [...new Set(analysis.hubUses.filter(use => use.use !== 'pull' && use.use !== 'mirror').map(use => use.member))].sort(),
    pulls: [...pulls].map(([member, subscriptions]) => {
      const predicate = predicates.get(member);
      return { member, subscriptions: [...subscriptions].sort(), ...(predicate ? { predicates: predicate } : {}) };
    }).sort((a, b) => a.member.localeCompare(b.member)),
    ...(mirrorList.length > 0 ? { mirrors: mirrorList } : {}),
    relay: analysis.relayed.map(contract => ({ ...contract, module: portable(options.root, contract.module) })),
    localEvents: analysis.localEvents,
    usesMe: analysis.usesMe,
    requires: analysis.requires,
    sourceDigest,
  });
}
