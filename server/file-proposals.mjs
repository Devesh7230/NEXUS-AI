import express from 'express';
import {createHash, randomUUID} from 'node:crypto';
import {fileProposalSnapshot, ProjectError} from './project-files.mjs';
import {createProjectFile, supportsProjectFileCreate} from './project-file-create.mjs';

const maxBytes = 16 * 1024;
const lifetime = 5 * 60 * 1000;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digestOf = (id, owner, proposal) => sha256(JSON.stringify([id, owner, proposal]));
const conflict = () => new ProjectError(409, 'This proposal is stale or has already been reviewed. Request a new proposal.');

function describe(bytes) {
  let content;
  try { content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
  catch { throw new ProjectError(415, 'File proposals support UTF-8 text only.'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(content) || /\r(?!\n)/.test(content)) {
    throw new ProjectError(415, 'The file contains unsupported control characters or line endings.');
  }
  const bom = content.startsWith('\uFEFF');
  if (bom) content = content.slice(1);
  const crlf = content.includes('\r\n');
  const lf = /(?<!\r)\n/.test(content);
  return {content, encoding: bom ? 'UTF-8 with BOM' : 'UTF-8',
    lineEndings: crlf && lf ? 'Mixed LF and CRLF' : crlf ? 'CRLF' : lf ? 'LF' : 'None',
    finalNewline: content.endsWith('\n')};
}

function diff(before, after) {
  const lines = text => text?.content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const oldLines = lines(before);
  const newLines = lines(after);
  let start = 0;
  while (start < Math.min(oldLines.length, newLines.length) && oldLines[start] === newLines[start]) start++;
  let end = 0;
  while (end < Math.min(oldLines.length, newLines.length) - start &&
      oldLines.at(-1 - end) === newLines.at(-1 - end)) end++;
  const format = (line, prefix) => {
    const ending = line.endsWith('\r\n') ? 'CRLF' : line.endsWith('\n') ? 'LF' : 'no newline';
    return `${prefix} ${line.replace(/\r?\n$/, '')}  [${ending}]`;
  };
  return [
    ...oldLines.slice(Math.max(0, start - 3), start).map(line => format(line, ' ')),
    ...oldLines.slice(start, oldLines.length - end).map(line => format(line, '-')),
    ...newLines.slice(start, newLines.length - end).map(line => format(line, '+')),
    ...newLines.slice(newLines.length - end, newLines.length - end + Math.min(end, 3)).map(line => format(line, ' ')),
  ].join('\n');
}

export function fileProposalService(projects, audit, now = Date.now, stagingRoot) {
  const pending = new Map();
  const instance = randomUUID();
  function remove(id) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }
  const prune = () => {
    for (const [id, entry] of pending) {
      if (entry.expiresAt <= now()) remove(id);
    }
  };
  function scopeBinding(projectId, chat) {
    const policy = projects.policy(projectId);
    if (!policy.fileReads || (chat?.scope ?? projects).activeProject()?.id !== projectId) throw conflict();
    return {projectId, selection: chat ? null : projects.selectionVersion(), chatId: chat?.chatId ?? null,
      policyRevision: policy.revision};
  }
  async function snapshot(projectId, path, operation, chat) {
    const scope = scopeBinding(projectId, chat);
    const {ancestors, file, bytes} = await (chat?.scope ?? projects).inspect(projectId,
      project => fileProposalSnapshot(project, path, operation, maxBytes));
    if (JSON.stringify(scope) !== JSON.stringify(scopeBinding(projectId, chat))) throw conflict();
    return {binding: {...scope, ancestors, file, beforeHash: bytes === null ? null : sha256(bytes)}, bytes};
  }
  function publicEntry(entry) {
    const {proposal, id, digest, expiresAt} = entry;
    const {content: _before, ...before} = proposal.before ?? {};
    const {content: _after, ...after} = proposal.after;
    return {id, digest, expiresAt, project: proposal.project, path: proposal.path, operation: proposal.operation,
      canCreate: proposal.purpose === 'create-file', before: proposal.before ? before : null, after,
      diff: diff(proposal.before, proposal.after)};
  }
  return {
    async propose(input, projectId, currentSession, chat) {
      const owner = currentSession();
      if (!owner) throw new ProjectError(401, 'Administrator session expired.');
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
          !['create', 'modify'].includes(input.operation) || typeof input.path !== 'string' ||
          /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input.path) || !input.path.isWellFormed() ||
          typeof input.content !== 'string' || !input.content.isWellFormed() ||
          Buffer.byteLength(input.content) > maxBytes) {
        throw new ProjectError(400, 'Provide an operation, relative path and up to 16 KiB of UTF-8 text.');
      }
      const project = (chat?.scope ?? projects).activeProject();
      if (!project || project.id !== projectId) throw conflict();
      const {path, operation} = input;
      const postimage = Buffer.from(input.content);
      const after = describe(postimage);
      const {binding, bytes} = await snapshot(projectId, path, operation, chat);
      const before = bytes === null ? null : describe(bytes);
      if (bytes?.equals(postimage)) throw new ProjectError(409, 'The proposed content matches the existing file.');
      prune();
      if (currentSession()?.id !== owner.id || now() >= owner.expiresAt) throw conflict();
      if (pending.size >= 20 || [...pending.values()].filter(entry => entry.owner === owner.id).length >= 5) {
        throw new ProjectError(429, 'Review a pending file proposal or wait for it to expire.');
      }
      const id = randomUUID();
      const expiresAt = Math.min(owner.expiresAt, now() + lifetime);
      const canCreate = supportsProjectFileCreate && !!stagingRoot && operation === 'create' && /\.txt$/i.test(path) &&
        path.length < 2048 && project.root.length < 2048 &&
        project.root.slice(0, 3).toLowerCase() === stagingRoot.slice(0, 3).toLowerCase();
      const proposal = Object.freeze({version: 1, purpose: canCreate ? 'create-file' : 'review-only', instance, expiresAt,
        project: Object.freeze(project), path, operation, binding: Object.freeze({...binding,
          ancestors: Object.freeze(binding.ancestors)}), before: before && Object.freeze(before),
        after: Object.freeze(after), postimage: input.content, afterHash: sha256(postimage)});
      const digest = digestOf(id, owner.id, proposal);
      audit('file-proposal-created', id, {projectId, path, operation, digest, purpose: proposal.purpose});
      const timer = setTimeout(() => pending.delete(id), Math.max(0, expiresAt - now()));
      timer.unref();
      pending.set(id, Object.freeze({id, owner: owner.id, proposal, digest, expiresAt, timer, chat}));
      return id;
    },
    list(session) {
      prune();
      return [...pending.values()].filter(entry => {
        if (entry.owner !== session?.id) return false;
        const {binding} = entry.proposal;
        try {
          const scope = scopeBinding(binding.projectId, entry.chat);
          return scope.selection === binding.selection && scope.policyRevision === binding.policyRevision;
        } catch (error) {
          if (error instanceof ProjectError) return false;
          throw error;
        }
      }).map(publicEntry);
    },
    async review(id, input, currentSession) {
      prune();
      const entry = pending.get(id);
      const owner = currentSession();
      if (!entry || entry.owner !== owner?.id || !input || Object.keys(input).length !== 2 ||
          !['approve', 'reject', 'create'].includes(input.decision) || input.digest !== entry.digest ||
          digestOf(id, entry.owner, entry.proposal) !== entry.digest) throw conflict();
      if (input.decision === 'create' && entry.proposal.purpose !== 'create-file') {
        throw new ProjectError(409, 'This proposal is review-only. Creation requires a new .txt file on the NEXUS data volume.');
      }
      const {project, path, operation, binding} = entry.proposal;
      const details = {projectId: project.id, path, operation, digest: entry.digest};
      const stillPending = () => pending.get(id) === entry && now() < entry.expiresAt && currentSession()?.id === owner.id;
      let current;
      try { current = await snapshot(project.id, path, operation, entry.chat); }
      catch (error) {
        if (!(error instanceof ProjectError)) throw error;
      }
      if (!stillPending()) throw conflict();
      if (!current || JSON.stringify(current.binding) !== JSON.stringify(binding)) {
        audit('file-proposal-stale', id, details);
        remove(id);
        throw conflict();
      }
      if (input.decision === 'create') {
        const proposal = entry.proposal;
        remove(id);
        const stillAuthorized = () => now() < proposal.expiresAt && currentSession()?.id === owner.id;
        let result;
        try {
          result = await createProjectFile(proposal, stagingRoot, async phase => {
            if (!stillAuthorized()) return false;
            const checked = await snapshot(project.id, path, operation, entry.chat);
            if (!stillAuthorized() || JSON.stringify(checked.binding) !== JSON.stringify(binding)) return false;
            if (phase === 'staged') audit('file-create-authorized', id, details);
            return true;
          });
        } catch {
          result = 'unconfirmed';
        }
        audit('file-create-finished', id, {...details, result});
        if (result === 'created') return {state: 'created', path};
        if (result === 'unconfirmed') {
          throw new ProjectError(503, 'File creation could not be confirmed. Check the project before requesting another draft.');
        }
        throw new ProjectError(409, result === 'exists' ? 'A file already exists at this path. Nothing was overwritten.'
          : 'File creation was blocked because the destination or approval could not be verified.');
      }
      audit(input.decision === 'approve' ? 'file-proposal-approved' : 'file-proposal-rejected', id, details);
      remove(id);
    },
  };
}

export function fileProposalRoutes(service, auth) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', (req, res) => res.json({proposals: service.list(auth.sessionBinding(req))}));
  router.post('/:id/review', async (req, res, next) => {
    try {
      const result = await service.review(req.params.id, req.body, () => res.destroyed ? null : auth.sessionBinding(req));
      if (result) res.json(result);
      else res.sendStatus(204);
    } catch (error) {
      if (error instanceof ProjectError) return res.status(error.status).json({error: error.message});
      next(error);
    }
  });
  return router;
}
