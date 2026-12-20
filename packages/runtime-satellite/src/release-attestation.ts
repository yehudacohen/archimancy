import { createHash } from 'node:crypto';

/**
 * The SBOM and build provenance the pipeline attaches to each satellite
 * release (design 3.7 T13). Both are release targets, so the targets role
 * signs them with the artifact; nothing here publishes anything.
 *
 * - SBOM: CycloneDX 1.6 JSON, from the lockfile's dependency closure of the
 *   satellite's package (registry packages with their integrity digests,
 *   workspace packages built from the same commit).
 * - Provenance: an in-toto v1 statement with a SLSA v1 provenance predicate.
 */
export interface SatelliteSbomComponent {
  readonly name: string;
  readonly version: string;
  /** `registry` packages carry the lockfile's integrity digest; `workspace` packages come from the build's commit. */
  readonly source: 'registry' | 'workspace';
  readonly integrity?: string;
}

/**
 * The dependency closure of one workspace package in a `bun.lock` (text
 * lockfile, version 1): every registry and workspace package it can load.
 */
export function satelliteSbomComponentsFromBunLock(lockText: string, workspacePath: string): readonly SatelliteSbomComponent[] {
  const lock = parseBunLock(lockText);
  const workspace = lock.workspaces[workspacePath];
  if (!workspace) throw new Error(`The lockfile has no workspace ${workspacePath}.`);
  const components = new Map<string, SatelliteSbomComponent>();
  const visited = new Set<string>();
  const visit = (name: string, parentKey: string | undefined) => {
    // Bun nests a conflicting version under its dependent's key (`parent/name`).
    const key = parentKey && lock.packages[`${parentKey}/${name}`] ? `${parentKey}/${name}` : name;
    if (visited.has(key)) return;
    visited.add(key);
    const entry = lock.packages[key];
    if (!entry) throw new Error(`The lockfile has no package ${key}.`);
    const [resolution, , info, integrity] = entry;
    const at = resolution.lastIndexOf('@');
    const resolvedName = resolution.slice(0, at);
    const reference = resolution.slice(at + 1);
    if (reference.startsWith('workspace:')) {
      const member = lock.workspaces[reference.slice('workspace:'.length)];
      components.set(resolution, { name: resolvedName, version: member?.version ?? '0.0.0', source: 'workspace' });
      for (const dependency of Object.keys(dependenciesOf(member))) visit(dependency, undefined);
      return;
    }
    components.set(resolution, { name: resolvedName, version: reference, source: 'registry', ...(typeof integrity === 'string' ? { integrity } : {}) });
    for (const dependency of Object.keys(dependenciesOf(info))) visit(dependency, key);
  };
  for (const dependency of Object.keys(dependenciesOf(workspace))) visit(dependency, undefined);
  return Object.freeze([...components.values()].sort((left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version)));
}

export function satelliteReleaseSbom(input: {
  readonly satellite: string;
  readonly version: string;
  readonly artifact: { readonly fileName: string; readonly sha256: string };
  readonly components: readonly SatelliteSbomComponent[];
  readonly createdAt: Date;
}): object {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${uuidFrom(`${input.satellite}@${input.version}:${input.artifact.sha256}`)}`,
    version: 1,
    metadata: {
      timestamp: input.createdAt.toISOString(),
      component: {
        type: 'application',
        'bom-ref': `satellite:${input.satellite}@${input.version}`,
        name: input.satellite,
        version: input.version,
        hashes: [{ alg: 'SHA-256', content: input.artifact.sha256 }],
        properties: [{ name: 'archimancy:artifact', value: input.artifact.fileName }],
      },
    },
    components: input.components.map(component => ({
      type: 'library',
      'bom-ref': `${component.name}@${component.version}`,
      name: component.name,
      version: component.version,
      ...(component.source === 'registry' ? { purl: npmPurl(component.name, component.version) } : {}),
      ...(component.integrity ? { hashes: [integrityHash(component.integrity)] } : {}),
      properties: [{ name: 'archimancy:source', value: component.source }],
    })),
  };
}

export function satelliteReleaseProvenance(input: {
  readonly satellite: string;
  readonly version: string;
  readonly platform: string;
  readonly channel: string;
  readonly artifact: { readonly fileName: string; readonly sha256: string };
  readonly sbomSha256: string;
  readonly source: { readonly repository: string; readonly commit: string };
  readonly lockfileSha256: string;
  /** The build platform's identity, for example the CI workflow. */
  readonly builder: { readonly id: string };
  readonly invocationId: string;
  readonly startedOn: Date;
  readonly finishedOn: Date;
}): object {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: input.artifact.fileName, digest: { sha256: input.artifact.sha256 } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: 'urn:archimancy:satellite-build:v1',
        externalParameters: { satellite: input.satellite, version: input.version, platform: input.platform, channel: input.channel },
        resolvedDependencies: [
          { uri: input.source.repository, digest: { gitCommit: input.source.commit } },
          { name: 'bun.lock', digest: { sha256: input.lockfileSha256 } },
        ],
      },
      runDetails: {
        builder: { id: input.builder.id },
        metadata: { invocationId: input.invocationId, startedOn: input.startedOn.toISOString(), finishedOn: input.finishedOn.toISOString() },
        byproducts: [{ name: `${input.artifact.fileName}.sbom.json`, digest: { sha256: input.sbomSha256 } }],
      },
    },
  };
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

interface BunLock {
  readonly workspaces: Readonly<Record<string, BunLockWorkspace>>;
  readonly packages: Readonly<Record<string, readonly [string, string?, BunLockInfo?, string?]>>;
}

interface BunLockWorkspace extends BunLockInfo {
  readonly name?: string;
  readonly version?: string;
}

interface BunLockInfo {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

function dependenciesOf(info: BunLockInfo | undefined): Readonly<Record<string, string>> {
  return { ...info?.dependencies, ...info?.optionalDependencies };
}

function parseBunLock(text: string): BunLock {
  // bun.lock is JSON with trailing commas.
  const value: unknown = JSON.parse(text.replace(/,(\s*[}\]])/gu, '$1'));
  if (typeof value !== 'object' || value === null || !('workspaces' in value) || !('packages' in value)) throw new Error('Not a bun.lock text lockfile.');
  // typecast: the two top-level maps were checked; entries are read defensively above.
  return value as BunLock;
}

function npmPurl(name: string, version: string): string {
  return `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;
}

function integrityHash(integrity: string): { readonly alg: string; readonly content: string } {
  const [algorithm = '', digest = ''] = integrity.split('-', 2);
  const alg = { sha512: 'SHA-512', sha384: 'SHA-384', sha256: 'SHA-256', sha1: 'SHA-1' }[algorithm] ?? algorithm.toUpperCase();
  return { alg, content: Buffer.from(digest, 'base64').toString('hex') };
}

/** A stable UUID (version 8 layout) from a name, so the same release gets the same serial number. */
function uuidFrom(name: string): string {
  const hex = createHash('sha256').update(name).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
