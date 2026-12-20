import { app as defineApplication, IdentityProvider } from '@archimancy/archimancy';
import { platformBindings } from './platform';

const namespace = platformBindings?.namespace ?? process.env.ARCHIMANCY_NAMESPACE ?? 'guestbook';

export const app = defineApplication(
  process.env.ARCHIMANCY_APPLICATION_NAME ?? 'guestbook-start',
  { namespace },
);

if (process.env.ARCHIMANCY_PUBLIC_HOSTNAME && process.env.ARCHIMANCY_ALLOW_INSECURE_DEMO_IDENTITY !== '1') {
  throw new Error(
    'The GuestBook demo identity grants author access to every request. Public exposure requires a real IdentityProvider provider; '
    + 'set ARCHIMANCY_ALLOW_INSECURE_DEMO_IDENTITY=1 only for an explicitly disposable demonstration.',
  );
}

app.provide(
  IdentityProvider,
  IdentityProvider.deterministic({
    mode: 'starter',
    application: process.env.ARCHIMANCY_APPLICATION_NAME ?? 'guestbook-start',
    subject: 'guestbook-demo',
    audience: [process.env.ARCHIMANCY_APPLICATION_NAME ?? 'guestbook-start'],
    catalogRevision: 'guestbook-demo-catalog-v1',
    authorityRevision: 'guestbook-demo-authority-v1',
    trustedContext: {
      guestbook: 'main',
      namespace,
      role: 'author',
    },
  }),
);
