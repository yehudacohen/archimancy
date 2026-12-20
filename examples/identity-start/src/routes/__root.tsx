import { ArchimancyProvider } from '@archimancy/react';
import { useTanStackStartAnalytics } from '@archimancy/tanstack-start/analytics';
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { analyticsDefinition } from '../analytics-metadata';
import '../styles.css';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      {
        title: 'Archimancy identity acceptance',
      },
    ],
  }),
  component: Root,
});

function Root() {
  useTanStackStartAnalytics(analyticsDefinition);
  return (
    <Document>
      <ArchimancyProvider>
        <Outlet />
      </ArchimancyProvider>
    </Document>
  );
}

function Document({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
