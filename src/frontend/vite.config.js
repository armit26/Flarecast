import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

// Serves ../../models/*.json cleanly during `vite dev` so metrics & storm replays work identically to prod
function serveRepoModels() {
  return {
    name: 'serve-repo-models',
    configureServer(server) {
      server.middlewares.use('/models', (req, res, next) => {
        const cleanName = (req.url || '').split('?')[0].replace(/^\/+/, '');
        const filePath = path.resolve(__dirname, '../../models', cleanName);
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          res.setHeader('Content-Type', filePath.endsWith('.json') ? 'application/json' : 'application/octet-stream');
          fs.createReadStream(filePath).pipe(res);
          return;
        }
        next();
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveRepoModels()],
  base: './',
  build: {
    outDir: '../dashboard',
    emptyOutDir: false,
    assetsDir: 'assets',
    sourcemap: false
  }
});
