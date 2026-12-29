import { isBuiltin } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const readingRun = process.env.SHISHAN_READING_RUN;

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'shishan-browser-imports',
      enforce: 'pre',
      resolveId(id, importer) {
        // The source boundary check cannot see what a dependency re-exports at build time.
        if (importer && isBuiltin(id))
          this.error(`Web cannot load ${id} from ${importer}. Keep Node I/O in the local service.`);
      }
    }
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4173',
    },
  },
  build: {
    outDir: 'dist',
    manifest: readingRun && /^[a-f0-9-]{36}$/.test(readingRun)
      ? `.vite/reading-${readingRun}.json` : false,
    sourcemap: false,
    license: {
      fileName: 'third-party-licenses.md',
    },
  },
});
