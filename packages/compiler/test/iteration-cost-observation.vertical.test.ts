import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { createCompilationObservation, observeCompilationPhase, recordCompilerProcessObservation } from '../src/pipeline/compilation-observation.js';
import { LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, type LocalRuntimeCompilerProcessRequest, localRuntimeCompilerBinding, readLocalRuntimeCompilerProcessReply } from '../src/pipeline/local-runtime-compiler-process.js';

const emitters = new Map([
  ['emitTypeKroCompositionArtifacts', 'artifact-emission'], ['emitGeneratedApplicationAgents', 'emit-agents'],
  ['emitGeneratedApplicationHttpServers', 'emit-http'], ['emitGeneratedApplicationMigrations', 'emit-migrations'],
  ['emitGeneratedApplicationMcpServers', 'emit-mcp'], ['emitGeneratedApplicationProcessors', 'emit-processors'],
  ['emitGeneratedApplicationJobs', 'emit-jobs'], ['emitGeneratedApplicationManagedModels', 'emit-managed-models'],
  ['emitGeneratedApplicationLakehousePublishers', 'emit-lakehouse'], ['emitGeneratedApplicationWorkflows', 'emit-workflows'],
  ['emitGeneratedApplicationReactive', 'emit-reactive'], ['generatedApplicationHostResources', 'emit-host'],
  ['emitGeneratedLocalApplicationHost', 'emit-host'], ['packRetainedDebugCapsule', 'retained-packing'], ['writeArtifactInventory', 'artifact-storage'],
]);

// This is a source-wiring gate, not execution of an emitter or its esbuild children.
function wiredPhases(text: string): string[] {
  const source = ts.createSourceFile('pipeline.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [], seen = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && emitters.has(node.expression.text)) {
      const callback = node.parent;
      expect(ts.isArrowFunction(callback)).toBe(true);
      if (!ts.isArrowFunction(callback) || !ts.isCallExpression(callback.parent)) throw new Error('MISSING_EMITTER_OBSERVATION');
      let wrapper: ts.CallExpression = callback.parent;
      expect(callback.body).toBe(node);
      // Both maintained policy wrappers leave the actual emitter callback
      // intact. Walk only those exact wrappers before requiring the observation.
      let selectedCallback: ts.ArrowFunction = callback;
      while (wrapper.expression.getText(source) === 'withGeneratedExecutionFileFinalization'
        || wrapper.expression.getText(source) === 'emitGeneratedApplicationFamilyWithSourceMapPolicy') {
        const familyPolicy = wrapper.expression.getText(source) === 'emitGeneratedApplicationFamilyWithSourceMapPolicy';
        expect(familyPolicy ? [4, 5] : [3]).toContain(wrapper.arguments.length);
        expect(wrapper.arguments[familyPolicy ? 3 : 2]).toBe(selectedCallback);
        const outer=wrapper.parent;
        if(!ts.isArrowFunction(outer)||outer.body!==wrapper||!ts.isCallExpression(outer.parent))throw new Error('MISSING_EMITTER_OBSERVATION');
        selectedCallback=outer;wrapper=outer.parent;
      }
      if(!ts.isCallExpression(wrapper))throw new Error('MISSING_EMITTER_OBSERVATION');
      expect(wrapper.expression.getText(source)).toBe('observeCompilationPhase');
      const label = wrapper.arguments[0];
      expect(label && ts.isStringLiteral(label) ? label.text : undefined).toBe(emitters.get(node.expression.text));
      seen.add(node.expression.text); found.push(emitters.get(node.expression.text) ?? '');
    }
    ts.forEachChild(node, visit);
  }
  visit(source); expect([...seen].sort()).toEqual([...emitters.keys()].sort()); return found;
}

it('attributes every actual family call, host path, retained packing and inventory without moving arguments', async () => {
  const text = (await Promise.all(['index', 'composition-emission'].map(name =>
    readFile(new URL(`../src/pipeline/${name}.ts`, import.meta.url), 'utf8')))).join('\n');
  const phases = wiredPhases(text);
  expect(new Set(phases).size).toBe(14);
  expect(()=>wiredPhases(text.replace("observeCompilationPhase('emit-reactive'","observeCompilationPhase('emit-http'"))).toThrow();
  expect(phases.filter(phase => phase === 'emit-host')).toHaveLength(2);
  expect(() => wiredPhases(text.replace("observeCompilationPhase('emit-workflows', () => ", ''))).toThrow();
  expect(() => wiredPhases(text.replace("observeCompilationPhase('retained-packing', () => packRetainedDebugCapsule", "observeCompilationPhase('bundling', () => packRetainedDebugCapsule"))).toThrow();
});

it('forwards all new numeric phase rows through the real child codec and parent observation without source values', async () => {
  const child = createCompilationObservation(), value = Object.freeze({ privateData: 'PRIVATE_RESULT_SENTINEL' });
  const names = ['source-web-capture', 'source-migration-inventory', 'source-web-module-analysis', 'source-web-native-imports', 'artifact-emission', 'emit-agents', 'emit-http', 'emit-migrations', 'emit-mcp', 'emit-processors', 'emit-jobs',
      'emit-managed-models', 'emit-lakehouse', 'emit-workflows', 'emit-reactive', 'emit-host', 'retained-packing', 'artifact-storage', 'discovery-evaluation', 'callback-preparation', 'callback-preparation-build', 'callback-preparation-unclosed', 'compiler-unit-proof', 'query-compiler-request', 'query-warm-exchange', 'query-byte-composition', 'query-artifact-projection', 'query-native-preparation', 'query-preparation', 'query-reproof', 'query-selection-proof', 'query-private-source-proof', 'query-runtime-source-proof', 'query-full-preflight', 'query-native-lowering'] as const; // typecast: Fixed diagnostic vocabulary, not caller-controlled labels.
  await child.run(async () => {
    for (const phase of names) {
      expect(await observeCompilationPhase(phase, async () => value)).toBe(value);
    }
  });
  expect(child.snapshot().phases.map(row => row.phase)).toEqual(names);
  const hash = 'a'.repeat(64), input = { entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
    retainedOutputBudgetBytes: 700 * 1024 * 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const request: LocalRuntimeCompilerProcessRequest = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'b'.repeat(64), binding: localRuntimeCompilerBinding(input), input,
    timeBudgetMs: 1000, maximumGroupRssBytes: 8192 * 1024 * 1024 };
  const frame = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'observation',
    observation: { kind: 'compilation', observation: child.snapshot() } };
  const decoded = readLocalRuntimeCompilerProcessReply(frame, request);
  expect(decoded?.kind).toBe('observation');
  if (decoded?.kind !== 'observation') throw new Error('MISSING_NUMERIC_OBSERVATION');
  const parent = createCompilationObservation();
  await parent.run(async () => { recordCompilerProcessObservation(decoded.observation); });
  expect(parent.snapshot().compilerProcess?.observation?.phases).toEqual(child.snapshot().phases);
  expect(JSON.stringify(parent.snapshot())).not.toContain('PRIVATE_RESULT_SENTINEL');
  const invalid = { ...frame, observation: { kind: 'compilation', observation: { ...child.snapshot(), phases: [{ ...child.snapshot().phases[0], phase: 'PRIVATE_UNTRUSTED_LABEL' }] } } };
  expect(readLocalRuntimeCompilerProcessReply(invalid, request)).toBeUndefined();
});

// This checks maintained call placement only; the codec/sink tests execute the
// observation transport. It is not a warm compiler or native run.
it('partitions native preparation and both actual warm request entry points', async () => {
  const text = await readFile(new URL('../src/pipeline/local-application-runtime.ts', import.meta.url), 'utf8');
  const expected = [
    ['query-artifact-projection', 'prepareLocalDevQueryRuntimeArtifactSet'],
    ['query-native-preparation', 'prepareLocalDevQueryNativeRuntime'],
    ['query-warm-exchange', 'owner.request'],
    ['query-warm-exchange', 'owner.requestPrepared'],
  ];
  const check = (body: string) => {
    const source = ts.createSourceFile('runtime.ts', body, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const found: string[][] = [];
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'observeCompilationPhase') {
        const [label, callback] = node.arguments;
        if (label && ts.isStringLiteral(label) && expected.some(([name]) => name === label.text)) {
          if (!callback || !ts.isArrowFunction(callback) || !ts.isCallExpression(callback.body)) throw new Error('MISSING_REQUEST_PHASE_CALL');
          found.push([label.text, callback.body.expression.getText(source)]);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(found).toEqual(expected);
  };
  check(text);
  for (const [name] of expected) {
    expect(() => check(text.replace(`observeCompilationPhase('${name}'`, "observeCompilationPhase('issuer'"))).toThrow();
  }
  expect(() => check(text.replace('() => owner.requestPrepared(prepared)', '() => owner.request(prepared)'))).toThrow();
});
