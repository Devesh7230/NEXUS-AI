import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import express from 'express';
import {defineConfig} from 'vite';
import {loadConfig} from './server/config.mjs';
import {createProviderRegistry} from './server/providers.mjs';
import {chatHandler} from './server/chat.mjs';

function createApi(mode: string, root: string) {
  const config = loadConfig(mode, root);
  const providers = createProviderRegistry(config);
  const api = express();
  api.disable('x-powered-by');
  api.post('/api/chat', (req, res, next) => {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') ||
        (origin && origin !== `http://${host}`)) {
      res.status(403).json({error: 'Chat requests must come from the local NEXUS AI app.'});
      return;
    }
    if (!req.is('application/json')) {
      res.status(415).json({error: 'Chat requests must use JSON.'});
      return;
    }
    next();
  }, express.json({limit: '256kb'}), chatHandler(providers.get(config.provider.id)));
  api.use('/api/chat', (error: {status?: number}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const tooLarge = error.status === 413;
    res.status(tooLarge ? 413 : 400).json({error: tooLarge ? 'Chat context is too large.' : 'Invalid chat request.'});
  });
  return api;
}

export default defineConfig(({mode}) => {
  return {
    plugins: [
      {
        name: 'nexus-chat-api',
        configureServer(server) {
          server.middlewares.use(createApi(mode, server.config.envDir || server.config.root));
        },
        configurePreviewServer(server) {
          server.middlewares.use(createApi(mode, server.config.envDir || server.config.root));
        },
      },
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': import.meta.dirname,
      },
    },
    server: {
      host: '127.0.0.1',
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.nexus/**', '**/server/**'],
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {host: '127.0.0.1'},
  };
});
