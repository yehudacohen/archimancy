import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { archimancyStart } from '@archimancy/tanstack-start/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  oxc: { jsx: { development: false } },
  plugins: [
    tanstackStart(),
    archimancyStart({ application: './src/application.ts' }),
    react(),
  ],
});
