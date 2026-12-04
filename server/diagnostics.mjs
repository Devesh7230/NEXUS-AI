import express from 'express';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import {ProjectError, projectAvailability} from './project-files.mjs';
import {launchDiagnostic, verifyDiagnosticWorker} from './diagnostic-worker.mjs';

const catalog = Object.freeze({
  'powershell-version': Object.freeze({
    command: '$PSVersionTable.PSVersion.ToString()',
    effects: 'Read the version of Windows PowerShell.',
  }),
  'powershell-edition': Object.freeze({
    command: '$PSVersionTable.PSEdition',
    effects: 'Read the edition of Windows PowerShell.',
  }),
});
export const diagnosticOperationIds = Object.keys(catalog);
const timeoutMs = 10000;
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

function validateProposal(input) {
  if (!plain(input) || Object.keys(input).length !== 2 || !Object.hasOwn(catalog, input.operation) ||
      typeof input.operation !== 'string' || !plain(input.args) || Object.keys(input.args).length !== 0) {
    throw new ProjectError(400, 'Choose a reviewed diagnostic with its exact argument schema.');
  }
  return input.operation;
}

export function diagnosticService(db, config, projects, audit, {
  now = Date.now, verify = verifyDiagnosticWorker, launch = launchDiagnostic,
} = {}) {
  const instance = randomUUID();
  const active = new Map();
  const add = db.prepare(`INSERT INTO diagnostic_runs
    (id, session_id, instance_id, proposal, digest, state, created_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?)`);
  const get = db.prepare('SELECT * FROM diagnostic_runs WHERE id = ?');
  const recent = db.prepare('SELECT * FROM diagnostic_runs ORDER BY ROWID DESC LIMIT 40');
  const claim = db.prepare("UPDATE diagnostic_runs SET state = 'running' WHERE id = ? AND state = 'proposed'");
  const cancelProposal = db.prepare(`UPDATE diagnostic_runs SET state = 'cancelled' WHERE id = ? AND session_id = ?
    AND instance_id = ? AND state = 'proposed'`);
  const finish = db.prepare('UPDATE diagnostic_runs SET state = ?, exit_code = ?, duration_ms = ?, truncated = ? WHERE id = ?');
  const pending = db.prepare(`SELECT count(*) AS count FROM diagnostic_runs WHERE session_id = ? AND instance_id = ?
    AND state = 'proposed' AND created_at > ?`);
  const cwd = () => path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

  async function binding() {
    const selected = projects.activeProject();
    if (!selected) throw new ProjectError(409, 'Select an active project before proposing a diagnostic.');
    return projects.inspect(selected.id, async record => {
      if (await projectAvailability(record) !== 'available') throw new ProjectError(409, 'The active project is unavailable.');
      return {id: record.id, root: record.root, device: record.root_device, inode: record.root_inode};
    });
  }

  function publicRow(row, session) {
    const proposal = JSON.parse(row.proposal);
    delete proposal.workerHash;
    const authorized = row.session_id === session.id && row.instance_id === instance;
    let state = row.state;
    if (state === 'running' && (row.instance_id !== instance || !active.has(row.id))) state = 'unconfirmed';
    if (state === 'proposed' && (!authorized || proposal.expiresAt <= now())) state = 'expired';
    return {id: row.id, ...proposal, state, createdAt: row.created_at, exitCode: row.exit_code,
      durationMs: row.duration_ms, truncated: Boolean(row.truncated),
      approvalDigest: state === 'proposed' ? row.digest : null, canCancel: authorized && state === 'running'};
  }

  return {
    async list(session) {
      return {available: Boolean(await verify(config)), operations: diagnosticOperationIds.map(operation =>
        ({operation, ...catalog[operation]})), history: recent.all().map(row => publicRow(row, session))};
    },
    async propose(input, currentSession, expectedProjectId) {
      const operation = validateProposal(input);
      const session = currentSession();
      if (!session) throw new ProjectError(401, 'Administrator session expired.');
      if (!await verify(config)) throw new ProjectError(503, 'The verified Windows diagnostic worker is unavailable.');
      const project = await binding();
      if (expectedProjectId !== undefined && project.id !== expectedProjectId) {
        throw new ProjectError(409, 'The active project changed before the diagnostic proposal.');
      }
      if (!same(currentSession(), session)) throw new ProjectError(401, 'Administrator session changed.');
      if (pending.get(session.id, instance, now() - 120000).count >= 12) {
        throw new ProjectError(429, 'Wait for pending diagnostic proposals to expire or approve one.');
      }
      const proposal = {
        operation, args: {}, ...catalog[operation], project, cwd: cwd(), timeoutMs,
        expiresAt: Math.min(now() + 120000, session.expiresAt), sessionExpiresAt: session.expiresAt,
        workerHash: config.diagnosticWorkerHash, permission: 'read-only diagnostic', approvalRequired: true,
        network: 'No network operation', outputSharing: 'Local only',
      };
      const id = randomUUID();
      const digest = hash({id, session: session.id, instance, proposal});
      add.run(id, session.id, instance, JSON.stringify(proposal), digest, now());
      audit('diagnostic-proposed', id, {operation, projectId: project.id});
      return publicRow(get.get(id), session);
    },
    async approve(id, input, currentSession) {
      const session = currentSession();
      const row = get.get(id);
      if (!session || !row || row.instance_id !== instance || row.session_id !== session.id ||
          row.state !== 'proposed' || !plain(input) || Object.keys(input).length !== 1 || input.digest !== row.digest) {
        throw new ProjectError(409, 'Diagnostic approval is invalid. Request a fresh proposal.');
      }
      const proposal = JSON.parse(row.proposal);
      const operation = validateProposal({operation: proposal.operation, args: proposal.args});
      const sessionActive = () => {
        try { return same(currentSession(), session) && now() < session.expiresAt; }
        catch { return false; }
      };
      async function canStart() {
        return proposal.expiresAt > now() && sessionActive() &&
          proposal.sessionExpiresAt === session.expiresAt &&
          proposal.workerHash === config.diagnosticWorkerHash && proposal.cwd === cwd() &&
          proposal.timeoutMs === timeoutMs && proposal.command === catalog[operation].command &&
          proposal.effects === catalog[operation].effects && row.digest === hash({id, session: session.id, instance, proposal}) &&
          same(proposal.project, await binding()) && proposal.expiresAt > now() && sessionActive();
      }
      const binary = await verify(config);
      if (!binary) throw new ProjectError(503, 'The verified Windows diagnostic worker is unavailable.');
      if (!await canStart()) throw new ProjectError(409, 'Diagnostic approval expired or its scope changed.');
      if (active.size) throw new ProjectError(409, 'Another diagnostic is already running.');
      if (!claim.run(id).changes) throw new ProjectError(409, 'This diagnostic approval was already used.');
      const cancel = new AbortController();
      active.set(id, {cancel, sessionId: session.id});
      try {
        audit('diagnostic-approved', id, {operation, projectId: proposal.project.id});
        const result = await launch(binary, operation, timeoutMs, proposal.expiresAt, {
          signal: cancel.signal, canStart, sessionActive,
        });
        finish.run(result.state, result.exitCode, result.durationMs, result.truncated ? 1 : 0, id);
        audit('diagnostic-finished', id, {operation, state: result.state, exitCode: result.exitCode, durationMs: result.durationMs});
        if (!sessionActive()) throw new ProjectError(401, 'Administrator session expired.');
        return result;
      } finally {
        active.delete(id);
      }
    },
    cancel(id, session) {
      const running = active.get(id);
      if (!running && cancelProposal.run(id, session.id, instance).changes) {
        audit('diagnostic-proposal-cancelled', id);
        return;
      }
      if (!running || running.sessionId !== session.id) throw new ProjectError(409, 'This diagnostic is not running in your session.');
      running.cancel.abort();
      audit('diagnostic-cancellation-requested', id);
    },
  };
}

export function diagnosticRoutes(service, auth) {
  const router = express.Router();
  const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(error => {
    if (error instanceof ProjectError) res.status(error.status).json({error: error.message});
    else next(error);
  });
  const session = req => {
    const binding = auth.sessionBinding(req);
    if (!binding) throw new ProjectError(401, 'Administrator session expired.');
    return binding;
  };
  router.get('/', route(async (req, res) => res.json(await service.list(session(req)))));
  router.post('/proposals', route(async (req, res) =>
    res.status(201).json(await service.propose(req.body, () => auth.sessionBinding(req)))));
  router.post('/:id/approve', route(async (req, res) =>
    res.json(await service.approve(req.params.id, req.body, () => auth.sessionBinding(req)))));
  router.post('/:id/cancel', route((req, res) => {
    service.cancel(req.params.id, session(req));
    res.sendStatus(202);
  }));
  return router;
}
