import { type } from '@archimancy/archimancy/dsl';
import { describe, expect, it } from 'vitest';
import { type ApplicationHttpRouteDeclaration, createApplicationHttpServer } from '../src/application-http.js';

const routeContract = { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) };
const handler = async () => ({ ok: true });

describe('typed HTTP workflow origins', () => {
  it('retains an exact native origin as metadata without an executable dependency', () => {
    const routes: ApplicationHttpRouteDeclaration[] = [];
    const http = createApplicationHttpServer('api', route => routes.push(route));
    const original = http.post('start', '/start', routeContract, handler);
    http.post('status', '/status', { ...routeContract, workflowOrigins: { submission: original } }, handler);
    expect(routes[1]?.workflowOrigins).toEqual({ submission: 'start' });
    expect(Object.isFrozen(routes[1]?.workflowOrigins)).toBe(true);
    expect(Object.values(routes[1]?.handlerDependencyGraph.bindings ?? {})).not.toContain(original);
  });

  it('inherits origin workflow handles for direct, aliased and destructured context recovery', () => {
    const routes: ApplicationHttpRouteDeclaration[] = [];
    const http = createApplicationHttpServer('api', route => routes.push(route));
    const publish = Object.assign(
      async (input: { readonly id: string }) => ({ ok: Boolean(input.id) }),
      {
        kind: 'applicationWorkflow' as const,
        definition: { id: 'fixture.publish.v1' },
        run: async (input: { readonly id: string }) => ({ ok: Boolean(input.id) }),
      },
    );
    const original = http.post('start', '/start', {
      ...routeContract,
      __generatedCalls: [publish],
      __generatedBindings: { publish },
    }, async ({ input }) => publish.run(input));
    const recovery = {
      alias: 'submission',
      requestIdempotencyKey: 'original-request',
      workflowIdempotencyKey: 'original-workflow',
    } as const;
    const attempt = { expectedAttempt: 1, recoveryRequestId: 'recovery-one' } as const;
    http.post('recover-direct', '/recover/direct', {
      ...routeContract,
      workflowOrigins: { submission: original },
    }, async ({ input }, context) => context.recoverOriginalWorkflow(publish, input, recovery, attempt));
    http.post('recover-alias', '/recover/alias', {
      ...routeContract,
      workflowOrigins: { submission: original },
    }, async ({ input }, context) => {
      const recover = context.recoverOriginalWorkflow.bind(context);
      return recover(publish, input, recovery, attempt);
    });
    http.post('recover-destructured', '/recover/destructured', {
      ...routeContract,
      workflowOrigins: { submission: original },
    }, async ({ input }, context) => {
      const { recoverOriginalWorkflow } = context;
      return recoverOriginalWorkflow(publish, input, recovery, attempt);
    });
    for (const route of routes.slice(1)) {
      expect(route.workflowBindings).toEqual({ publish });
      expect(route.handlerDependencyGraph.bindings.publish).toBe(publish);
    }
  });

  it('rejects conflicting workflow handles inherited from multiple origins', () => {
    const routes: ApplicationHttpRouteDeclaration[] = [];
    const http = createApplicationHttpServer('api', route => routes.push(route));
    const firstPublish = Object.assign(handler, {
      kind: 'applicationWorkflow' as const,
      definition: { id: 'fixture.publish.first.v1' },
      run: handler,
    });
    const secondPublish = Object.assign(async () => ({ ok: true }), {
      kind: 'applicationWorkflow' as const,
      definition: { id: 'fixture.publish.second.v1' },
      run: handler,
    });
    const first = http.post('first', '/first', {
      ...routeContract,
      __generatedBindings: { publish: firstPublish },
    }, handler);
    const second = http.post('second', '/second', {
      ...routeContract,
      __generatedBindings: { publish: secondPublish },
    }, handler);
    expect(() => http.post('recover', '/recover', {
      ...routeContract,
      workflowOrigins: { first, second },
    }, handler)).toThrow('workflow origins provide conflicting publish bindings');
  });

  it('rejects foreign servers, forged native-looking values and webhook origins', () => {
    const http = createApplicationHttpServer('api', () => {});
    const other = createApplicationHttpServer('other', () => {});
    const foreign = other.post('start', '/start', routeContract, handler);
    const original = http.post('start', '/start', routeContract, handler);
    const webhook = http.webhook('event', '/event', { event: type({ id: 'string' }), output: routeContract.output,
      authenticate: async () => ({ id: 'event-one' }) }, handler);
    for (const value of [foreign, { operation: original.operation }, webhook]) {
      expect(() => http.post('status', '/status', { ...routeContract, workflowOrigins: { submission: value } }, handler))
        .toThrow('existing ordinary HTTP operation from this server');
    }
    expect(() => http.post('status', '/status', { ...routeContract, workflowOrigins: { 'invalid alias': original } }, handler))
      .toThrow('named existing ordinary HTTP operation');
  });
});
