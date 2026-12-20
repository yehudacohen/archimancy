// A fixed principal for tests: a support lead, admitted without credentials. Never select it outside tests.
import { IdentityProvider } from '@archimancy/archimancy';

export const supportLeadIdentity = IdentityProvider.deterministic({
  mode: 'starter',
  application: 'support-inbox',
  subject: 'lead-1',
  catalogRevision: 'test',
  authorityRevision: 'test',
  roles: ['support-lead'],
});
