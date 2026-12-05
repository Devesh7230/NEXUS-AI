import express from 'express';
import {sendChat} from './chat.mjs';
import {projectInspection} from './project-inspection.mjs';
import {ProjectError, projectAvailability} from './project-files.mjs';

const pageSize = 100;

export function conversationStore(db) {
  const all = db.prepare('SELECT id, title FROM conversations ORDER BY updated_at DESC, id DESC');
  const get = db.prepare('SELECT id, title FROM conversations WHERE id = ?');
  const current = db.prepare('SELECT conversation_id AS id FROM conversation_selection WHERE id = 1');
  const select = db.prepare(`INSERT INTO conversation_selection VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET conversation_id = excluded.conversation_id`);
  const create = db.prepare('INSERT INTO conversations DEFAULT VALUES');
  const project = db.prepare('SELECT project_id AS id FROM conversation_projects WHERE conversation_id = ?');
  const bindProject = db.prepare(`INSERT INTO conversation_projects (conversation_id, project_id) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET project_id = excluded.project_id`);
  const page = db.prepare(`SELECT id, mode, prompt, reply, status FROM conversation_turns
    WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?`);
  const context = db.prepare(`SELECT prompt, reply FROM conversation_turns WHERE conversation_id = ?
    AND mode = 'chat' AND status = 'complete' ORDER BY id DESC LIMIT 20`);
  const projectContext = db.prepare(`SELECT turns.prompt, turns.reply FROM conversation_turns AS turns
    JOIN conversation_project_turns AS scoped ON scoped.turn_id = turns.id
    WHERE turns.conversation_id = ? AND scoped.project_id = ? AND scoped.policy_revision = ? AND turns.status = 'complete'
    ORDER BY turns.id DESC LIMIT 20`);
  const scopeTurn = db.prepare('INSERT INTO conversation_project_turns (turn_id, project_id, policy_revision) VALUES (?, ?, ?)');
  const start = db.prepare(`INSERT INTO conversation_turns (conversation_id, mode, prompt, status)
    VALUES (?, ?, ?, 'pending')`);
  const finish = db.prepare('UPDATE conversation_turns SET reply = ?, status = ? WHERE id = ?');
  const touch = db.prepare(`UPDATE conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    title = CASE WHEN title = 'New conversation' THEN ? ELSE title END WHERE id = ?`);
  const encoder = new TextEncoder();

  function requireConversation(id) {
    if (!Number.isSafeInteger(id) || id < 1 || !get.get(id)) throw new ProjectError(404, 'Conversation not found.');
  }

  return {
    list() { return {conversations: all.all(), activeId: current.get()?.id ?? null}; },
    create() {
      db.exec('BEGIN IMMEDIATE');
      try {
        const id = create.run().lastInsertRowid;
        select.run(id);
        db.exec('COMMIT');
        return {id, title: 'New conversation'};
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    select(id) {
      requireConversation(id);
      select.run(id);
    },
    projectId(id) {
      requireConversation(id);
      return project.get(id)?.id ?? null;
    },
    bindProject(id, projectId) {
      requireConversation(id);
      if (current.get()?.id !== id) throw new ProjectError(409, 'The active chat changed. Select the folder again in this chat.');
      bindProject.run(id, projectId);
    },
    page(id, before = Number.MAX_SAFE_INTEGER) {
      requireConversation(id);
      if (!Number.isSafeInteger(before) || before < 1) throw new ProjectError(400, 'Invalid history cursor.');
      const items = page.all(id, before, pageSize + 1);
      const more = items.length > pageSize;
      if (more) items.pop();
      items.reverse();
      return {turns: items, previous: more ? items[0].id : null};
    },
    begin(id, prompt, mode, projectId = null, policyRevision = 0) {
      requireConversation(id);
      const messages = [{role: 'user', content: prompt}];
      const prior = projectId !== null ? projectContext.all(id, projectId, policyRevision) : mode === 'chat' ? context.all(id) : [];
      for (const turn of prior) {
        const candidate = [{role: 'user', content: turn.prompt}, {role: 'assistant', content: turn.reply}];
        if (encoder.encode(JSON.stringify([...candidate, ...messages])).length > 240 * 1024) break;
        messages.unshift(...candidate);
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const turn = start.run(id, mode, prompt);
        if (projectId !== null) scopeTurn.run(turn.lastInsertRowid, projectId, policyRevision);
        touch.run(prompt.replace(/\s+/g, ' ').slice(0, 65), id);
        db.exec('COMMIT');
        return {messages, save: (reply, status) => finish.run(reply, status, turn.lastInsertRowid)};
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function conversationRoutes(db, projects, chatAdapter) {
  const router = express.Router();
  const saved = conversationStore(db);
  const id = req => Number(req.params.id);
  const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(error => {
    if (error instanceof ProjectError) res.status(error.status).json({error: error.message});
    else next(error);
  });

  router.get('/', (_req, res) => res.json(saved.list()));
  router.post('/', route((_req, res) => res.status(201).json(saved.create())));
  router.put('/:id/active', route((req, res) => {
    saved.select(id(req));
    res.sendStatus(204);
  }));
  router.get('/:id/turns', route((req, res) => {
    const page = saved.page(id(req), req.query.before === undefined ? undefined : Number(req.query.before));
    const projectId = saved.projectId(id(req));
    res.json({...page, project: projectId === null ? null : projects.registeredProject(projectId)});
  }));
  router.put('/:id/project', route(async (req, res) => {
    const {projectId} = req.body ?? {};
    const session = res.locals.chatSession?.();
    if (!session) throw new ProjectError(401, 'Sign in as administrator to link a project.');
    const availability = await projects.inspectRegistered(projectId, projectAvailability);
    if (availability !== 'available') throw new ProjectError(409, 'The project directory is unavailable.');
    if (res.locals.chatSession()?.id !== session.id) throw new ProjectError(401, 'The administrator session changed.');
    saved.bindProject(id(req), projectId);
    res.json({project: projects.registeredProject(projectId)});
  }));

  function turn(mode) {
    return route(async (req, res) => {
      const {text, authorizeProjectInspection, authorizeFileProposal, projectId} = req.body ?? {};
      if (typeof text !== 'string' || !text.trim() || text.length > 16000) {
        throw new ProjectError(400, 'Enter a message between 1 and 16,000 characters.');
      }
      const chatId = id(req);
      const boundId = saved.projectId(chatId);
      const explicitInspection = mode === 'inspection';
      if (explicitInspection) {
        if (authorizeProjectInspection !== true) throw new ProjectError(403, 'Authorize project inspection for this turn.');
      } else if (projectId !== undefined && projectId !== boundId) {
        throw new ProjectError(409, 'The project for this chat changed. Review the selected folder and send again.');
      }
      let adapter;
      let policyRevision = 0;
      if (explicitInspection || boundId !== null) {
        const scope = boundId === null ? projects : {
          activeProject: () => saved.projectId(chatId) === boundId ? projects.registeredProject(boundId) : null,
          async inspect(projectId, action) {
            if (projectId !== this.activeProject()?.id) throw new ProjectError(409, 'The project for this chat changed.');
            const result = await projects.inspectRegistered(projectId, action);
            if (projectId !== this.activeProject()?.id) throw new ProjectError(409, 'The project for this chat changed.');
            return result;
          },
        };
        const project = scope.activeProject();
        if (!project) throw new ProjectError(409, 'Select a project before starting an inspection.');
        if (explicitInspection && projectId !== undefined && projectId !== project.id) {
          throw new ProjectError(409, 'The active project changed. Authorize inspection of the newly selected project.');
        }
        const availability = await scope.inspect(project.id, projectAvailability);
        if (availability !== 'available') throw new ProjectError(409, 'The active project is unavailable.');
        const policy = projects.policy(project.id);
        const session = res.locals.chatSession();
        if (!session) throw new ProjectError(401, 'Administrator session expired.');
        policyRevision = policy.revision;
        const authorized = () => res.locals.chatSession()?.id === session.id &&
          scope.activeProject()?.id === project.id && projects.policy(project.id).revision === policy.revision;
        const proposalScope = boundId === null ? undefined : {chatId, scope};
        const canDraft = policy.fileReads &&
          ((explicitInspection && authorizeFileProposal === true) || (boundId !== null && policy.fileDrafts));
        adapter = projectInspection(chatAdapter(), scope, project,
          explicitInspection ? res.locals.proposeDiagnostic : undefined,
          canDraft ? (input, projectId) => res.locals.proposeFile(input, projectId, proposalScope) : undefined,
          {requireEvidence: explicitInspection,
            policy: boundId === null ? {...policy, gitSummary: false} : policy, authorized});
      } else {
        adapter = chatAdapter();
      }
      const {messages, save} = saved.begin(id(req), text.trim(),
        explicitInspection || boundId !== null ? 'inspection' : 'chat', boundId, policyRevision);
      await sendChat(adapter, messages, res, save);
    });
  }
  router.post('/:id/chat', turn('chat'));
  router.post('/:id/inspect', turn('inspection'));
  return router;
}
