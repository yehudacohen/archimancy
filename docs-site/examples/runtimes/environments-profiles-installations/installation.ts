// An installable support inbox: each installation is one Application resource with its own spec.
import { app, type } from '@archimancy/archimancy';

export const application = app('support-inbox', {
  // What one installation can set. `profile` names the profile `archimancy dev` starts when you pass none.
  spec: type({
    profile: "'local' | 'staging'",
    team: 'string',
    triage: { maxOpenTickets: type('1 <= number.integer <= 10000').default(500) },
  }),
  status: type({ ready: 'boolean' }),
  // Each installation runs in its own namespace, derived from its spec.
  namespace: (spec) => `support-${spec.team}`,
});

// The resource one installation applies. `archimancy deploy --instance` reads the same shape from a YAML file.
const billingTeam = application.installation.instance({
  name: 'support-billing',
  namespace: 'support-billing',
  spec: { profile: 'staging', team: 'billing', triage: { maxOpenTickets: 200 } },
});
console.log(JSON.stringify({ apiVersion: billingTeam.apiVersion, kind: billingTeam.kind, metadata: billingTeam.metadata }));

// Validation applies defaults and rejects values outside the schema.
console.log(JSON.stringify(application.installation.model.spec.validate({ profile: 'local', team: 'billing', triage: {} })));
