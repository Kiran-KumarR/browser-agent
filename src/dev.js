import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createApp } from './server.js';
import { config } from './config.js';

const frontend = express.Router();
const app = createApp({ frontendMiddleware: frontend });
const server = createServer(app);
const vite = await createViteServer({
  configFile: false,
  root: config.rootDir,
  publicDir: false,
  plugins: [react()],
  server: {
    middlewareMode: true,
    hmr: { server },
    watch: { ignored: ['**/data/**', '**/uploads/**', '**/public/app.*'] },
  },
  appType: 'custom',
});

frontend.get('/', async (req, res, next) => {
  try {
    const template = await fs.readFile(path.join(config.rootDir, 'public', 'index.html'), 'utf8');
    const html = template
      .replace('<link rel="stylesheet" href="/app.css" />', '')
      .replace('src="/app.js"', 'src="/client/src/main.jsx"');
    res.type('html').send(await vite.transformIndexHtml(req.originalUrl, html));
  } catch (err) {
    vite.ssrFixStacktrace(err);
    next(err);
  }
});
frontend.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  vite.middlewares(req, res, next);
});

await fs.mkdir(config.storage.uploadsDir, { recursive: true });
await fs.mkdir(config.storage.dataDir, { recursive: true });
server.listen(config.port, config.host, () => {
  console.log(`Workday AI Agent dev server running at http://${config.host}:${config.port} (React Fast Refresh enabled)`);
});
server.on('error', async (err) => {
  console.error('Dev server failed:', err);
  await vite.close();
  process.exitCode = 1;
});
