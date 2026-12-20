// Neutral fixture: a finite Job whose handler delivers into a feed; the Job's worker has no feed client.
import { type } from 'arktype';
import { application, Entries } from './refused-base.js';

export const Deliver = application.job('neutral.refused-delivery.v1', { input: type({ id: 'string' }), output: type({ handled: 'number' }) }, {},
  async (input) => ({ handled: (await Entries.deliver([{ id: input.id }])).handled }));
export { Entries };
export const composition = application.composition;
