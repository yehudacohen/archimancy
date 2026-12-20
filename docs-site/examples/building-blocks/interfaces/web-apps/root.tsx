import { ArchimancyProvider } from '@archimancy/react';
import { ApplicationIdentityProvider } from '@archimancy/react/identity';
import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import { getSession } from './session.js';

export const Route = createRootRoute({
  loader: () => getSession(),
  component: Root,
});

function Root() {
  const initialSession = Route.useLoaderData();
  return (
    // Both providers call the gateway under the application's base path, /api.
    <ApplicationIdentityProvider baseUrl="/api/identity" {...(initialSession ? { initialSession } : {})}>
      <html lang="en">
        <head><HeadContent /></head>
        <body>
          <ArchimancyProvider baseUrl="/api">
            <Outlet />
          </ArchimancyProvider>
          <Scripts />
        </body>
      </html>
    </ApplicationIdentityProvider>
  );
}
