import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { applicationCallableHandleKinds } from '../../archimancy/src/application-callback-handles.js';
import { applicationScheduleHandleReach } from '../../archimancy/src/application-schedule.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { compileTypeKroComposition, discoverApplicationGraphWithExports, readLocalWorkloadDatabaseAccess } from '../src/pipeline/index.js';

// Fixed schedules whose handlers reach handles declared before them: a workflow, a view, a feed's provider. The
// generated schedule-control worker must reach each through an injected runtime binding, never by replaying the
// handle's declaration into the worker.
const header = `
import { app, Database, defineApplicationProvider, EventLog, schedule, Scheduler, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('schedule-workflow', {
  namespace: 'schedule-workflow',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
});
// A provider operation a schedule handler can call alongside a workflow.
const Lookup = defineApplicationProvider<{
  readonly kind: 'lookup';
  lookup(input: { readonly id: string }): Promise<{ readonly window: string }>;
}>({
  interface: 'LookupProvider',
  version: 'v1alpha1',
  runtime: {
    bind: () => ({ env: {} }),
    operations: {
      lookup: {
        // A maintained public runtime module keeps the fixture bundleable; the contract is never executed.
        module: '@archimancy/notifications/runtime',
        export: 'deliverApplicationNotification',
        access: { kind: 'provider', operations: ['connection.use', 'network.connect'] },
      },
    },
  },
  accepts: (candidate): candidate is { readonly kind: 'lookup'; lookup(input: { readonly id: string }): Promise<{ readonly window: string }> } =>
    candidate !== null && typeof candidate === 'object' && Reflect.get(candidate, 'kind') === 'lookup',
}).named('primary');
// Outside Local the installation selects the workflow engine; the profile aliases it and selects the gateway.
const DurableWorkflows = WorkflowEngine.named('durable');
const hatchet = () => WorkflowEngine.hatchet({
  namespace: 'schedule-workflow',
  tokenKey: 'token',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'schedule-workflow-token', namespace: 'schedule-workflow' },
});
application.profile(application.installation.spec, 'profile')
  .provide(DurableWorkflows)
  .starter(hatchet)
  .dedicated(hatchet)
  .exhaustive();
application.provide(WorkflowEngine, application.inject(DurableWorkflows));
const lookupImplementation = () => ({ kind: 'lookup' as const, async lookup({ id }: { readonly id: string }) { return { window: id }; } });
application.profile(application.installation.spec, 'profile')
  .provide(Lookup)
  .starter(lookupImplementation)
  .dedicated(lookupImplementation)
  .exhaustive();
application.profile('starter', (profile) => {
  const workflows = hatchet();
  profile.provide(DurableWorkflows, workflows);
  profile.provide(WorkflowEngine, workflows);
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
  // Durable workflows admit dynamic starts, so the Scheduler is the workflow engine's own.
  profile.provide(Scheduler, Scheduler.hatchet({ workflowEngine: workflows }));
  // Model commands publish their committed events.
  profile.provide(EventLog, EventLog.jetStream({
    name: 'schedule-workflow-events',
    namespace: 'schedule-workflow',
    provision: false,
    servers: ['nats://events.schedule-workflow.svc:4222'],
  }));
  // Schedule occurrence state lives in the application's database.
  profile.provide(TransactionalDatabase, Database.postgres({
    name: 'schedule-workflow',
    clusterName: 'schedule-workflow-db',
    namespace: 'schedule-workflow',
    database: 'schedule_workflow',
  }));
});

export const Summarize = application.workflow(
  'neutral.summarize.v1',
  { input: type({ window: 'string' }), output: type({ summarized: 'number' }) },
  {},
  async () => ({ summarized: 1 }),
);
`;

const direct = `
export const Hourly = schedule({ id: 'neutral.summarize-hourly.v1', every: '1h', overlap: 'skip' }, async (context) =>
  Summarize.run({ window: context.scheduledAt }, { idempotencyKey: 'summarize:' + context.scheduledAt }));
`;

// The handler starts the run and awaits its result through the same bound handle.
const started = `
export const Started = schedule({ id: 'neutral.summarize-started.v1', every: '1h', overlap: 'skip' }, async (context) => {
  const run = await Summarize.start({ window: context.scheduledAt }, { idempotencyKey: 'started:' + context.scheduledAt });
  return run.result();
});
`;

// The handler also calls a provider operation: provider and workflow bindings are injected together.
const withProvider = `

const lookup = application.inject(Lookup).lookup;

export const Looked = schedule({ id: 'neutral.summarize-looked-up.v1', every: '1h', overlap: 'skip' }, async (context) => {
  const { window } = await lookup({ id: context.scheduledAt });
  return Summarize.run({ window }, { idempotencyKey: 'looked-up:' + window });
});
`;

// The handler reads a view and runs the workflow only when the view says it is due.
const viewed = `
import { pgTable, text } from 'drizzle-orm/pg-core';

const entries = pgTable('neutral_entries', { id: text('id').primaryKey() });
const entriesDatabase = application.database.postgres('entries', { schema: { entries }, migrations: { path: './migrations' } });
const Entry = application.model(entries, { name: 'Entry', database: entriesDatabase });

const DueSummaries = Entry.view({
  input: type({ '+': 'reject' }),
  output: type({ due: 'boolean' }),
  database: entriesDatabase,
  authorize: ({ principal }) => principal?.kind === 'service',
  budgets: { timeoutMs: 1000, maxRows: 1, maxResultBytes: 1024 },
}, async function dueSummaries() {
  return { due: true };
});

export const WhenDue = schedule({ id: 'neutral.summarize-when-due.v1', every: '1m', overlap: 'skip' }, async (context) => {
  const { value } = await DueSummaries({}).snapshot();
  if (value.due) await Summarize.run({ window: context.scheduledAt }, { idempotencyKey: 'due:' + context.scheduledAt });
});
`;

// The handler runs another schedule now: a kind a schedule handler does not bind.
const callsSchedule = `
export const Other = schedule({ id: 'neutral.other.v1', every: '1h', overlap: 'skip' }, async () => ({ ran: true }));

export const Calling = schedule({ id: 'neutral.calling.v1', every: '1h', overlap: 'skip' }, async () => {
  await Other();
});
`;

const footer = `
export const scheduleWorkflowApplication = application.composition;
`;

async function compile(source: string) {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-schedule-workflow-binding-'));
  await writeFile(join(directory, 'application.ts'), source);
  await mkdir(join(directory, 'migrations'));
  await writeFile(join(directory, 'migrations', '0000_entries.sql'), 'create table neutral_entries (id text primary key);\n');
  const result = await compileTypeKroComposition({
    entrypoint: join(directory, 'application.ts'),
    compositionName: 'scheduleWorkflowApplication',
    profile: 'starter',
    outDir: join(directory, 'dist'),
    runtimeVersionRange: '^0.1.0',
    handlerAbiVersion: 'archimancy.handler/v1alpha1',
    adapter: 'wasmComponent',
    portability: {
      deterministicBuild: true,
      allowEnvironmentAccess: false,
      allowFilesystemAccess: false,
      allowNetworkAccess: true,
      allowedHostImports: [],
      sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
    },
  });
  return { directory, result };
}

describe('schedule handler running a workflow declared before it', () => {
  it.each([
    ['runs the workflow directly', direct, 'neutral.summarize-hourly.v1'],
    ['also calls a provider operation', withProvider, 'neutral.summarize-looked-up.v1'],
    ['starts the workflow and awaits its result', started, 'neutral.summarize-started.v1'],
  ] as const)('binds the workflow handle when the handler %s', async (_, schedules, scheduleId) => {
    const { directory, result } = await compile(`${header}${schedules}${footer}`);
    try {
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const control = result.value.artifacts.reactiveArtifacts.find((artifact) => artifact.kind === 'scheduleControlWorker');
      if (!control) throw new Error('No schedule-control worker was generated.');
      // typecast: the emitted application graph JSON is read for its schedule nodes' bindings only.
      const graph = JSON.parse(await readFile(result.value.artifacts.applicationGraphJsonPath ?? '', 'utf8')) as {
        readonly nodes: readonly { readonly id: string; readonly workflowBindings?: readonly unknown[] }[];
      };
      expect(graph.nodes.find((node) => node.id === `schedule.${scheduleId}`)?.workflowBindings).toEqual([
        expect.objectContaining({ identifier: 'Summarize', kind: 'workflow', target: { nodeId: 'workflow.neutral.summarize.v1' } }),
      ]);
      // The workflow gateway admits the schedule-control worker for the workflow's contract.
      const workflow = result.value.artifacts.workflowArtifacts.find((artifact) => artifact.resources.some((resource) =>
        resource.kind === 'NetworkPolicy' && JSON.stringify(resource).includes('schedule-workflow-schedule-control')));
      expect(workflow).toBeDefined();
      const directoryOfControl = dirname(control.sourcePath);
      const callbacks = await Promise.all((await readdir(directoryOfControl))
        .filter((file) => file.startsWith('schedule-') && file.endsWith('.generated.ts'))
        .map((file) => readFile(join(directoryOfControl, file), 'utf8')));
      const reaching = callbacks.filter((source) => source.includes('Summarize'));
      expect(reaching).toHaveLength(1);
      for (const source of reaching) {
        expect(source).toContain('__archimancyBindings["Summarize"]');
        expect(source).not.toMatch(/\.workflow\(/u);
      }
      const gateway = await readFile(join(directoryOfControl, 'gateway.generated.ts'), 'utf8');
      expect(gateway).toContain('scheduledWorkflowHandle("workflow", "neutral.summarize.v1"');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
});

describe('schedule handler running a workflow in the generated Local schedule-control worker', () => {
  it('starts exactly one gateway run per occurrence, keyed by the handler\'s idempotency key', async () => {
    const entrypoint = new URL('./fixtures/schedule-handle-bindings/local.ts', import.meta.url).pathname;
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const { graph } = discovered.value;
    const root = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-schedule-workflow-local-'));
    // A workflow gateway stand-in: it admits each start once per idempotency key, as the gateway does, and reports
    // every run as succeeded.
    const starts: { readonly key: string; readonly metadataKey: unknown; readonly admission: unknown; readonly authorization: string | undefined }[] = [];
    const runs = new Map<string, string>();
    const gateway = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += String(chunk); });
      request.on('end', () => {
        response.setHeader('content-type', 'application/json');
        if (request.method === 'POST' && request.url === '/v1/workflows/neutral.local-summarize.v1/runs') {
          const key = String(request.headers['idempotency-key']);
          // typecast: the stand-in reads only the start request's metadata key and admission envelope.
          const parsed = JSON.parse(body) as { readonly metadata?: { readonly idempotencyKey?: unknown }; readonly admission?: unknown };
          starts.push({ key, metadataKey: parsed.metadata?.idempotencyKey, admission: parsed.admission, authorization: request.headers.authorization });
          const id = runs.get(key) ?? `run-${runs.size + 1}`;
          runs.set(key, id);
          response.end(JSON.stringify({ id, admittedAt: new Date().toISOString() }));
          return;
        }
        if (request.method === 'GET' && request.url?.startsWith('/v1/workflows/neutral.local-summarize.v1/runs/')) {
          response.end(JSON.stringify({ phase: 'Succeeded', result: { summarized: 1 }, admittedAt: new Date().toISOString() }));
          return;
        }
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'not-found' }));
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    // typecast: a TCP server listening on a loopback port reports an AddressInfo.
    const gatewayPort = (gateway.address() as AddressInfo).port;
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'out'), executionTarget: 'local' });
      const control = artifacts.find((artifact) => artifact.kind === 'scheduleControlWorker');
      if (!control) throw new Error('No schedule-control worker was generated.');
      const generated = await readFile(join(dirname(control.sourcePath), 'gateway.generated.ts'), 'utf8');
      const endpoint = /scheduledWorkflowHandle\("workflow", "neutral\.local-summarize\.v1", "v1", .*, "([^"]+)"\)/u.exec(generated)?.[1];
      if (!endpoint) throw new Error('The control worker does not bind the workflow through the gateway.');
      const listener = createServer();
      await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
      // typecast: a TCP server listening on a loopback port reports an AddressInfo.
      const port = (listener.address() as AddressInfo).port;
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      const inert = Object.fromEntries((control.requiredNativeEnvironment?.environmentNames ?? []).map((name) =>
        [name, /URL$/u.test(name) ? 'postgres://inert:inert@127.0.0.1:1/inert' : 'k'.repeat(43)]));
      const child = spawn(process.execPath, [control.sourcePath], {
        cwd: root,
        env: {
          PATH: process.env.PATH ?? '', ...inert,
          ARCHIMANCY_HTTP_PORT: String(port), ARCHIMANCY_APPLICATION_NAME: graph.metadata.name, ARCHIMANCY_NAMESPACE: 'default',
          ARCHIMANCY_ENVIRONMENT_ID: 'default', ARCHIMANCY_DEPLOYMENT_TARGET: 'local', ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'k'.repeat(43),
          ARCHIMANCY_SCHEDULE_STATE_PATH: join(root, 'schedules.json'),
          ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS: JSON.stringify({ [endpoint]: `http://127.0.0.1:${gatewayPort}/` }),
          ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN: 'caller-token',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let logs = '';
      child.stdout.on('data', (chunk) => { logs += String(chunk); });
      child.stderr.on('data', (chunk) => { logs += String(chunk); });
      const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
      try {
        for (let attempt = 0; attempt < 600 && starts.length < 2 && child.exitCode === null; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(starts.length, logs.slice(-3000)).toBeGreaterThanOrEqual(2);
      } finally {
        child.kill('SIGTERM');
        await exited;
      }
      // Each occurrence starts one run, keyed by the handler's own idempotency key, under the worker's caller token
      // and a signed occurrence admission.
      const keys = starts.map((start) => start.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const start of starts) {
        expect(start.key).toMatch(/^summarize:\d{4}-\d{2}-\d{2}T/u);
        expect(start.metadataKey).toBe(start.key);
        expect(start.authorization).toBe('Bearer caller-token');
        expect(typeof start.admission).toBe('string');
      }
      expect(logs).not.toContain('already has an application handler');
    } finally {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});

describe('schedule handler reading a view declared before it', () => {
  it('binds the view handle and runs it in the schedule-control worker', async () => {
    const { directory, result } = await compile(`${header}${viewed}${footer}`);
    try {
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const control = result.value.artifacts.reactiveArtifacts.find((artifact) => artifact.kind === 'scheduleControlWorker');
      if (!control) throw new Error('No schedule-control worker was generated.');
      // typecast: the emitted application graph JSON is read for its schedule nodes' bindings only.
      const graph = JSON.parse(await readFile(result.value.artifacts.applicationGraphJsonPath ?? '', 'utf8')) as {
        readonly nodes: readonly { readonly id: string; readonly queryBindings?: readonly { readonly identifier: string; readonly query: { readonly nodeId: string } }[]; readonly workflowBindings?: readonly unknown[] }[];
      };
      const node = graph.nodes.find((candidate) => candidate.id === 'schedule.neutral.summarize-when-due.v1');
      expect(node?.queryBindings).toEqual([{ identifier: 'DueSummaries', query: { nodeId: expect.stringMatching(/^query\./u) } }]);
      expect(node?.workflowBindings).toEqual([expect.objectContaining({ identifier: 'Summarize' })]);
      const queryNodeId = node?.queryBindings?.[0]?.query.nodeId ?? '';
      const directoryOfControl = dirname(control.sourcePath);
      const files = await readdir(directoryOfControl);
      const callbacks = await Promise.all(files
        .filter((file) => file.startsWith('schedule-') && file.endsWith('.generated.ts') && file !== 'schedule-views.generated.ts')
        .map((file) => readFile(join(directoryOfControl, file), 'utf8')));
      const reaching = callbacks.filter((source) => source.includes('DueSummaries'));
      expect(reaching).toHaveLength(1);
      for (const source of reaching) {
        expect(source).toContain('__archimancyBindings["DueSummaries"]');
        expect(source).not.toMatch(/\.view\(/u);
      }
      // The worker runs the view itself, through the query gateway runtime, under the occurrence's admission.
      const views = await readFile(join(directoryOfControl, 'schedule-views.generated.ts'), 'utf8');
      expect(views).toContain('createApplicationQueryGateway(');
      expect(views).toContain(`[${JSON.stringify(queryNodeId)}, Object.freeze(`);
      const gateway = await readFile(join(directoryOfControl, 'gateway.generated.ts'), 'utf8');
      expect(gateway).toContain(`scheduledViewHandle(${JSON.stringify(queryNodeId)}, () => scheduledHandleOccurrence(`);
      const deployment = JSON.stringify(control.resources);
      expect(deployment).toContain('ARCHIMANCY_CONTEXT_SECRET');
      // The worker's own login role reads the view's declared model and is granted nothing on it beyond that.
      const access = await readLocalWorkloadDatabaseAccess(result.value.artifacts.manifestJsonPath, join(directory, 'dist'), 'kubernetes');
      const controlAccess = access.filter((connection) => connection.workloadName === control.name);
      const entryGrants = controlAccess.flatMap((connection) => connection.tables).filter((table) => table.table === 'neutral_entries');
      expect(entryGrants.length).toBeGreaterThan(0);
      for (const grant of entryGrants) expect(grant.access).toBe('read');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
});

describe('schedule handler reach', () => {
  it('binds or refuses, with a named reason, every callable handle kind', () => {
    expect(applicationCallableHandleKinds.length).toBeGreaterThan(0);
    for (const kind of applicationCallableHandleKinds) {
      const reach = applicationScheduleHandleReach[kind];
      expect(reach, kind).toBeDefined();
      if (reach.reach === 'refused') expect(reach.reason.trim().length, kind).toBeGreaterThan(0);
      else expect(reach.reach, kind).toBe('bound');
    }
    expect(Object.keys(applicationScheduleHandleReach).sort()).toEqual([...applicationCallableHandleKinds].sort());
  });

  it('refuses a refused kind by name instead of replaying its registration', async () => {
    const { directory, result } = await compile(`${header}${callsSchedule}${footer}`);
    try {
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('Schedule neutral.calling.v1 reaches applicationSchedule neutral.other.v1, which a schedule handler does not bind');
      expect(result.error.message).not.toContain('would replay');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
});
