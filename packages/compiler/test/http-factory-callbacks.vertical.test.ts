import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { serializeApplicationCallback } from '../../archimancy/src/application-callback.js';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';

test('HTTP factory callbacks retain per-route action parameters and private authorization helpers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-factory-'));
  try {
    const filename = join(directory, 'application.ts');
    const source = `
const api = application.http('operator');
const Transition = application.workflow('transition', {}, async input => input);
const action = 'module-authority';
function operator(context) { return context.principal.roles.includes('operator') && action === 'module-authority'; }
function lifecycle(action, unused) {
  return api.post(action, '/' + action, {
    input: {}, output: {},
    authorize: (request, context) => operator(context) && request.input.action === action,
  }, async function transition(request) {
    if (request.input.action !== action) throw new Error(\`Only \${action} is accepted.\`);
    const receipt = await Transition.run(request.input, { idempotencyKey: \`transition-\${action}\` });
    if (action === 'start') { await Transition.run(receipt); }
    return receipt;
  });
}
lifecycle('start', () => { throw new Error('Unused callback must not be serialized'); });
lifecycle('pause', () => { throw new Error('Unused callback must not be serialized'); });
`;
    await writeFile(filename, source);
    const instrumented = instrumentApplicationCallbackRegistrations(source, filename);
    const executable = ts.transpileModule(instrumented, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    const callbacks: { name: string; property: string; serialized: ReturnType<typeof serializeApplicationCallback> }[] = [];
    const api = { post(name: string, _path: string, contract: { authorize: (...args: never[]) => unknown }, handler: (...args: never[]) => unknown) {
      // typecast: Preserve the registrar property/callback pairing for serialized callback discovery.
      for (const [property, callback] of [['authorize', contract.authorize], ['handler', handler]] as const) {
        callbacks.push({ name, property, serialized: serializeApplicationCallback({
          registrar: 'app.http', argumentIndex: property === 'authorize' ? 2 : 3,
          property, label: `${name}.${property}`, callback, allowDeferredResolution: true,
          injectedIdentifiers: ['Transition'],
        }) });
      }
    } };
    runInNewContext(executable, { application: { http: () => api, workflow: () => ({ run: async () => ({}) }) } });
    expect(callbacks).toHaveLength(4);
    for (const { name, property, serialized } of callbacks) {
      const callback = runInNewContext(`${serialized.dependencies?.source ?? ''}\n(${serialized.source})`, {
        Transition: { run: async () => ({}) },
      });
      if (property === 'authorize') {
        expect(callback({ input: { action: name } }, { principal: { roles: ['operator'] } })).toBe(true);
        expect(callback({ input: { action: 'other' } }, { principal: { roles: ['operator'] } })).toBe(false);
        expect(callback({ input: { action: name } }, { principal: { roles: [] } })).toBe(false);
      } else {
        expect(await callback({ input: { action: name } })).toEqual({});
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('a locally declared HTTP registrar preserves strict authorization provenance', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'neutral-http-local-registrar-'));
  try {
    const filename = join(directory, 'installer.ts');
    const source = `
function canRead(context) { return context.principal.roles.includes('reader'); }
function install() {
  const api = application.http('neutral-api');
  return api.post('read', '/read', { input: {}, output: {},
    authorize: (_request, context) => canRead(context),
  }, async () => ({ ok: true }));
}
install();
`;
    await writeFile(filename, source);
    const instrumented = instrumentApplicationCallbackRegistrations(source, filename);
    const executable = ts.transpileModule(instrumented, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    let captured: ReturnType<typeof serializeApplicationCallback> | undefined;
    const api = { post(_name: string, _path: string, contract: { authorize: (...args: never[]) => unknown }) {
      captured = serializeApplicationCallback({ registrar: 'app.http', argumentIndex: 2,
        property: 'authorize', label: 'neutral authorization', callback: contract.authorize,
        allowDeferredResolution: false, extractCallsite: false });
    } };
    runInNewContext(executable, { application: { http: () => api } });
    expect(captured?.location?.file).toBe(filename);
    expect(captured?.unresolved).toBeUndefined();
    expect(captured?.dependencies?.source).toContain('canRead');
    const authorize = runInNewContext(`${captured?.dependencies?.source ?? ''}\n(${captured?.source})`);
    expect(authorize({}, { principal: { roles: ['reader'] } })).toBe(true);
    expect(authorize({}, { principal: { roles: [] } })).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test.each([
  { label: 'parameter', body: `function install(api) { return api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'destructured parameter', body: `function install({ api }) { return api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'local object', body: `function install() { const api = plain; return api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'function-hoisted var', body: `function install() { if (flag) { var api = plain; } return api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'catch binding', body: `try {} catch (api) { api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'loop binding', body: `for (const api of values) { api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
  { label: 'switch binding', body: `switch (key) { case 1: const api = plain; api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1); }` },
])('does not borrow a shadowed module HTTP registrar ($label)', ({ body }) => {
  const instrumented = instrumentApplicationCallbackRegistrations(
    `const api = application.http('outer');\n${body}`, '/workspace/neutral-shadow.ts');
  expect(instrumented).not.toContain('registrar: "app.http.post"');
});

test.each(['post', 'webhook'])('instruments nested-block local %s registrars', method => {
  const contract = method === 'webhook' ? 'authenticate' : 'authorize';
  const source = `function install() { { const api = application.http('inner'); api.${method}('x', '/x', { input: {}, output: {}, ${contract}: () => true }, async () => 1); } }`;
  const instrumented = instrumentApplicationCallbackRegistrations(source, '/workspace/neutral-nested.ts');
  expect(instrumented).toContain('registrar: "app.http.' + method + '"');
  expect(instrumented).toContain('property: "' + contract + '"');
});


test.each([
  { label: 'object method', body: `const installer = { api() { return API_CALL; } }; installer.api();` },
  { label: 'class method', body: `class Installer { api() { return API_CALL; } } new Installer().api();` },
  { label: 'object getter', body: `const installer = { get api() { return API_CALL; } }; installer.api;` },
  { label: 'class getter', body: `class Installer { get api() { return API_CALL; } } new Installer().api;` },
  { label: 'object setter', body: `const installer = { set api(value) { API_CALL; } }; installer.api = 1;` },
])('same-named $label preserves the real outer registrar and strict authorizer', async ({ body }) => {
  const directory = await mkdtemp(join(tmpdir(), 'neutral-http-property-name-'));
  try {
    const filename = join(directory, 'installer.ts');
    const route = `api.post('read', '/read', { input: {}, output: {},
      authorize: (_request, context) => canRead(context),
    }, async () => ({ ok: true }))`;
    const source = `const api = application.http('neutral');
function canRead(context) { return context.principal.roles.includes('reader'); }
${body.replace('API_CALL', route)}
`;
    await writeFile(filename, source);
    const instrumented = instrumentApplicationCallbackRegistrations(source, filename);
    const executable = ts.transpileModule(instrumented, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    let captured: ReturnType<typeof serializeApplicationCallback> | undefined;
    const api = { post(_name: string, _path: string, contract: { authorize: (...args: never[]) => unknown }) {
      captured = serializeApplicationCallback({ registrar: 'app.http', argumentIndex: 2,
        property: 'authorize', label: 'neutral authorization', callback: contract.authorize,
        allowDeferredResolution: false, extractCallsite: false });
    } };
    runInNewContext(executable, { application: { http: () => api } });
    expect(captured?.location?.file).toBe(filename);
    expect(captured?.unresolved).toBeUndefined();
    const authorize = runInNewContext(`${captured?.dependencies?.source ?? ''}\n(${captured?.source})`);
    expect(authorize({}, { principal: { roles: ['reader'] } })).toBe(true);
    expect(authorize({}, { principal: { roles: [] } })).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test.each([
  { label: 'named function expression', body: `const installer = function api() { return API_CALL; };` },
  { label: 'function declaration', body: `function install() { function api() { return API_CALL; } }` },
  { label: 'named class expression', body: `const Installer = class api { install() { return API_CALL; } };` },
  { label: 'class declaration', body: `{ class api { install() { return API_CALL; } } }` },
  { label: 'method parameter', body: `const installer = { api(api) { return API_CALL; } };` },
  { label: 'setter parameter', body: `const installer = { set api(api) { API_CALL; } };` },
])('actual $label binding still prevents outer registrar borrowing', ({ body }) => {
  const route = `api.post('x', '/x', { input: {}, output: {}, authorize: () => true }, async () => 1)`;
  const instrumented = instrumentApplicationCallbackRegistrations(
    `const api = application.http('outer');\n${body.replace('API_CALL', route)}`,
    '/workspace/neutral-real-shadow.ts');
  expect(instrumented).not.toContain('registrar: "app.http.post"');
});

test('a method name does not shadow a same-named outer callback declaration', () => {
  const instrumented = instrumentApplicationCallbackRegistrations(`
const api = application.http('outer');
function canRead(context) { return context.allowed; }
const installer = { canRead() {
  return api.post('read', '/read', { input: {}, output: {}, authorize: canRead }, async () => 1);
} };
`, '/workspace/neutral-callback-property.ts');
  expect(instrumented).toContain('property: "authorize"');
  expect(instrumented).toContain('source: "function canRead(context)');
});
