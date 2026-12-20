import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  type ApplicationAgenticStartSelection,
  applicationAgenticStartLineagePath,
  applicationAgenticStartDefinition,
  applicationAgenticStartModules,
  applicationAgenticStartSelection,
  applicationStartTemplateRevision,
  projectApplicationAgenticStartManagedPackage,
  renderApplicationAgenticStartManagedPackage,
  renderApplicationAgenticStartTemplates,
} from '@archimancy/start-agentic';

export type ApplicationStartUpdatePathState =
  | 'unchanged'
  | 'application-edited'
  | 'upstream-added'
  | 'upstream-removed'
  | 'cleanly-applicable'
  | 'conflict';

export interface ApplicationStartUpdatePath {
  readonly path: string;
  readonly state: ApplicationStartUpdatePathState;
  readonly securityRelevant: boolean;
  readonly compatibilityChanging: boolean;
  readonly baselineDigest?: string;
  readonly applicationDigest?: string;
  readonly availableDigest?: string;
}

/**
 * How the module selection in `.archimancy-start.json` differs from what was
 * last applied. A removed module that owns tables is `retained` (its schema
 * stays, no drop) until the product records an approved data disposition for
 * it, and only then `retired`.
 */
export interface ApplicationStartModuleChange {
  readonly module: string;
  readonly change: 'added' | 'removed' | 'retained' | 'retirement-pending' | 'retired';
  readonly tables: readonly string[];
  readonly types: readonly string[];
  readonly disposition?: ApplicationStartDataDisposition;
}

/** A product-owned, approved decision about a removed module's data. */
export interface ApplicationStartDataDisposition {
  /** `verified-empty` adds a guard migration that refuses the drop while any row remains. */
  readonly disposition: 'verified-empty' | 'archived';
  readonly approvedBy: string;
  readonly approvedAt: string;
  /** Where the authorized archive is kept; required for `archived`. */
  readonly archive?: string;
}

export interface ApplicationStartUpdateReport {
  readonly apiVersion: 'archimancy.startUpdateReport/v1alpha1';
  readonly start: string;
  readonly projectName: string;
  readonly modules: readonly string[];
  readonly moduleChanges: readonly ApplicationStartModuleChange[];
  readonly installedVersion: string;
  readonly availableVersion: string;
  readonly installedTemplateRevision: string;
  readonly currentTemplateRevision: string;
  readonly updateAvailable: boolean;
  readonly conflicts: boolean;
  readonly paths: readonly ApplicationStartUpdatePath[];
}

export interface AppliedApplicationStartUpdate {
  readonly apiVersion: 'archimancy.startUpdateResult/v1alpha1';
  readonly applied: readonly string[];
  readonly removed: readonly string[];
  readonly preserved: readonly string[];
  /** Project commands run after the source update: install, migrations, routes. */
  readonly commands: readonly ApplicationStartUpdateCommand[];
  readonly report: ApplicationStartUpdateReport;
}

export interface ApplicationStartUpdateCommand {
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly cwd: string;
}

export interface ApplyApplicationStartUpdateOptions {
  /** Runs a project command; defaults to spawning it with inherited output. */
  readonly run?: (command: ApplicationStartUpdateCommand) => Promise<void>;
}

interface ApplicationStartLineage {
  readonly apiVersion:
    | 'archimancy.startLineage/v1alpha1'
    | 'archimancy.startLineage/v1alpha2'
    | 'archimancy.startLineage/v1alpha3';
  readonly start: string;
  readonly startVersion: string;
  readonly projectName: string;
  readonly example?: 'product' | 'research';
  readonly modules?: readonly string[];
  readonly appliedModules?: readonly string[];
  readonly retainedModules?: Readonly<Record<string, {
    readonly tables: readonly string[];
    readonly types: readonly string[];
  }>>;
  readonly dataDispositions?: Readonly<Record<string, ApplicationStartDataDisposition>>;
  readonly packageVersion?: string;
  readonly context?: string;
  readonly templateRevision: string;
  readonly files: Readonly<Record<string, string>>;
}

interface ApplicationStartUpdatePlan {
  readonly lineage: ApplicationStartLineage;
  readonly previous: ApplicationAgenticStartSelection;
  readonly current: ApplicationAgenticStartSelection;
  readonly available: Readonly<Record<string, string>>;
  readonly moduleChanges: readonly ApplicationStartModuleChange[];
  readonly report: ApplicationStartUpdateReport;
}

export async function checkApplicationStartUpdate(
  projectRoot: string,
): Promise<ApplicationStartUpdateReport> {
  const root = await realpath(resolve(projectRoot));
  return (await planApplicationStartUpdate(root)).report;
}

async function planApplicationStartUpdate(
  root: string,
): Promise<ApplicationStartUpdatePlan> {
  const lineage = await readLineage(root);
  if (lineage.start !== applicationAgenticStartDefinition.name) {
    throw new Error(
      `Start lineage names ${lineage.start}, but this CLI can check only ${applicationAgenticStartDefinition.name}.`,
    );
  }
  const { previous, current, moduleChanges } = moduleSelectionPlan(lineage);
  const currentTemplates = await renderApplicationAgenticStartTemplates(
    lineage.projectName,
    current,
  );
  const available: Readonly<Record<string, string>> = Object.freeze({
    ...currentTemplates,
    ...('package.json' in lineage.files
      ? {
        'package.json': renderApplicationAgenticStartManagedPackage(
          lineage.projectName,
          current,
          lineage.packageVersion ?? `^${lineage.startVersion}`,
          lineage.context,
        ),
      }
      : {}),
  });
  const currentDigests = Object.fromEntries(
    Object.entries(available).map(([path, source]) => [path, digest(source)]),
  );
  const currentTemplateRevision = lineage.apiVersion
    === 'archimancy.startLineage/v1alpha1'
    ? digest(JSON.stringify(currentDigests))
    : applicationStartTemplateRevision(currentDigests);
  const paths = [...new Set([
    ...Object.keys(lineage.files),
    ...Object.keys(currentDigests),
  ])].sort();
  const results: ApplicationStartUpdatePath[] = [];
  for (const path of paths) {
    validateTemplatePath(path);
    const baselineDigest = lineage.files[path];
    const currentDigest = currentDigests[path];
    const applicationDigest = await projectFileDigest(
      root,
      path,
      current,
      previous,
    );
    results.push({
      path,
      state: updatePathState(
        baselineDigest,
        currentDigest,
        applicationDigest,
      ),
      securityRelevant: isSecurityRelevantStartPath(path),
      compatibilityChanging: isCompatibilityChangingStartPath(path),
      ...(baselineDigest ? { baselineDigest } : {}),
      ...(applicationDigest ? { applicationDigest } : {}),
      ...(currentDigest ? { availableDigest: currentDigest } : {}),
    });
  }
  const updateAvailable =
    lineage.startVersion !== applicationAgenticStartDefinition.version
    || lineage.templateRevision !== currentTemplateRevision
    || moduleChanges.some(({ change }) => change !== 'retirement-pending');
  return {
    lineage,
    previous,
    current,
    available,
    moduleChanges,
    report: Object.freeze({
      apiVersion: 'archimancy.startUpdateReport/v1alpha1',
      start: lineage.start,
      projectName: lineage.projectName,
      modules: current.modules ?? [],
      moduleChanges,
      installedVersion: lineage.startVersion,
      availableVersion: applicationAgenticStartDefinition.version,
      installedTemplateRevision: lineage.templateRevision,
      currentTemplateRevision,
      updateAvailable,
      conflicts: results.some(({ state }) => state === 'conflict'),
      paths: Object.freeze(results),
    }),
  };
}

/**
 * Compares the tracked `modules` selection with the last applied one. A
 * removed module that owns tables keeps its schema (and so its tables) unless
 * the lineage records an approved data disposition for it.
 */
function moduleSelectionPlan(lineage: ApplicationStartLineage): {
  readonly previous: ApplicationAgenticStartSelection;
  readonly current: ApplicationAgenticStartSelection;
  readonly moduleChanges: readonly ApplicationStartModuleChange[];
} {
  const example = lineage.example;
  const applied = lineage.appliedModules ?? [];
  const previouslyRetained = Object.keys(lineage.retainedModules ?? {}).sort();
  const previous = applicationAgenticStartSelection({
    ...(example ? { example } : {}),
    modules: applied,
    retainedModules: previouslyRetained,
  });
  const desired = applicationAgenticStartSelection({
    ...(example ? { example } : {}),
    modules: lineage.modules ?? [],
  }).modules ?? [];
  const moduleChanges: ApplicationStartModuleChange[] = [];
  const retained: string[] = [];
  const owned = (id: string) => {
    const schema = applicationAgenticStartModules[id]?.schema;
    return {
      tables: schema?.tables ?? lineage.retainedModules?.[id]?.tables ?? [],
      types: schema?.types ?? lineage.retainedModules?.[id]?.types ?? [],
    };
  };
  for (const id of desired) {
    if (!applied.includes(id)) {
      moduleChanges.push({ module: id, change: 'added', ...owned(id) });
    }
  }
  for (const id of [...new Set([...applied, ...previouslyRetained])].sort()) {
    if (desired.includes(id)) continue;
    const objects = owned(id);
    if (objects.tables.length === 0 && objects.types.length === 0) {
      moduleChanges.push({ module: id, change: 'removed', ...objects });
      continue;
    }
    const disposition = lineage.dataDispositions?.[id];
    if (!disposition) {
      retained.push(id);
      moduleChanges.push({
        module: id,
        change: previouslyRetained.includes(id) ? 'retirement-pending' : 'retained',
        ...objects,
      });
      continue;
    }
    moduleChanges.push({ module: id, change: 'retired', ...objects, disposition });
  }
  return {
    previous,
    current: applicationAgenticStartSelection({
      ...(example ? { example } : {}),
      modules: desired,
      retainedModules: retained,
    }),
    moduleChanges: Object.freeze(moduleChanges),
  };
}

/**
 * Applies only a conflict-free semantic Start update. Application-owned files
 * and application-owned package.json entries are retained. The optimistic
 * digest check closes the gap between planning and mutation. After the source
 * update it installs changed packages and generates the forward migration for
 * added or retired module tables; the lineage is written last, so a failed
 * command leaves the module change pending and a rerun completes it.
 */
export async function applyApplicationStartUpdate(
  projectRoot: string,
  options: ApplyApplicationStartUpdateOptions = {},
): Promise<AppliedApplicationStartUpdate> {
  const root = await realpath(resolve(projectRoot));
  const run = options.run ?? runProjectCommand;
  const plan = await planApplicationStartUpdate(root);
  const { lineage, report, available } = plan;
  if (report.conflicts) {
    const paths = report.paths
      .filter(({ state }) => state === 'conflict')
      .map(({ path }) => path)
      .join(', ');
    throw new Error(
      `Start update has conflicts and made no changes: ${paths}. Resolve or preserve them explicitly before applying.`,
    );
  }
  const applied: string[] = [];
  const removed: string[] = [];
  const preserved: string[] = [];

  // Complete the optimistic-concurrency preflight before the first write. A
  // late application edit must never leave a partially applied Start update.
  for (const pathPlan of report.paths) {
    validateTemplatePath(pathPlan.path);
    const observedDigest = await projectFileDigest(
      root,
      pathPlan.path,
      plan.current,
      plan.previous,
    );
    if (observedDigest !== pathPlan.applicationDigest) {
      throw new Error(
        `Start update made no changes because ${pathPlan.path} changed after planning. Run the command again.`,
      );
    }
  }

  for (const pathPlan of report.paths) {
    if (pathPlan.state === 'application-edited') {
      preserved.push(pathPlan.path);
      continue;
    }
    if (pathPlan.state === 'upstream-removed') {
      await unlink(resolve(root, pathPlan.path));
      removed.push(pathPlan.path);
      continue;
    }
    if (
      pathPlan.state !== 'cleanly-applicable'
      && pathPlan.state !== 'upstream-added'
    ) {
      continue;
    }
    const source = available[pathPlan.path];
    if (source === undefined) {
      throw new Error(
        `Start update plan for ${pathPlan.path} has no maintained source.`,
      );
    }
    const output = resolve(root, pathPlan.path);
    await mkdir(resolve(output, '..'), { recursive: true });
    if (pathPlan.path === 'package.json' && pathPlan.applicationDigest) {
      const applicationSource = await readFile(output, 'utf8');
      const baseline = renderApplicationAgenticStartManagedPackage(
        lineage.projectName,
        plan.previous,
        lineage.packageVersion ?? `^${lineage.startVersion}`,
        lineage.context,
      );
      await writeFile(
        output,
        mergeManagedPackageSource(applicationSource, source, baseline),
      );
    } else {
      await writeFile(output, source);
    }
    applied.push(pathPlan.path);
  }

  const commands = await runModuleCommands(root, plan, [...applied, ...removed], run);

  const files = Object.fromEntries(
    Object.entries(available).map(([path, source]) => [path, digest(source)]),
  );
  const retainedModules = Object.fromEntries(
    plan.moduleChanges
      .filter(({ change }) => change === 'retained' || change === 'retirement-pending')
      .map(({ module, tables, types }) => [module, { tables, types }]),
  );
  const trackedLineage = {
    apiVersion: 'archimancy.startLineage/v1alpha3',
    start: applicationAgenticStartDefinition.name,
    startVersion: applicationAgenticStartDefinition.version,
    generatorVersion: applicationAgenticStartDefinition.version,
    projectName: lineage.projectName,
    ...(lineage.example ? { example: lineage.example } : {}),
    modules: plan.current.modules ?? [],
    appliedModules: plan.current.modules ?? [],
    ...(Object.keys(retainedModules).length > 0 ? { retainedModules } : {}),
    ...(lineage.dataDispositions && Object.keys(lineage.dataDispositions).length > 0
      ? { dataDispositions: lineage.dataDispositions }
      : {}),
    ...(lineage.packageVersion ? { packageVersion: lineage.packageVersion } : {}),
    ...(lineage.context ? { context: lineage.context } : {}),
    templateRevision: applicationStartTemplateRevision(files),
    files,
    upstream: applicationAgenticStartDefinition.generator.upstream,
    tanstackStart: applicationAgenticStartDefinition.compatibility.tanstackStart,
  };
  const lineagePath = resolve(root, applicationAgenticStartLineagePath);
  const temporaryLineagePath = `${lineagePath}.tmp-${process.pid}`;
  await writeFile(
    temporaryLineagePath,
    `${JSON.stringify(trackedLineage, null, 2)}\n`,
  );
  await rename(temporaryLineagePath, lineagePath);

  return Object.freeze({
    apiVersion: 'archimancy.startUpdateResult/v1alpha1',
    applied: Object.freeze(applied),
    removed: Object.freeze(removed),
    preserved: Object.freeze(preserved),
    commands: Object.freeze(commands),
    report: await checkApplicationStartUpdate(root),
  });
}

/**
 * Installs changed package entries, then writes the forward migrations for
 * module tables: a create for an added module, and for a retired module an
 * optional emptiness guard followed by the drop Drizzle generates once the
 * schema export is gone. Each step is idempotent, so a retry after a failure
 * neither duplicates a guard nor drops anything twice.
 */
async function runModuleCommands(
  root: string,
  plan: ApplicationStartUpdatePlan,
  changedPaths: readonly string[],
  run: (command: ApplicationStartUpdateCommand) => Promise<void>,
): Promise<ApplicationStartUpdateCommand[]> {
  const commands: ApplicationStartUpdateCommand[] = [];
  const execute = async (executable: string, args: readonly string[]) => {
    const command = { executable, arguments: args, cwd: root };
    commands.push(command);
    await run(command);
  };
  // Template-only updates run nothing, as before; module changes do.
  const changes = plan.moduleChanges.filter(({ change }) => change !== 'retirement-pending');
  if (changes.length === 0) return commands;
  await execute('bun', ['install']);
  const stateful = changes.filter(({ change, tables, types }) =>
    change !== 'retained' && tables.length + types.length > 0);
  for (const change of stateful) {
    if (change.change !== 'retired' || change.tables.length === 0) continue;
    const name = retirementGuardName(change);
    if (await journalHasTag(root, name)) continue;
    await execute('bun', ['x', 'drizzle-kit', 'generate', '--custom', `--name=${name}`]);
    const tag = await journalTagEndingWith(root, name);
    if (!tag) {
      throw new Error(`drizzle-kit did not record the ${name} guard migration in drizzle/meta/_journal.json.`);
    }
    await writeFile(resolve(root, 'drizzle', `${tag}.sql`), retirementGuardSql(change));
  }
  if (stateful.length > 0) {
    await execute('bun', ['run', 'db:generate']);
  }
  if (changedPaths.some(path => path.startsWith('src/routes/'))) {
    await execute('bun', ['run', 'generate-routes']);
  }
  return commands;
}

function retirementGuardName(change: ApplicationStartModuleChange): string {
  const approval = digest(JSON.stringify(change.disposition ?? {})).slice('sha256:'.length, 'sha256:'.length + 8);
  return `retire_${change.module.replaceAll('-', '_')}_${approval}`;
}

/**
 * Refuses the retirement while another table still references one of the
 * module's tables (Drizzle drops them with CASCADE, which would remove that
 * foreign key), and for `verified-empty` while any of them holds a row.
 */
function retirementGuardSql(change: ApplicationStartModuleChange): string {
  const owned = change.tables.map(table => `'${quoteSqlLiteral(table)}'`).join(', ');
  const references = [
    '  SELECT count(*) INTO outside_references FROM pg_constraint constraint_row',
    '    JOIN pg_class referenced ON referenced.oid = constraint_row.confrelid',
    '    JOIN pg_class referencing ON referencing.oid = constraint_row.conrelid',
    `    WHERE constraint_row.contype = 'f' AND referenced.relname IN (${owned})`,
    `      AND referencing.relname NOT IN (${owned});`,
    '  IF outside_references > 0 THEN',
    `    RAISE EXCEPTION 'Agentic Start module ${quoteSqlLiteral(change.module)} retirement refused: another table still references its tables.';`,
    '  END IF;',
  ].join('\n');
  // Dynamic SQL, so the guard also plans when a table is already gone.
  const checks = change.disposition?.disposition === 'verified-empty'
    ? change.tables.map((table) => {
      const identifier = quoteSqlIdentifier(table);
      return [
        `  IF to_regclass('${quoteSqlLiteral(identifier)}') IS NOT NULL THEN`,
        `    EXECUTE 'SELECT EXISTS (SELECT 1 FROM ${quoteSqlLiteral(identifier)} LIMIT 1)' INTO has_rows;`,
        '    IF has_rows THEN',
        `      RAISE EXCEPTION 'Agentic Start module ${quoteSqlLiteral(change.module)} retirement refused: ${quoteSqlLiteral(table)} still holds rows (disposition verified-empty).';`,
        '    END IF;',
        '  END IF;',
      ].join('\n');
    })
    : [];
  return [
    `-- Guard for retiring Agentic Start module ${change.module} (${change.disposition?.disposition ?? 'unknown'}), approved by ${change.disposition?.approvedBy ?? 'unknown'} at ${change.disposition?.approvedAt ?? 'unknown'}.`,
    "-- The following generated migration drops the module's tables only after this check passes.",
    'DO $$',
    'DECLARE',
    '  has_rows boolean;',
    '  outside_references integer;',
    'BEGIN',
    references,
    ...checks,
    'END $$;',
    '',
  ].join('\n');
}

function quoteSqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function quoteSqlLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

async function journalTags(root: string): Promise<readonly string[]> {
  const path = resolve(root, 'drizzle/meta/_journal.json');
  let source: string;
  try {
    source = await readFile(path, 'utf8');
  } catch (cause) {
    if (isNotFoundError(cause)) return [];
    throw cause;
  }
  const parsed: unknown = JSON.parse(source);
  const entries = objectRecord(parsed).entries;
  return Array.isArray(entries)
    ? entries.flatMap(entry => {
      const tag = objectRecord(entry).tag;
      return typeof tag === 'string' ? [tag] : [];
    })
    : [];
}

async function journalHasTag(root: string, name: string): Promise<boolean> {
  return (await journalTagEndingWith(root, name)) !== undefined;
}

async function journalTagEndingWith(root: string, name: string): Promise<string | undefined> {
  return (await journalTags(root)).find(tag => tag.endsWith(`_${name}`));
}

async function runProjectCommand(command: ApplicationStartUpdateCommand): Promise<void> {
  await new Promise<void>((resolveCommand, rejectCommand) => {
    const child = spawn(command.executable, [...command.arguments], {
      cwd: command.cwd,
      stdio: 'inherit',
    });
    child.once('error', rejectCommand);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolveCommand();
        return;
      }
      rejectCommand(new Error(
        `${command.executable} ${command.arguments.join(' ')} failed${
          signal ? ` with signal ${signal}` : ` with exit code ${code ?? 1}`
        }. Fix the cause and run the update again; the module change stays pending.`,
      ));
    });
  });
}

/**
 * Merges the current managed entries into the application's package.json.
 * Entries the Start managed before but no longer manages (a removed module's
 * packages) are removed when the application still has the managed value.
 */
function mergeManagedPackageSource(
  applicationSource: string,
  managedSource: string,
  baselineSource: string,
): string {
  const application = parsePackageRecord(applicationSource);
  const managed = parsePackageRecord(managedSource);
  const baseline = parsePackageRecord(baselineSource);
  const merge = (key: string) => {
    const current = objectRecord(managed[key]);
    const previous = objectRecord(baseline[key]);
    const retained = Object.fromEntries(
      Object.entries(objectRecord(application[key])).filter(([entry, value]) =>
        entry in current || !(entry in previous) || previous[entry] !== value),
    );
    return { ...retained, ...current };
  };
  return `${JSON.stringify({
    ...application,
    name: managed.name,
    scripts: merge('scripts'),
    archimancy: merge('archimancy'),
    imports: merge('imports'),
    overrides: merge('overrides'),
    dependencies: merge('dependencies'),
    devDependencies: merge('devDependencies'),
  }, null, 2)}\n`;
}

function parsePackageRecord(source: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(source);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Generated package.json must contain an object.');
  }
  // typecast: the object/array guard above establishes a keyed package record.
  return parsed as Record<string, unknown>;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    // typecast: the preceding runtime guard establishes a plain keyed object.
    ? value as Record<string, unknown>
    : {};
}

function updatePathState(
  baseline: string | undefined,
  current: string | undefined,
  application: string | undefined,
): ApplicationStartUpdatePathState {
  if (!baseline) return application ? 'conflict' : 'upstream-added';
  if (!current) {
    if (!application) return 'unchanged';
    return application === baseline ? 'upstream-removed' : 'conflict';
  }
  if (application === current) return 'unchanged';
  if (baseline === current) {
    return application === baseline ? 'unchanged' : 'application-edited';
  }
  if (application === baseline) return 'cleanly-applicable';
  return 'conflict';
}

async function readLineage(root: string): Promise<ApplicationStartLineage> {
  const tracked = resolve(root, applicationAgenticStartLineagePath);
  const legacy = resolve(root, '.archimancy/start-lineage.json');
  const path = await lstat(tracked).then(() => tracked).catch((cause) => {
    if (isNotFoundError(cause)) return legacy;
    throw cause;
  });
  const label = relative(root, path).split(sep).join('/');
  await assertRegularProjectFile(root, path, label);
  // typecast: JSON.parse is deliberately reintroduced as unknown before the complete lineage validation below.
  const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Start lineage must be a JSON object.');
  }
  // typecast: the preceding object guard permits keyed inspection while every public field remains validated below.
  const value = parsed as Record<string, unknown>;
  const files = value.files;
  const modular = value.apiVersion === 'archimancy.startLineage/v1alpha3';
  if (
    (value.apiVersion !== 'archimancy.startLineage/v1alpha1'
      && value.apiVersion !== 'archimancy.startLineage/v1alpha2'
      && !modular)
    || typeof value.start !== 'string'
    || typeof value.startVersion !== 'string'
    || typeof value.projectName !== 'string'
    || !/^[a-z][a-z0-9-]*$/u.test(value.projectName)
    || (value.example !== 'product' && value.example !== 'research'
      && !(modular && value.example === undefined))
    || (modular && (!isStringList(value.modules) || !isStringList(value.appliedModules)))
    || typeof value.templateRevision !== 'string'
    || !files
    || typeof files !== 'object'
    || Array.isArray(files)
  ) {
    throw new Error(
      'Start lineage is incomplete. Regenerate the application with a current v0.7 Start before checking updates.',
    );
  }
  for (const [path, fileDigest] of Object.entries(files)) {
    validateTemplatePath(path);
    if (typeof fileDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(fileDigest)) {
      throw new Error(`Start lineage digest for ${path} is invalid.`);
    }
  }
  validateRetainedModules(value.retainedModules);
  validateDataDispositions(value.dataDispositions);
  // typecast: all lineage fields and every file digest have been validated before exposing the trusted contract.
  return value as unknown as ApplicationStartLineage;
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function validateRetainedModules(value: unknown): void {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Start lineage retainedModules must map module ids to their retained tables.');
  }
  for (const [id, retained] of Object.entries(value)) {
    const record = objectRecord(retained);
    if (!isStringList(record.tables) || !isStringList(record.types)) {
      throw new Error(`Start lineage retainedModules.${id} must list its tables and types.`);
    }
  }
}

/**
 * A data disposition is the product's approval to drop a removed module's
 * tables. Without a complete one, the tables are retained.
 */
function validateDataDispositions(value: unknown): void {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Start lineage dataDispositions must map module ids to approved dispositions.');
  }
  for (const [id, disposition] of Object.entries(value)) {
    const record = objectRecord(disposition);
    if (record.disposition !== 'verified-empty' && record.disposition !== 'archived') {
      throw new Error(`Data disposition for ${id} must be verified-empty or archived.`);
    }
    if (typeof record.approvedBy !== 'string' || !record.approvedBy.trim()) {
      throw new Error(`Data disposition for ${id} must name who approved it (approvedBy).`);
    }
    if (typeof record.approvedAt !== 'string' || Number.isNaN(Date.parse(record.approvedAt))) {
      throw new Error(`Data disposition for ${id} must record when it was approved (approvedAt).`);
    }
    if (record.disposition === 'archived'
      && (typeof record.archive !== 'string' || !record.archive.trim())) {
      throw new Error(`Archived data disposition for ${id} must name the authorized archive.`);
    }
  }
}

async function projectFileDigest(
  root: string,
  relativePath: string,
  selection: ApplicationAgenticStartSelection,
  previous: ApplicationAgenticStartSelection,
): Promise<string | undefined> {
  const path = resolve(root, relativePath);
  try {
    await assertRegularProjectFile(root, path, relativePath);
  } catch (cause) {
    if (isNotFoundError(cause)) return undefined;
    throw cause;
  }
  const source = await readFile(path, 'utf8');
  return digest(
    relativePath === 'package.json'
      ? projectApplicationAgenticStartManagedPackage(source, selection, previous)
      : source,
  );
}

async function assertRegularProjectFile(
  root: string,
  path: string,
  label: string,
): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) {
    throw new Error(`Start update check refuses symbolic link ${label}.`);
  }
  if (!metadata.isFile()) {
    throw new Error(`Start update path ${label} must be a regular file.`);
  }
  const canonical = await realpath(path);
  const escaped = relative(root, canonical);
  if (escaped === '..' || escaped.startsWith(`..${sep}`) || isAbsolute(escaped)) {
    throw new Error(`Start update path ${label} escapes the project root.`);
  }
}

function validateTemplatePath(path: string): void {
  if (
    !path
    || path.includes('\\')
    || isAbsolute(path)
    || path.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Start lineage contains unsafe template path ${JSON.stringify(path)}.`);
  }
}

function isSecurityRelevantStartPath(path: string): boolean {
  return /(?:^|\/)(?:package\.json|installation\.ts|providers\.ts|modules\.ts|session-loader\.ts|__root\.tsx|vite\.config\.ts)$/u.test(path)
    || path.startsWith('kubernetes/');
}

function isCompatibilityChangingStartPath(path: string): boolean {
  return path === 'package.json'
    || path === 'src/application.ts'
    || path === 'src/database-schema.ts'
    || path === 'src/installation.ts'
    || path === 'src/providers.ts'
    || path.startsWith('kubernetes/');
}

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function isNotFoundError(cause: unknown): boolean {
  return Boolean(
    cause
      && typeof cause === 'object'
      && Reflect.get(cause, 'code') === 'ENOENT',
  );
}
