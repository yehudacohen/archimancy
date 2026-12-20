// Neutral public authoring only; no provider authentication is invoked.
import { app, config, IdentityProvider } from '@archimancy/archimancy';
const application = app('neutral-worker-configuration');
const Accounts = IdentityProvider.named('accounts');
const identity = IdentityProvider.fromEvidence(async () => undefined);
application.profile('local', selected => selected.provide(Accounts, identity));
application.inject(Accounts);
application.role('operator').bootstrapFromProfile('local', Accounts, {
  kind: 'human', id: config.env('OPERATOR_ID'), issuer: config.env('OPERATOR_ISSUER'), subject: config.env('OPERATOR_SUBJECT'),
});
export const composition = application.composition;
