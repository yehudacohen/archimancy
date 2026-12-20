import { expect, test } from 'vitest';
import { isApplicationCommandClient } from '../src/command-store.js';
import { isApplicationQueryClient } from '../src/store.js';

const queryBrand = Symbol.for('@archimancy/client/ApplicationQueryClient');
const commandBrand = Symbol.for('@archimancy/client/ApplicationCommandClient');
function methodNotInvoked(): never { throw new Error('Recognition must not invoke client methods.'); }

test('recognizes a query facade with the original getter order and without invoking methods', () => {
  const reads: string[] = [];
  const candidate = {
    get [queryBrand]() { reads.push('brand'); return true; },
    get transport() {
      reads.push('transport');
      return {
        get snapshot() { reads.push('snapshot'); return methodNotInvoked; },
        get subscribe() { reads.push('subscribe'); return methodNotInvoked; },
      };
    },
    get query() { reads.push('query'); return methodNotInvoked; },
  };
  expect(isApplicationQueryClient(candidate)).toBe(true);
  expect(reads).toEqual(['brand', 'transport', 'query', 'snapshot', 'subscribe']);
});

test('recognizes a command facade with the original getter order and without invoking methods', () => {
  const reads: string[] = [];
  const candidate = {
    get [commandBrand]() { reads.push('brand'); return true; },
    get transport() {
      reads.push('transport');
      return {
        get submit() { reads.push('transport.submit'); return methodNotInvoked; },
        get progress() { reads.push('progress'); return methodNotInvoked; },
      };
    },
    get submit() { reads.push('submit'); return methodNotInvoked; },
    get rehydrate() { reads.push('rehydrate'); return methodNotInvoked; },
  };
  expect(isApplicationCommandClient(candidate)).toBe(true);
  expect(reads).toEqual(['brand', 'transport', 'submit', 'rehydrate', 'transport.submit', 'progress']);
});

test('keeps inherited facade members and rejects unbranded or incomplete shapes', () => {
  const query = { [queryBrand]: true, query: methodNotInvoked,
    transport: { snapshot: methodNotInvoked, subscribe: methodNotInvoked } };
  const command = { [commandBrand]: true, submit: methodNotInvoked, rehydrate: methodNotInvoked,
    transport: { submit: methodNotInvoked, progress: methodNotInvoked } };
  const inheritedQuery: unknown = Object.create(query);
  const inheritedCommand: unknown = Object.create(command);
  expect(isApplicationQueryClient(inheritedQuery)).toBe(true);
  expect(isApplicationCommandClient(inheritedCommand)).toBe(true);
  for (const value of [null, undefined, 42, 'client', methodNotInvoked, {}]) {
    expect(isApplicationQueryClient(value)).toBe(false);
    expect(isApplicationCommandClient(value)).toBe(false);
  }
  expect(isApplicationQueryClient({ ...query, [queryBrand]: false })).toBe(false);
  expect(isApplicationQueryClient({ ...query, query: undefined })).toBe(false);
  expect(isApplicationQueryClient({ ...query, transport: null })).toBe(false);
  expect(isApplicationQueryClient({ ...query, transport: { snapshot: methodNotInvoked } })).toBe(false);
  expect(isApplicationCommandClient({ ...command, [commandBrand]: false })).toBe(false);
  expect(isApplicationCommandClient({ ...command, rehydrate: undefined })).toBe(false);
  expect(isApplicationCommandClient({ ...command, transport: 1 })).toBe(false);
  expect(isApplicationCommandClient({ ...command, transport: { submit: methodNotInvoked } })).toBe(false);
});

test('preserves short-circuiting and getter errors rather than changing recognition semantics', () => {
  const unbranded = { get transport(): never { throw new Error('Transport must not be read.'); } };
  expect(isApplicationQueryClient(unbranded)).toBe(false);
  expect(isApplicationCommandClient(unbranded)).toBe(false);
  const failure = new Error('Synthetic getter failure.');
  const query = Object.defineProperty({}, queryBrand, { get() { throw failure; } });
  const command = { [commandBrand]: true, get transport(): never { throw failure; } };
  expect(() => isApplicationQueryClient(query)).toThrow(failure);
  expect(() => isApplicationCommandClient(command)).toThrow(failure);
});
