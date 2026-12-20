import { ApplicationIdentityProvider } from '@archimancy/react/identity';
import { createRoot } from 'react-dom/client';
import { AgenticAccountSession } from '../../src/account.js';

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
const mode = new URLSearchParams(globalThis.location.search).get('mode') === 'register' ? 'register' : 'login';
createRoot(root).render(
  <ApplicationIdentityProvider>
    <AgenticAccountSession defaultMode={mode} signedInHref="/signed-in" />
  </ApplicationIdentityProvider>,
);
