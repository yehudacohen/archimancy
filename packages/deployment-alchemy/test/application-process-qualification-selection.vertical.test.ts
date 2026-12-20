// typecast-file-boundary: Source selection and AST-only maintained integration
// checks. No filesystem artifact read, Effect start, child, signal or real pipe.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ApplicationProcessProps } from '../src/application-process-resource.js';
import { prepareApplicationProcessQualificationSelection as prepare, inspectApplicationProcessQualificationSelection as inspect } from '../src/application-process-qualification-selection.js';
const path = '/private/tmp/neutral-qualification/runtime.mjs', digest = `sha256:${'a'.repeat(64)}`;
const props = (): ApplicationProcessProps => ({ executable:process.execPath,args:[path],cwd:'/private/tmp/neutral-qualification',configurationDigest:digest,
  environmentNames:[],sensitiveEnvironmentNames:[],healthUrl:'http://127.0.0.1:12345/readyz',startupTimeoutMs:1000,sourceArtifact:{ path,digest } });
it('captures the private exact source identity and callback without reading files or spawning', () => {
  const bind = vi.fn(), input = { path,digest,bind }, selection = prepare(input); input.path = '/private/tmp/other.mjs'; input.digest = `sha256:${'b'.repeat(64)}`; input.bind = vi.fn();
  expect(inspect(selection,props())).toEqual({ path,digest,bind }); expect(bind).not.toHaveBeenCalled(); expect(Object.isFrozen(selection)).toBe(true);
  expect(Object.keys(selection)).toEqual(['kind']); expect(Object.isFrozen(inspect(selection))).toBe(true);
});
it('rejects copied/JSON/proxy/lookalike selections before reading their properties', () => {
  const selection = prepare({ path,digest,bind:vi.fn() }); let gets = 0;
  const proxy = new Proxy(selection,{ get() { gets++; throw new Error('private'); } });
  for (const value of [{ ...selection },JSON.parse(JSON.stringify(selection)),proxy]) expect(() => inspect(value,props())).toThrow('UNREGISTERED');
  expect(gets).toBe(0);
});
it.each(['artifact-path','artifact-digest','missing-artifact','entry-argument','extra-argument','foreign-executable'] as const)('refuses a mismatched %s before binding', shape => {
  const bind = vi.fn(), selection = prepare({ path,digest,bind }), current = props();
  const { sourceArtifact, ...withoutArtifact } = current; expect(sourceArtifact).toBeDefined();
  const candidate = shape === 'artifact-path' ? { ...current,sourceArtifact:{ path:'/private/tmp/other.mjs',digest } }
    : shape === 'artifact-digest' ? { ...current,sourceArtifact:{ path,digest:`sha256:${'b'.repeat(64)}` } }
    : shape === 'missing-artifact' ? withoutArtifact
    : shape === 'entry-argument' ? { ...current,args:['/private/tmp/other.mjs'] }
    : shape === 'extra-argument' ? { ...current,args:[path,'--inspect'] }
    : { ...current,executable:'/usr/bin/foreign-node' };
  expect(() => inspect(selection,candidate)).toThrow('SOURCE_MISMATCH'); expect(bind).not.toHaveBeenCalled();
});
it.each(['relative','noncanonical','not-module','newline','bad-digest'] as const)('refuses invalid selection %s', shape => {
  const candidate = { path:shape === 'relative' ? 'runtime.mjs' : shape === 'noncanonical' ? '/private/tmp/../tmp/runtime.mjs'
    : shape === 'not-module' ? '/private/tmp/runtime.ts' : shape === 'newline' ? '/private/tmp/runtime\n.mjs' : path,
    digest:shape === 'bad-digest' ? 'invalid' : digest,bind:vi.fn() };
  expect(() => prepare(candidate)).toThrow('SELECTION_INVALID');
});
it('keeps extra stdio conditional at the single maintained spawn site', () => {
  const text = readFileSync(new URL('../src/application-process-resource.ts',import.meta.url),'utf8');
  const module = ts.createSourceFile('application-process-resource.ts',text,ts.ScriptTarget.Latest,true), spawns: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => { if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'spawn') spawns.push(node); ts.forEachChild(node,visit); }; visit(module);
  expect(spawns).toHaveLength(1); const options = spawns[0]?.arguments[2]; expect(options && ts.isObjectLiteralExpression(options)).toBe(true);
  if (!options || !ts.isObjectLiteralExpression(options)) throw new Error('NEUTRAL_SPAWN_OPTIONS');
  const stdio = options.properties.find(value => ts.isPropertyAssignment(value) && value.name.getText(module) === 'stdio');
  expect(stdio && ts.isPropertyAssignment(stdio) && ts.isConditionalExpression(stdio.initializer)).toBe(true);
  if (!stdio || !ts.isPropertyAssignment(stdio) || !ts.isConditionalExpression(stdio.initializer)) throw new Error('NEUTRAL_STDIO_CONDITIONAL');
  expect(stdio.initializer.condition.getText(module)).toBe('qualificationData || localMemberUpdate');
  expect(stdio.initializer.whenFalse.getText(module)).toBe("['ignore', 'pipe', 'pipe']");
  expect(stdio.initializer.whenTrue.getText(module)).toBe("['ignore', 'pipe', 'pipe', 'pipe']");
});
it('retains setup after acquireRelease/custody and joins channel/setup alongside existing process stop', () => {
  const text = readFileSync(new URL('../src/application-process-resource.ts',import.meta.url),'utf8');
  expect(text.indexOf('const owned = yield* Effect.acquireRelease(')).toBeLessThan(text.indexOf('owned.installQualification()'));
  expect(text.indexOf('await startCustody?.spawned(owned.pid, retireOwned)')).toBeLessThan(text.indexOf('owned.installQualification()'));
  expect(text).toContain('const channelClose = channel?.close() ?? Promise.resolve();');
  expect(text).toContain('Promise.allSettled([channelClose,continuationClose,qualificationSetup])');
  expect(text).toContain('setupOwner?.close() ?? Promise.resolve()');
  expect(text).toContain('ownApplicationProcessQualificationSetup(attached.port,qualificationData.bind,attached.refuse)');
  expect(text).toContain('await acceptedSetup.start()');
  expect(text).toContain("if (continuationFailure?.status === 'rejected') throw continuationFailure.reason;");
  expect(text).toContain('joinRetirement(stopProcess(identity, retirementCurrent, props.shutdownTimeoutMs ?? 5_000),joinedChannel)');
  expect(text).toContain('qualificationChannels.has(id) ? async () => { await assertCurrent(); owned.assertQualification(); } : assertCurrent');
  expect(text).toContain('Promise.race([owned.terminated, owned.qualificationFailure])');
  expect(text).not.toContain("stdio: ['ignore', 'pipe', 'pipe', 'ipc']");
});
