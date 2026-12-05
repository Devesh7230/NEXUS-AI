import express from 'express';
import {chatHandler} from './chat.mjs';
import {loadConfig} from './config.mjs';
import {createNvidiaProvider} from './nvidia.mjs';
import {loadEnv} from 'vite';
import {adminSession} from './admin.mjs';
import {mountSavedChats} from './saved-chats.mjs';
import {openStorage} from './storage.mjs';
import {createWebSearch} from './web-search.mjs';

export function createChatApi(mode, root, httpServer) {
  const api = express();
  api.disable('x-powered-by');
  const adapter = createNvidiaProvider(loadConfig(mode, root));
  const webSearch = createWebSearch(loadEnv(mode, root, 'NEXUS_WEB_').NEXUS_WEB_SEARCH_ENABLED === 'true');
  const db = openStorage(root);
  httpServer?.once('close', () => db.close());
  const admin = adminSession(loadEnv(mode, root, 'NEXUS_ADMIN_'), db);

  function localRequest(req, res, next) {
    const {host, origin} = req.headers;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') ||
        (origin && origin !== `http://${host}`)) {
      return res.status(403).json({error: 'Chat requests must come from the local NEXUS AI app.'});
    }
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) {
      return res.status(415).json({error: 'Chat requests must use JSON.'});
    }
    next();
  }
  api.post('/api/chat', localRequest, express.json({limit: '256kb'}), chatHandler(adapter, undefined, webSearch));

  api.use('/api/admin', localRequest, express.json({limit: '128kb'}), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.get('/api/admin/session', (req, res) => res.json({signedIn: admin.signedIn(req)}));
  api.post('/api/admin/login', admin.login);
  api.post('/api/admin/logout', admin.logout);
  api.use('/api/admin', admin.requireAdmin);
  const readNotepad = db.prepare('SELECT body FROM admin_notepad WHERE id = 1');
  const saveNotepad = db.prepare(`
    INSERT INTO admin_notepad (id, body) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET body = excluded.body
  `);
  api.get('/api/admin/notepad', (_req, res) => res.json({body: readNotepad.get()?.body ?? ''}));
  api.put('/api/admin/notepad', (req, res) => {
    const {body} = req.body ?? {};
    if (typeof body !== 'string' || body.length > 20_000) {
      return res.status(400).json({error: 'Notes can contain up to 20,000 characters.'});
    }
    saveNotepad.run(body);
    res.json({saved: true});
  });
  mountSavedChats(api, db, adapter, admin.signedIn, undefined, admin.verifyPassword, webSearch);

  api.use(['/api/chat', '/api/admin'], (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status !== 400 && error.status !== 413) {
      return res.status(500).json({error: 'The local chat service could not complete the request.'});
    }
    const tooLarge = error.status === 413;
    res.status(tooLarge ? 413 : 400).json({error: tooLarge ? 'Chat context is too large.' : 'Invalid chat request.'});
  });
  return api;
}
