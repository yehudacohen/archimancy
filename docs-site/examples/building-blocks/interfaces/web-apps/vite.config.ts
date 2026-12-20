import { archimancyStart } from '@archimancy/tanstack-start/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    tanstackStart(),
    // Reads the application from src/application.ts, serves its gateway from the same server,
    // and runs server rendering as the signed-in caller. publicBasePath matches publicRoutes.basePath.
    archimancyStart({ application: './src/application.ts', publicBasePath: '/api' }),
    react(),
  ],
});
