import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { archimancyStart } from '@archimancy/tanstack-start/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Nitro's secondary SSR environment must use the production JSX runtime.
  // Without this explicit boundary, current Nitro nightlies can emit jsxDEV
  // while bundling React's production jsx-dev-runtime, where jsxDEV is absent.
  oxc: { jsx: { development: false } },
  plugins: [
    tanstackStart(),
    archimancyStart({ application: './src/application.ts' }),
    react(),
  ],
});
