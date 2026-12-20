import { archimancyVite } from '@archimancy/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    // Reads the application graph from src/application.ts. Browser code that imports it gets
    // client operation handles; server code gets the server facade.
    archimancyVite({ application: './src/application.ts' }),
  ],
});
