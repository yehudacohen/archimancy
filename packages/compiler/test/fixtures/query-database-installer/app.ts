import { app } from '@archimancy/archimancy';
import { type } from 'arktype';

export const application = app('neutral-query-capture', {
  namespace: 'neutral-query-capture-system',
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});
