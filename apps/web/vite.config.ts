import path from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { siteHtml } from '../../scripts/site/html.mjs';

export default defineConfig({
  plugins: [react(), siteHtml('lume-panel')],
  envDir: path.resolve(__dirname, '../../'),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
  },
  optimizeDeps: {
    include: ['@lume/protocol', '@lume/shared'],
  },
});
