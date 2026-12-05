import express from 'express';
import path from 'node:path';
import {administratorAuth, localRequest} from './admin-auth.mjs';
import {specialistSlots} from './model-settings.mjs';
import {ProviderError} from './provider-errors.mjs';
import {projectRoutes} from './projects.mjs';
import {diagnosticRoutes, diagnosticService} from './diagnostics.mjs';
import {fileProposalRoutes, fileProposalService} from './file-proposals.mjs';

const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function settingsApi(db, registry, {models, secrets}, now, operations, projects, conversations, config) {
  const api = express.Router();
  const log = db.prepare('INSERT INTO administrator_audit (action, target, details) VALUES (?, ?, ?)');
  const audit = (action, target = null, details = null) =>
    log.run(action, target, details ? JSON.stringify(details) : null);
  const auth = administratorAuth(db, audit, now, operations?.review);
  const diagnostics = config && projects ? diagnosticService(db, config, projects, audit) : null;
  const fileProposals = projects ? fileProposalService(projects, audit, now,
    config?.databasePath ? path.dirname(config.databasePath) : undefined) : null;

  api.use(localRequest);
  api.use((req, res, next) => {
    if (req.method !== 'GET' && !req.is('application/json')) {
      return res.status(415).json({error: 'Administrator requests must use JSON.'});
    }
    next();
  });
  if (conversations) api.use('/conversations', auth.requireAdmin, express.json({limit: '128kb'}), (req, res, next) => {
    res.locals.chatSession = () => auth.sessionBinding(req);
    if (diagnostics && config.diagnosticWorkerHash) {
      res.locals.proposeDiagnostic = (input, projectId) => diagnostics.propose(input, () => auth.sessionBinding(req), projectId);
    }
    if (fileProposals) {
      res.locals.proposeFile = (input, projectId, scope) =>
        fileProposals.propose(input, projectId, () => auth.sessionBinding(req), scope);
    }
    next();
  }, conversations);
  api.use(express.json({limit: '8kb'}));
  api.get('/status', auth.status);
  api.post('/setup', asyncHandler(auth.setup));
  api.post('/login', asyncHandler(auth.login));
  api.use(auth.requireAdmin);
  api.post('/logout', auth.logout);
  if (projects) api.use('/projects', projectRoutes(projects, auth, undefined, audit));
  if (diagnostics) api.use('/diagnostics', diagnosticRoutes(diagnostics, auth));
  if (fileProposals) api.use('/file-proposals', fileProposalRoutes(fileProposals, auth));
  if (operations) {
    const {monitoring, review, diagnostics, providerId} = operations;
    api.get('/usage', (_req, res) => {
      const configurationReview = review.check();
      const {provider, ...dashboard} = monitoring.dashboard();
      res.json({...dashboard, provider: {...provider, credentialConfigured: Boolean(secrets.source(providerId)),
        status: configurationReview.paused ? 'Paused for review' : provider.status},
      diagnostics: diagnostics.status(providerId), configurationReview});
    });
    api.post('/usage/test', asyncHandler(async (_req, res) => res.json(await diagnostics.test(providerId))));
    api.post('/usage/review', asyncHandler(auth.confirmPassword), (req, res) => {
      if (!Number.isSafeInteger(req.body?.revision) || !review.review(req.body.revision)) {
        return res.status(409).json({error: 'The pending configuration has changed. Reload its review details.'});
      }
      res.sendStatus(204);
    });
    api.get('/monitoring', (_req, res) => res.json(monitoring.getSettings()));
    api.put('/monitoring', (req, res) => {
      const previous = monitoring.getSettings();
      const current = monitoring.updateSettings(req.body);
      if (!current) return res.status(400).json({error: 'Invalid monitoring settings.'});
      audit('monitoring-settings-updated', 'monitoring', {previous, current});
      res.json(current);
    });
    api.get('/notifications', (_req, res) => res.json({notifications: monitoring.notices()}));
    api.post('/notifications/read-all', (_req, res) => { monitoring.markAllRead(); res.sendStatus(204); });
    api.post('/notifications/:id/read', (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({error: 'Invalid notification identifier.'});
      monitoring.markRead(id);
      res.sendStatus(204);
    });
    api.delete('/notifications', (req, res) => {
      if (req.body?.confirm !== true) return res.status(400).json({error: 'Confirm that you want to clear notification history.'});
      monitoring.clearNotices();
      audit('notifications-cleared', 'notifications');
      res.sendStatus(204);
    });
  }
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
      operations?.review.check();
      db.exec('BEGIN IMMEDIATE');
      let status;
      try {
        const previous = typeof id === 'string' ? models.get(id) : undefined;
        status = change(req);
        if (status < 300) {
          audit(action, id, {previous: previous ?? null, current: models.get(id) ?? null});
          if (previous?.primary) operations?.review.approveFields(['model']);
        }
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
    operations?.review.check();
    db.exec('BEGIN IMMEDIATE');
    try {
      secrets.set(id, apiKey);
      audit('provider-credential-updated', id);
      operations?.review.approveFields(['credential']);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.sendStatus(204);
  });
  api.use((_req, res) => res.status(404).json({error: 'Administrator endpoint not found.'}));
  api.use((error, _req, res, _next) => {
    if (error instanceof ProviderError) return res.status(error.localHttpStatus).json({error: error.message});
    const status = [400, 413].includes(error.status) ? error.status : 500;
    res.status(status).json({error: status === 500 ? 'Unable to complete the administrator request.' : 'Invalid administrator request.'});
  });
  return api;
}
