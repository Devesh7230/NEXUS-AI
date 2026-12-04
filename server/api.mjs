import express from 'express';
import {loadConfig} from './config.mjs';
import {openDatabase} from './database.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';
import {chatHandler} from './chat.mjs';
import {settingsApi} from './settings-api.mjs';

export function createApi(mode, root, httpServer) {
  const config = loadConfig(mode, root);
  const db = openDatabase(config.databasePath);
  const settings = storedProviderSettings(config, db);
  const providers = createProviderRegistry(config, fetch, settings);
  httpServer?.once('close', () => db.close());
  const api = express();
  api.disable('x-powered-by');
  api.use('/api/admin', settingsApi(db, providers, settings));
  api.post('/api/chat', (req, res, next) => {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') ||
        (origin && origin !== `http://${host}`)) {
      return res.status(403).json({error: 'Chat requests must come from the local NEXUS AI app.'});
    }
    if (!req.is('application/json')) {
      return res.status(415).json({error: 'Chat requests must use JSON.'});
    }
    next();
  }, express.json({limit: '256kb'}), (req, res) => chatHandler(providers.get(config.provider.id))(req, res));
  api.use('/api/chat', (error, _req, res, _next) => {
    const tooLarge = error.status === 413;
    res.status(tooLarge ? 413 : 400).json({error: tooLarge ? 'Chat context is too large.' : 'Invalid chat request.'});
  });
  return api;
}
