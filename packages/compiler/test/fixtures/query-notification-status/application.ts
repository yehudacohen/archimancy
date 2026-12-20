import { application } from './app';
import { Dashboard, Sibling } from './model';

application.gateway('web', {
  queries: [Dashboard, Sibling],
  deployment: {
    namespace: 'neutral-query-capture-system',
    cursorSecret: { name: 'neutral-query', key: 'cursor' },
  },
});
export { Dashboard, Sibling } from './model';
export const composition = application.composition;
