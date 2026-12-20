// Type-level: a satellite's own declarations give handlers the typed hub and a required `me`.
import { expect, expectTypeOf, test } from 'vitest';
import { type ApplicationSatellite, type ApplicationSatelliteMe, event, type } from '../src/index.js';

interface NeutralHub {
  readonly Summary: (input: { readonly id: string }) => Promise<{ readonly count: number }>;
}

const Noted = event('neutral.noted.v1', { payload: type({ id: 'string' }) });

test('handlers declared on a satellite get its hub as typed calls and its identity', () => {
  const declare = (sat: ApplicationSatellite<NeutralHub>) => sat.events.of(Noted).onEvent(async (noted, context) => {
    expectTypeOf(context.hub.Summary).parameter(0).toEqualTypeOf<{ readonly id: string }>();
    expectTypeOf(await context.hub.Summary({ id: noted.detail.id })).toEqualTypeOf<{ readonly count: number }>();
    // @ts-expect-error the hub has no such member: only what the hub module exports.
    void context.hub.Missing;
    // @ts-expect-error inputs are the hub member's.
    void context.hub.Summary({ id: 1 });
    expectTypeOf(context.me).toEqualTypeOf<ApplicationSatelliteMe>();
  });
  expect(typeof declare).toBe('function');
});
