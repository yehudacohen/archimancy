// Pure TS binder and virtual source only. No app evaluation/import, file reads,
// esbuild service, compiler child or provider.
import { expect, it } from 'vitest';
import { localDevBodyPreservesLexicalScope } from '../src/pipeline/local-dev-body-scope.js';

it('allows local declaration, destructuring, nested capture and unchanged imported helper bindings', () => {
  expect(localDevBodyPreservesLexicalScope('(input) => input.value', '(input) => { const {value} = input; const inner = () => value + 1; return inner(); }')).toBe(true);
  expect(localDevBodyPreservesLexicalScope('(input) => helper(input)', '(input) => helper(input) + 1', "import { helper } from '@neutral/unresolvable-package';")).toBe(true);
  expect(localDevBodyPreservesLexicalScope('() => 1', '() => { let result = 0; for (var i = 0; i < 2; i++) result += i; return i + result; }')).toBe(true);
});
it.each([
  '() => { if (false) { const hidden = 1; } return hidden; }',
  '() => { const inner = () => { const hidden = 1; }; return hidden; }',
  '() => { try {} catch (hidden) {} return hidden; }',
  '() => { for (let hidden of [1]) {} return hidden; }',
  '() => { if (true) { class Hidden {} } return Hidden; }',
  '() => { if (true) { const hidden = 1; } return { hidden }; }',
  `() => { if (true) { const $hidden = 1; } return \`\${$hidden}\`; }`,
])('refuses a binding escaped from its lexical scope: %s', next => {
  expect(localDevBodyPreservesLexicalScope('() => 1', next)).toBe(false);
});
it('does not confuse property names, labels, type-only syntax or dollar identifiers with free references', () => {
  expect(localDevBodyPreservesLexicalScope('(input) => input.value', '(input) => { const $value = input.value; label: for (;;) { break label; } return { missing: $value, value: input.missing }; }')).toBe(true);
  expect(localDevBodyPreservesLexicalScope('(input) => input', '(input) => { const value: MissingType = input; return value; }')).toBe(true);
  expect(localDevBodyPreservesLexicalScope('() => 1', '() => { const a$b = 1; return b; }')).toBe(false);
});
it('preserves only baseline free globals and never treats a flattened declaration as a global grant', () => {
  expect(localDevBodyPreservesLexicalScope('(input) => Math.abs(input)', '(input) => Math.abs(input) + 1')).toBe(true);
  expect(localDevBodyPreservesLexicalScope('(input) => input', '(input) => Math.abs(input)')).toBe(false);
  const escaped = '() => { if (false) { const hidden = 1; } return hidden; }';
  expect(localDevBodyPreservesLexicalScope(escaped, escaped)).toBe(false);
});
it.each(['() => this.value', '() => import("@neutral/not-loaded")', '() => import.meta.url', '() => { class C { #field = 1; } return C; }'])('requires a checkpoint for receiver/module-sensitive syntax: %s', next => {
  expect(localDevBodyPreservesLexicalScope('() => 1', next)).toBe(false);
});
it('bounds virtual source work and rejects malformed source without resolving any imports', () => {
  expect(localDevBodyPreservesLexicalScope('() => 1', '() => {')).toBe(false);
  expect(localDevBodyPreservesLexicalScope('() => 1', '() => 1', ' '.repeat(8 * 1024 * 1024 + 1))).toBe(false);
  expect(localDevBodyPreservesLexicalScope('() => 1', `() => { ${'let x = 1;'.repeat(30_000)} return 1; }`)).toBe(false);
});
