import express from 'express';
import {administratorAuth, localRequest} from './admin-auth.mjs';
import {specialistSlots} from './model-settings.mjs';

const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function settingsApi(db, registry, {models, secrets}, now) {
  const api = express.Router();
  const log = db.prepare('INSERT INTO administrator_audit (action, target, details) VALUES (?, ?, ?)');
  const audit = (action, target = null, details = null) =>
    log.run(action, target, details ? JSON.stringify(details) : null);
  const auth = administratorAuth(db, audit, now);

  api.use(localRequest);
  api.use((req, res, next) => {
    if (req.method !== 'GET' && !req.is('application/json')) {
      return res.status(415).json({error: 'Administrator requests must use JSON.'});
    }
    next();
  }, express.json({limit: '8kb'}));
  api.get('/status', auth.status);
  api.post('/setup', asyncHandler(auth.setup));
  api.post('/login', asyncHandler(auth.login));
  api.use(auth.requireAdmin);
  api.post('/logout', auth.logout);
  api.get('/settings', (_req, res) => {
    res.json({
      providers: registry.list().map(provider => ({...provider, credentialSource: secrets.source(provider.id)})),
      specialistSlots,
    });
  });
  api.get('/audit', (_req, res) => {
    const events = db.prepare(`SELECT occurred_at AS occurredAt, action, target, details
      FROM administrator_audit ORDER BY id DESC LIMIT 100`).all();
    res.json({events: events.map(event => ({...event, details: event.details ? JSON.parse(event.details) : null}))});
  });

  function modelChange(action, change) {
    return (req, res) => {
      const id = req.params.model ?? req.body?.id;
      db.exec('BEGIN IMMEDIATE');
      let status;
      try {
        const previous = typeof id === 'string' ? models.get(id) : undefined;
        status = change(req);
        if (status < 300) audit(action, id, {previous: previous ?? null, current: models.get(id) ?? null});
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (status >= 400) {
        const error = status === 404 ? 'Model configuration not found.'
          : status === 409 ? 'The primary model is protected or the model identifier already exists.'
          : 'Enter a valid model identifier, token limit and model options.';
        return res.status(status).json({error});
      }
      if (status === 204) return res.sendStatus(204);
      res.status(status).json({model: models.get(id)});
    };
  }

  api.post('/models', modelChange('model-created', req => models.create(req.body)));
  api.put('/models/:model', modelChange('model-updated', req => models.update(req.params.model, req.body)));
  api.delete('/models/:model', modelChange('model-deleted', req => models.delete(req.params.model)));
  api.put('/providers/:provider/credential', asyncHandler(auth.confirmPassword), (req, res) => {
    const id = req.params.provider;
    if (!registry.get(id)) return res.status(404).json({error: 'Provider not found.'});
    const {apiKey} = req.body ?? {};
    if (typeof apiKey !== 'string' || apiKey.length < 1 || apiKey.length > 1024 || !/^[!-~]+$/.test(apiKey)) {
      return res.status(400).json({error: 'Enter a valid provider key.'});
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      secrets.set(id, apiKey);
      audit('provider-credential-updated', id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.sendStatus(204);
  });
  api.use((_req, res) => res.status(404).json({error: 'Administrator endpoint not found.'}));
  api.use((error, _req, res, _next) => {
    const status = [400, 413].includes(error.status) ? error.status : 500;
    res.status(status).json({error: status === 500 ? 'Unable to complete the administrator request.' : 'Invalid administrator request.'});
  });
  return api;
}
