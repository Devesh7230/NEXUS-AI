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
  const page = db.prepare(`SELECT id, mode, prompt, reply, status FROM conversation_turns
    WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?`);
  const context = db.prepare(`SELECT prompt, reply FROM conversation_turns WHERE conversation_id = ?
    AND mode = 'chat' AND status = 'complete' ORDER BY id DESC LIMIT 20`);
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
    page(id, before = Number.MAX_SAFE_INTEGER) {
      requireConversation(id);
      if (!Number.isSafeInteger(before) || before < 1) throw new ProjectError(400, 'Invalid history cursor.');
      const items = page.all(id, before, pageSize + 1);
      const more = items.length > pageSize;
      if (more) items.pop();
      items.reverse();
      return {turns: items, previous: more ? items[0].id : null};
    },
    begin(id, prompt, mode) {
      requireConversation(id);
      const messages = [{role: 'user', content: prompt}];
      if (mode === 'chat') {
        for (const turn of context.all(id)) {
          const candidate = [{role: 'user', content: turn.prompt}, {role: 'assistant', content: turn.reply}];
          if (encoder.encode(JSON.stringify([...candidate, ...messages])).length > 240 * 1024) break;
          messages.unshift(...candidate);
        }
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const turn = start.run(id, mode, prompt);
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
  router.get('/:id/turns', route((req, res) =>
    res.json(saved.page(id(req), req.query.before === undefined ? undefined : Number(req.query.before)))));

  function turn(mode) {
    return route(async (req, res) => {
      const {text, authorizeProjectInspection} = req.body ?? {};
      if (typeof text !== 'string' || !text.trim() || text.length > 16000) {
        throw new ProjectError(400, 'Enter a message between 1 and 16,000 characters.');
      }
      let adapter;
      if (mode === 'inspection') {
        if (authorizeProjectInspection !== true) throw new ProjectError(403, 'Authorize project inspection for this turn.');
        const project = projects.activeProject();
        if (!project) throw new ProjectError(409, 'Select a project before starting an inspection.');
        const availability = await projects.inspect(project.id, projectAvailability);
        if (availability !== 'available') throw new ProjectError(409, 'The active project is unavailable.');
        adapter = projectInspection(chatAdapter(), projects, project, res.locals.proposeDiagnostic);
      } else {
        adapter = chatAdapter();
      }
      const {messages, save} = saved.begin(id(req), text.trim(), mode);
      await sendChat(adapter, messages, res, save);
    });
  }
  router.post('/:id/chat', turn('chat'));
  router.post('/:id/inspect', turn('inspection'));
  return router;
}
