import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { analyzeApplicationSatellite, discoverApplicationSatelliteEntries, resolveSatelliteModule, type SatelliteDiagnostic } from './analysis.js';
import { type ApplicationSatelliteManifest, applicationSatelliteManifest } from './manifest.js';

/**
 * Pass 2 of the satellite build, on the hub side (design 01, 3.3).
 *
 * The hub is compiled from a generated entry that evaluates, in order:
 * 1. the prelude: imports only the contracts modules, and declares each
 *    relayed contract's one catalog producer, `{ kind: 'satellite', id }`;
 * 2. the hub's own entry, unchanged, so a hub handler's
 *    `application.events.of(Contract)` finds the satellite producer;
 * 3. the releases module: imports the hub members module and the operator
 *    role, checks each member the satellite reaches, and declares the role
 *    `satellite:<name>@<release>` whose `can(...)` is exactly the grant.
 *
 * Every hub bundle (discovery and runtime) is built from that entry, so the
 * catalog sources and roles agree everywhere the hub runs.
 */

export interface PrepareApplicationSatellitesOptions {
  /** The hub project root, where `satellites/<name>/satellite.ts` live. Default: the nearest package.json above the entrypoint. */
  readonly root?: string;
  /** The hub's own entry. */
  readonly entrypoint: string;
  /**
   * Where the generated prelude and releases modules go. Default
   * `<root>/.archimancy/satellites`. The generated hub entry itself sits beside
   * the hub's entry, so paths the hub declares relative to its entry (such as
   * migrations) keep their meaning.
   */
  readonly outDir?: string;
  /** The hub version the release names start from. Default: the project's package.json version. */
  readonly version?: string;
}

export type PreparedApplicationSatellites =
  | { readonly ok: true; readonly entrypoint: string; readonly hubEntrypoint: string; readonly manifests: readonly ApplicationSatelliteManifest[] }
  | { readonly ok: false; readonly diagnostics: readonly SatelliteDiagnostic[] };

/** A relative ES specifier, with the `.js` extension TypeScript sources are imported by. */
function specifier(fromDirectory: string, target: string): string {
  const path = relative(fromDirectory, target).split(sep).join('/').replace(/\.(?:m?ts|tsx)$/u, '.js');
  return path.startsWith('.') ? path : `./${path}`;
}

function rootPath(root: string, portable: string): string {
  return portable.startsWith('.') || portable.includes('/') && !portable.startsWith('@') ? resolve(root, portable) : portable;
}

function projectVersion(root: string): string | undefined {
  try {
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    return typeof version === 'string' && version.trim() ? version.trim() : undefined;
  } catch {
    return undefined;
  }
}

function packageRoot(from: string): string {
  let current = dirname(from);
  while (!existsSync(join(current, 'package.json'))) {
    const parent = dirname(current);
    if (parent === current) return dirname(from);
    current = parent;
  }
  return current;
}

/** The generated hub entry for a hub entry: beside it, so entry-relative paths still resolve. */
export function applicationSatelliteHubEntrypoint(hubEntrypoint: string): string {
  const extension = extname(hubEntrypoint);
  return join(dirname(hubEntrypoint), `${basename(hubEntrypoint, extension)}.satellite-hub${extension === '.tsx' ? '.ts' : extension || '.ts'}`);
}

/**
 * Analyses every satellite of the hub (pass 1) and writes the generated hub
 * entry (pass 2). With no satellites, the hub's own entry is returned
 * unchanged and nothing is written. Synchronous, so entrypoint resolution can
 * call it before any compiler pass.
 */
export function prepareApplicationSatellites(options: PrepareApplicationSatellitesOptions): PreparedApplicationSatellites {
  const hubEntrypoint = resolve(options.entrypoint);
  if (/\.satellite-hub\.[cm]?[jt]s$/u.test(hubEntrypoint)) return { ok: true, entrypoint: hubEntrypoint, hubEntrypoint, manifests: [] };
  const root = resolve(options.root ?? packageRoot(hubEntrypoint));
  const entries = discoverApplicationSatelliteEntries(root);
  if (entries.length === 0) return { ok: true, entrypoint: hubEntrypoint, hubEntrypoint, manifests: [] };
  const analyses = entries.map(entry => analyzeApplicationSatellite({ entry, root }));
  const diagnostics = analyses.flatMap(analysis => analysis.diagnostics);
  const names = new Map<string, string>();
  for (const analysis of analyses) {
    const previous = names.get(analysis.name);
    if (previous) diagnostics.push({ code: 'SATELLITE_DECLARATION_INVALID', message: `two satellites are named ${analysis.name} (${previous} and ${relative(root, analysis.entry)}).` });
    names.set(analysis.name, relative(root, analysis.entry));
  }
  const producers = new Map<string, string>();
  for (const analysis of analyses) {
    for (const contract of analysis.relayed) {
      const previous = producers.get(contract.eventId);
      if (previous && previous !== analysis.name) {
        diagnostics.push({ code: 'SATELLITE_EVENT_PRODUCER_CONFLICT', message: `relayed event ${contract.eventId} is emitted by satellites ${previous} and ${analysis.name}; a relayed contract has one producer.` });
      }
      producers.set(contract.eventId, analysis.name);
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics };
  const version = options.version ?? projectVersion(root);
  const manifests = analyses.map(analysis => applicationSatelliteManifest(analysis, { root, ...(version ? { version } : {}) }));
  if (!entrypointExportsHubApplication(hubEntrypoint, root, manifests)) {
    return { ok: true, entrypoint: hubEntrypoint, hubEntrypoint, manifests: [] };
  }
  const outDir = resolve(options.outDir ?? join(root, '.archimancy', 'satellites'));
  const entryOutDir = join(outDir, 'entries', entryArtifactKey(root, hubEntrypoint));
  const entrypoint = applicationSatelliteHubEntrypoint(hubEntrypoint);
  writeIfChanged(join(entryOutDir, 'hub-prelude.ts'), hubPreludeSource(root, entryOutDir, manifests));
  writeIfChanged(join(entryOutDir, 'hub-releases.ts'), hubReleasesSource(root, entryOutDir, hubEntrypoint, manifests));
  writeIfChanged(entrypoint, hubEntrySource(dirname(entrypoint), hubEntrypoint, entryOutDir));
  for (const manifest of manifests) writeIfChanged(join(outDir, manifest.name, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, entrypoint, hubEntrypoint, manifests };
}

function entryArtifactKey(root: string, hubEntrypoint: string): string {
  const stem = basename(hubEntrypoint, extname(hubEntrypoint)).replace(/[^a-zA-Z0-9_-]/gu, '_') || 'entry';
  const digest = createHash('sha256').update(relative(root, hubEntrypoint).split(sep).join('/')).digest('hex').slice(0, 10);
  return `${stem}-${digest}`;
}

/**
 * Only wrap an entry that exports (or re-exports) the hub application or one of
 * the satellites' declared hub role/members modules. Secondary entries such as
 * an operator entrypoint stay untouched instead of failing with SATELLITE_HUB_NOT_FOUND.
 */
function entrypointExportsHubApplication(
  hubEntrypoint: string,
  root: string,
  manifests: readonly ApplicationSatelliteManifest[],
): boolean {
  if (!existsSync(hubEntrypoint)) return false;
  const hubModules = new Set(manifests.flatMap(manifest => [rootPath(root, manifest.role.module), rootPath(root, manifest.membersModule)]));
  const visited = new Set<string>();
  const queue = [hubEntrypoint];
  while (queue.length > 0 && visited.size < 64) {
    const file = queue.pop();
    if (!file || visited.has(file) || !existsSync(file)) continue;
    visited.add(file);
    if (hubModules.has(file)) return true;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const target = resolveSatelliteModule(file, statement.moduleSpecifier.text);
        if (target.startsWith('/')) queue.push(target);
      } else if (ts.isVariableStatement(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const decl of statement.declarationList.declarations) {
          if (decl.initializer && ts.isCallExpression(decl.initializer) && ts.isIdentifier(decl.initializer.expression) && decl.initializer.expression.text === 'app') {
            return true;
          }
        }
      } else if (ts.isExportAssignment(statement) && ts.isCallExpression(statement.expression) && ts.isIdentifier(statement.expression.expression) && statement.expression.expression.text === 'app') {
        return true;
      }
    }
  }
  return false;
}

function writeIfChanged(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const current = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  if (current === contents) return;
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temporary, contents);
  renameSync(temporary, path);
}

const banner = '// Generated by the Archimancy satellite build. Do not edit.\n';

export function hubPreludeSource(root: string, outDir: string, manifests: readonly ApplicationSatelliteManifest[]): string {
  const imports: string[] = [];
  const declarations: string[] = [];
  let index = 0;
  for (const manifest of manifests) {
    for (const contract of manifest.relay) {
      const local = `__contract${index++}`;
      imports.push(`import { ${contract.export} as ${local} } from ${JSON.stringify(specifier(outDir, rootPath(root, contract.module)))};`);
      declarations.push(`declareApplicationSatelliteEventProducer(${local}, ${JSON.stringify(manifest.name)});`);
    }
  }
  if (declarations.length === 0) return `${banner}export {};\n`;
  return `${banner}import { declareApplicationSatelliteEventProducer } from '@archimancy/archimancy';\n${imports.join('\n')}\n\n${declarations.join('\n')}\n`;
}

export function hubReleasesSource(root: string, outDir: string, hubEntrypoint: string, manifests: readonly ApplicationSatelliteManifest[]): string {
  const imports = new Map<string, string>();
  const moduleLocal = (module: string) => {
    const path = rootPath(root, module);
    let local = imports.get(path);
    if (!local) {
      local = `__module${imports.size}`;
      imports.set(path, local);
    }
    return local;
  };
  const entryLocal = moduleLocal(hubEntrypoint);
  const releases = manifests.map((manifest) => {
    const members = moduleLocal(manifest.membersModule);
    const role = moduleLocal(manifest.role.module);
    const calls = manifest.calls.map(member => `${JSON.stringify(member)}: ${members}[${JSON.stringify(member)}]`).join(', ');
    const pulls = manifest.pulls.map(pull => `${JSON.stringify(pull.member)}: { member: ${members}[${JSON.stringify(pull.member)}], subscriptions: ${JSON.stringify(pull.subscriptions)} }`).join(', ');
    const mirrors = (manifest.mirrors ?? []).map(mirror => `${JSON.stringify(mirror.member)}: { member: ${members}[${JSON.stringify(mirror.member)}], id: ${JSON.stringify(mirror.id)}${mirror.scope ? `, scope: ${JSON.stringify(mirror.scope)}` : ''} }`).join(', ');
    const emits = JSON.stringify(manifest.relay.map(contract => ({ eventId: contract.eventId, name: contract.name, version: contract.version })));
    return `  {\n    satellite: ${JSON.stringify(manifest.name)},\n    release: ${JSON.stringify(manifest.release)},\n    role: ${role}[${JSON.stringify(manifest.role.export)}],\n`
      + `    scope: ${JSON.stringify(manifest.scope)},\n    calls: { ${calls} },\n    pulls: { ${pulls} },\n`
      + `${mirrors ? `    mirrors: { ${mirrors} },\n` : ''}`
      + `    emits: ${emits},\n`
      + `${manifest.requires.length > 0 ? `    requires: ${JSON.stringify(manifest.requires)},\n` : ''}  }`;
  });
  // Every live release's relayable contracts, once each, each under its own identifier:
  // the generated operations emit every contract through a stable identifier, as every operation must.
  const relayable = new Map<string, { readonly local: string; readonly line: string }>();
  for (const manifest of manifests) {
    for (const contract of manifest.relay) {
      if (relayable.has(contract.eventId)) continue;
      const local = `__relayed${relayable.size}`;
      relayable.set(contract.eventId, { local, line: `import { ${contract.export} as ${local} } from ${JSON.stringify(specifier(outDir, rootPath(root, contract.module)))};` });
    }
  }
  // Pulled predicates (G13): each release's where(...) functions, compiled into the hub's build.
  const predicates = new Map<string, string[]>();
  for (const manifest of manifests) {
    for (const pull of manifest.pulls) {
      for (const [subscription, predicate] of Object.entries(pull.predicates ?? {})) {
        predicates.set(subscription, [...predicates.get(subscription) ?? [], `    ${JSON.stringify(manifest.release)}: satelliteHubPredicate(${predicate}),`]);
      }
    }
  }
  const predicateEntries = [...predicates].map(([subscription, lines]) => `  ${JSON.stringify(subscription)}: {\n${lines.join('\n')}\n  },`);
  const contracts = [...relayable];
  const locals = contracts.map(([, { local }]) => local).join(', ');
  const cases = (indent: string, emit: (local: string) => string) => contracts
    .map(([eventId, { local }]) => `${indent}case ${JSON.stringify(eventId)}: ${emit(local)}; break;`).join('\n');
  const memberLocals = [...new Set(manifests.map(manifest => moduleLocal(manifest.membersModule)))];
  const importLines = [...imports].map(([path, local]) => `import * as ${local} from ${JSON.stringify(specifier(outDir, path))};`);
  return `${banner}import { declareApplicationSatelliteReleases, includeApplicationSatelliteHub } from '@archimancy/archimancy';\n`
    + `import {\n  openSatelliteDecision, openSatelliteRelay, satelliteDecisionInput, satelliteDecisionRejections, satelliteHubModule, satelliteHubPredicate,\n`
    + `  SatelliteRelayContractUnknown, satelliteRelayInput, satelliteRelayRejections, SatelliteRelayVoided,\n} from '@archimancy/runtime-satellite/hub-server';\n`
    + `${importLines.join('\n')}\n${contracts.map(([, { line }]) => line).join('\n')}\n\n`
    + `// Namespace members are read by name: a member the hub doesn't export is reported, not a bundler error.\n`
    + `const releases = [\n${releases.join(',\n')},\n] as never;\n`
    + `const entry = ${entryLocal} as Readonly<Record<string, unknown>>;\n`
    + `export const satelliteReleases = declareApplicationSatelliteReleases(entry, releases);\n`
    + `/** Every contract a live release may relay. */\nexport const satelliteRelayable = [${locals}] as const;\n\n`
    + `/** Hub members referenced by satellites, for the generated satellite hub worker. */\nexport const satelliteMembers: Readonly<Record<string, unknown>> = Object.freeze({ ${memberLocals.map(local => `...${local}`).join(', ')} });\n\n`
    + `/** The hub application resolved from the hub entry, for the generated satellite hub worker. */\n`
    + `export const satelliteApplication = Object.values(entry).find((candidate): candidate is { readonly name: string; readonly composition: object } => {\n`
    + `  if (!candidate || typeof candidate !== 'object' || typeof Reflect.get(candidate, 'role') !== 'function' || typeof Reflect.get(candidate, 'name') !== 'string' || !Reflect.has(candidate, 'composition')) return false;\n`
    + `  const firstRole = (releases as readonly { readonly role: { readonly id?: string; readonly name?: string } }[])[0]?.role;\n`
    + `  return firstRole ? firstRole.id === \`role:\${String(Reflect.get(candidate, 'name'))}:\${String(firstRole.name)}\` : true;\n`
    + `})!;\n\n`
    + `/** Pulled predicates by subscription id and release (G13); scope is applied before them. */\n`
    + `export const satellitePredicates = {\n${predicateEntries.join('\n')}${predicateEntries.length ? '\n' : ''}};\n\n`
    + `/** The hub side of the satellite channel (design 3.6.2): framework models and the relay and decision operations. */\n`
    + `export const satelliteHub = includeApplicationSatelliteHub(entry, releases, satelliteHubModule((models) => ({\n`
    + `  relay: models.SatelliteInstall.operation('relay', {\n`
    + `    input: satelliteRelayInput, record: models.SatelliteRelayReceipt, rejections: satelliteRelayRejections,\n`
    + `    events: [${locals}], transaction: { models: [models.SatelliteQuarantinedEvent, models.SatelliteQuarantineDecision] },\n`
    + `  }, async function relaySatelliteEvent(request, context) {\n`
    + `    const relayed = await openSatelliteRelay(request, context);\n`
    + `    switch (relayed.contract) {\n${cases('      ', local => `context.emit(${local}, relayed.payload as never, { partitionKey: relayed.partitionKey })`)}\n`
    + `      default: throw new SatelliteRelayContractUnknown(relayed.contract);\n    }\n`
    + `    return { outcome: 'accepted' };\n  }),\n`
    + `  decideQuarantined: models.SatelliteInstall.operation('decide-quarantined', {\n`
    + `    input: satelliteDecisionInput, record: models.SatelliteQuarantineDecision, rejections: satelliteDecisionRejections,\n`
    + `    events: [${locals ? `${locals}, ` : ''}SatelliteRelayVoided], transaction: { models: [models.SatelliteQuarantinedEvent, models.SatelliteRelayReceipt] },\n`
    + `  }, async function decideQuarantinedSatelliteEvent(request, context) {\n`
    + `    const decided = await openSatelliteDecision(request, context);\n`
    + `    if (request.decision === 'void') {\n      context.emit(SatelliteRelayVoided, decided.voided);\n      return decided.record;\n    }\n`
    + `    switch (decided.contract) {\n${cases('      ', local => `context.emit(${local}, decided.payload as never, { partitionKey: decided.partitionKey })`)}\n`
    + `      default: throw new SatelliteRelayContractUnknown(decided.contract);\n    }\n`
    + `    return decided.record;\n  }),\n})));\n`;
}

export function hubEntrySource(entryDirectory: string, hubEntrypoint: string, outDir: string): string {
  const module = (path: string) => JSON.stringify(specifier(entryDirectory, path));
  return `${banner}import ${module(join(outDir, 'hub-prelude.ts'))};\nexport * from ${module(hubEntrypoint)};\nexport { satelliteApplication, satelliteHub, satelliteMembers, satellitePredicates, satelliteRelayable, satelliteReleases } from ${module(join(outDir, 'hub-releases.ts'))};\n`;
}
