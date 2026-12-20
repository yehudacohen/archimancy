import { archimancyVite } from '@archimancy/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [archimancyVite({ application: './application.ts' })],
  build: { ssr: './server.ts', outDir: 'dist/server' },
});
