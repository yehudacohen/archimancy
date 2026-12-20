// typecast-file-boundary: Neutral graph contracts and a prototype-only SDK client execute only the real generated declaration fragment. Telemetry holds callbacks before admissions/effects; no worker/client initialization, credential, network, filesystem emit or process lifecycle.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import type { TaskWorkflowDeclaration } from '@hatchet-dev/typescript-sdk/v1/declaration.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { inspectLocalDevHatchetCallbackDeclarations, prepareLocalDevHatchetCallbackDeclarations } from '../../runtime-hatchet/src/local-dev-worker-declarations.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { localDevWorkflowContract as fixture } from './fixtures/local-dev-workflow-contract.js';
import { workflowWorkerExecutionUnit } from '../src/application-workflows/execution-unit.js';
import { emitWorkflowWorker } from '../src/application-workflows/emitter.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { withLocalQueryMemberEmission } from '../src/application-reactive/local-query-members.js';


function fragment(source: string) {
  const module = ts.createSourceFile('neutral-generated.ts', source, ts.ScriptTarget.Latest, true);
  const declarations: string[] = [], statements: string[] = [];
  for (const statement of module.statements) {
    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) continue;
    const declaration = statement.declarationList.declarations[0], call = declaration?.initializer;
    if (!declaration || !ts.isIdentifier(declaration.name) || !call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)
      || !ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== 'hatchet' || !['task', 'durableTask'].includes(call.expression.name.text)) continue;
    declarations.push(declaration.name.text); statements.push(statement.getText(module));
  }
  return { count: declarations.length, source: `${statements.join('\n')}\nreturn [${declarations.join(',')}];` };
}

it('publishes the ordinary Local task member from its verified executable', async () => {
  const out = await mkdtemp(join(tmpdir(), 'neutral-workflow-member-'));
  try {
    const worker = await withLocalQueryMemberEmission(() => emitWorkflowWorker(fixture(1, false), out, true, import.meta.filename, 'local'));
    const generated = await readFile(join(dirname(worker.sourcePath), 'workflow-worker.generated.ts'), 'utf8');
    expect(generated).toContain('return invokeApplicationMember(');
    expect(worker.container.executionFiles?.files.find(file => file.kind === 'entrypoint'))
      .toMatchObject({ path: relative(worker.container.contextPath, worker.sourcePath), digest: worker.digest });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 60_000);

it.each(Array.from({ length: 15 }, (_, index) => index + 1).flatMap(mask => [false, true].map(callers => ({ mask, callers }))))(
  'binds all real generated callbacks before SDK registration mask=$mask callers=$callers', async ({ mask, callers }) => {
    const contract = fixture(mask, callers), unit = workflowWorkerExecutionUnit(contract);
    const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
    const generated = fragment(source); expect(generated.count).toBe(unit.declarations.length);
    const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {} }) as HatchetClient;
    const builder = prepareLocalDevHatchetCallbackDeclarations(client, unit.registration);
    let resolve!: (value: object) => void;
    const held = new Promise<object>(yes => { resolve = yes; });
    // Execute exact generated callback declarations. Holding the real telemetry
    // runner boundary keeps their inner admission/effect bodies inert.
    const declarations = new Function('hatchet', 'workflowDelivery', 'workflowTelemetryBoundary', 'runApplicationTelemetryBoundary', generated.source)(
      builder, () => ({ input: {}, metadata: {} }), () => ({}), () => held,
    ) as TaskWorkflowDeclaration[];
    const candidate = builder.complete();
    expect(candidate.declarations).toEqual(declarations);
    expect(inspectLocalDevHatchetCallbackDeclarations(candidate)).toBe(candidate.declarations);
    const bodies = declarations.map(declaration => {
      const entries = [...declaration.definition._tasks, ...declaration.definition._durableTasks];
      expect(entries).toHaveLength(1); const task = entries[0]; if (!task?.fn) throw new Error('NEUTRAL_CALLBACK');
      expect(declaration.client).toBe(client); return task.fn({}, undefined as never);
    });
    let joined = false; const join = candidate.join().then(value => { joined = true; return value; });
    try {
      await Promise.resolve(); expect(joined).toBe(false);
      expect(candidate.observation()).toMatchObject({ started: generated.count, active: generated.count, settled: 0, unobserved: 0 });
    } finally { resolve({ ok: true }); await Promise.all(bodies); await join; }
    expect(await join).toMatchObject({ parents: { started: generated.count, active: 0, settled: generated.count, unobserved: 0 } });
    expect(source).not.toContain('prepareLocalDevHatchetCallbackDeclarations');
    expect(candidate).not.toHaveProperty('idle'); expect(candidate).not.toHaveProperty('authority');
  },
);
