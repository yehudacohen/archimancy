import { loadApplicationIdentitySession } from '@archimancy/tanstack-start/server';
import { createServerFn } from '@tanstack/react-start';

// Runs on the server, inside the request: reads the caller's session through the in-process gateway.
export const getSession = createServerFn({ method: 'GET' }).handler(async () => {
  try {
    return await loadApplicationIdentitySession();
  } catch {
    return undefined; // the browser client loads the session itself
  }
});
