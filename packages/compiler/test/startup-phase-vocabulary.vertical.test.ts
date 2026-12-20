import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { applicationProcessDiagnosticChunk, initialApplicationProcessDiagnosticDecoderState } from '../../deployment-alchemy/src/application-process-diagnostic-decoder.js';

it('keeps every compiler phase in the preload vocabulary and parent codec, including each generated runtime family', async () => {
  const root = new URL('../../', import.meta.url).pathname;
  const monitor = ts.createSourceFile('monitor.ts', await readFile(root + 'deployment-alchemy/src/application-process-diagnostic-monitor.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const accepted = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isSwitchStatement(node) && ts.isIdentifier(node.expression) && node.expression.text === 'phase') {
      for (const clause of node.caseBlock.clauses) if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) accepted.add(clause.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(monitor); expect(accepted.size).toBe(16);
  const contract: { childPhases: string[]; publicFields: Record<string, string> } = JSON.parse(await readFile(new URL('../../../docs/application-process-startup-observations.v1.json', import.meta.url), 'utf8'));
  expect(new Set(contract.childPhases)).toEqual(accepted);
  const processSource = ts.createSourceFile('process.ts', await readFile(root + 'deployment-alchemy/src/application-process-resource.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const wait = processSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'waitForReady');
  if (!wait) throw new Error('Missing actual timeout function');
  const publicFields = new Set<string>();
  const fields = (node: ts.Node) => {
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) publicFields.add(node.name.text);
    ts.forEachChild(node, fields);
  };
  const findFailure = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'failure' && node.initializer && ts.isCallExpression(node.initializer)) {
      const metadata = node.initializer.arguments[1]; if (metadata) fields(metadata);
    }
    ts.forEachChild(node, findFailure);
  };
  findFailure(wait);
  const findStartupAdmission = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'startupAdmission') fields(node.initializer);
    ts.forEachChild(node, findStartupAdmission);
  };
  findStartupAdmission(processSource);
  const policySource = ts.createSourceFile('policy.ts', await readFile(`${root}deployment-alchemy/src/application-process-startup-policy.ts`, 'utf8'), ts.ScriptTarget.Latest, true);
  const bounds = policySource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'applicationProcessStartupBounds');
  if (!bounds) throw new Error('Missing actual startup bounds function');
  fields(bounds);
  expect(publicFields.size).toBeGreaterThan(20);
  expect(new Set(Object.keys(contract.publicFields))).toEqual(publicFields);

  const token = '0123456789abcdef0123456789abcdef';
  for (const phase of accepted) {
    const observed: string[] = [];
    const state = initialApplicationProcessDiagnosticDecoderState(token, text => text, undefined, value => observed.push(value));
    const packet = 'ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:' + token + ':' + Buffer.from(JSON.stringify({ kind: 'StartupPhase', phase })).toString('base64') + '\n';
    const result = applicationProcessDiagnosticChunk(state, packet);
    expect(observed).toEqual([phase]); expect(result.messages).toEqual([]);
  }
  const preludeSource = await readFile(root + 'compiler/src/generated-worker-prelude.ts', 'utf8');
  expect(preludeSource).toContain("generatedStartupPhaseSource('main-module-entered')");
  expect(preludeSource).toContain("generatedStartupPhaseSource('listener-bound')");
  for (const match of preludeSource.matchAll(/generatedStartupPhaseSource\('([^']+)'\)/g)) {
    expect(accepted.has(match[1] ?? ''), `generated-worker-prelude.ts: ${match[1]}`).toBe(true);
  }
  const families = ['application-http/index.ts', 'application-agents/index.ts', 'application-reactive/index.ts',
    'application-workflows/source.ts', 'application-mcp/emitter.ts', 'application-jobs/index.ts', 'application-managed-models/index.ts',
    'application-processors/index.ts', 'application-lakehouse-publishers/index.ts', 'application-host/local.ts', 'application-fetch-gateway/index.ts'];
  for (const family of families) {
    const source = await readFile(root + 'compiler/src/' + family, 'utf8');
    const calls = [...source.matchAll(/Symbol\.for\('archimancy\.internal\.startup-phase\/v1'\)\]\?\.\('([^']+)'\)/g)].map(match => match[1]);
    if (source.includes('generatedMainModuleEnteredSource')) calls.push('main-module-entered');
    if (/\b(?:generatedListenHttpServerSource|generatedAwaitHttpServerListenSource|generatedListenerBoundSource)\b/u.test(source)) {
      calls.push('listener-bound');
    }
    expect(calls, family).toContain('main-module-entered');
    if (family !== 'application-fetch-gateway/index.ts') expect(calls, family).toContain('listener-bound');
    for (const phase of calls) { if (!phase) throw new Error('Missing literal phase'); expect(accepted.has(phase), family + ': ' + phase).toBe(true); }
    for (const match of source.matchAll(/observePrivateProviderStartup\('([^']+)'/g)) {
      expect(accepted.has(match[1] + '-pending')).toBe(true); expect(accepted.has(match[1] + '-completed')).toBe(true);
    }
  }
});
