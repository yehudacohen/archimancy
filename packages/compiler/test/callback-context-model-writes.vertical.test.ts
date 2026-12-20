import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { callbackContextModelWriteModes, callbackContextModelWrites } from '../src/pipeline/entrypoint-application-callbacks.js';

/** The models the first function in `source` writes through its context's participant clients. */
function parseFirstCallback(source: string): ts.ArrowFunction | ts.FunctionExpression {
  const file = ts.createSourceFile('handler.ts', source, ts.ScriptTarget.Latest, true);
  let callback: ts.ArrowFunction | ts.FunctionExpression | undefined;
  const find = (node: ts.Node): void => {
    if (!callback && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) callback = node;
    ts.forEachChild(node, find);
  };
  find(file);
  if (!callback) throw new Error('no callback');
  return callback;
}

function writes(source: string): readonly string[] {
  return callbackContextModelWrites(parseFirstCallback(source));
}

function writeModes(source: string) {
  return callbackContextModelWriteModes(parseFirstCallback(source));
}

describe('callbackContextModelWrites', () => {
  it('counts a participant read and then created or patched through the context as written', () => {
    expect(writes(`(async ({ request }, context) => {
      const row = await context.models.Ledger.get({ id: request.id });
      if (row) await context.models.Ledger.patch({ id: request.id }, { spec: { units: 2 } });
      else await context.models.Ledger.create({ id: request.id, spec: { units: 1 } });
      await context.models.Host.get({ id: 'h' });
    })`)).toEqual(['Ledger']);
  });

  it('leaves a participant reached only through get and query as read', () => {
    expect(writes(`async (input, context) => {
      await context.models.Host.get({ id: input.id });
      await context.models.Bid.query({ limit: 10 });
    }`)).toEqual([]);
  });

  it('follows models destructured from the context, in the parameters or the body, and a models alias', () => {
    expect(writes(`async (input, { models }) => { await models.Ledger.delete({ id: input.id }); }`)).toEqual(['Ledger']);
    expect(writes(`async (model, input, context) => { const { models: m } = context; await m.Ledger.update({ id: input.id }); }`)).toEqual(['Ledger']);
    expect(writes(`async (input, context) => { const models = context.models; await models['Ledger'].edit({ id: input.id }); }`)).toEqual(['Ledger']);
  });

  it('counts a participant handed on as written, and a computed or handed-on participant map as every participant', () => {
    expect(writes(`async (input, context) => { await settle(context.models.Ledger, input); }`)).toEqual(['Ledger']);
    expect(writes(`async (input, context) => { await context.models[input.model].patch({ id: input.id }); }`)).toEqual(['*']);
    expect(writes(`async (input, context) => { await settle(context.models, input); }`)).toEqual(['*']);
  });

  it('classifies create-only participants separately from mutated participants', () => {
    expect(writeModes(`async (input, context) => {
      const existing = await context.models.ImmutableBlob.get({ id: input.digest });
      if (!existing) await context.models.ImmutableBlob.create({ id: input.digest, spec: { payload: '[]' } });
      const counter = await context.models.Counter.get({ id: input.counterId });
      if (counter) await context.models.Counter.patch({ id: input.counterId }, { spec: { count: 1 } });
      await context.models.Host.get({ id: 'h' });
    }`)).toEqual({
      mutated: ['Counter'],
      createOnly: ['ImmutableBlob'],
    });
  });
});
