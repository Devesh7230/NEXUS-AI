import {createHash, randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import {chatHandler} from './chat.mjs';
import {ProjectError, registerRoot, rootKey} from './project-files.mjs';
import {pickProjectFolder} from './project-folder-picker.mjs';
import {withProjectInspection} from './project-inspection.mjs';

const memoryFields = {
  name: 'Name', work: 'Work', preferences: 'Preferences',
  personality: 'AI personality', prompt: 'Standing instructions',
};

export function mountSavedChats(api, db, adapter, signedIn, pickFolder = pickProjectFolder, verifyPassword, webSearch) {
  const active = new Set();
  let pickerOpen = false;
  const findChat = db.prepare('SELECT id FROM saved_chats WHERE id = ?');
  const options = db.prepare('SELECT title, pinned, locked FROM saved_chat_options WHERE chat_id = ?');
  const listTurns = db.prepare('SELECT id, prompt, reply FROM saved_chat_turns WHERE chat_id = ? AND id > ? ORDER BY id DESC LIMIT ?');
  const earlierTurns = db.prepare('SELECT prompt, reply FROM saved_chat_turns WHERE chat_id = ? AND id > ? AND id < ? ORDER BY id DESC LIMIT 20');
  const findTurn = db.prepare('SELECT id FROM saved_chat_turns WHERE chat_id = ? AND id = ?');
  const saveTurn = db.prepare('INSERT INTO saved_chat_turns (chat_id, prompt, reply) VALUES (?, ?, ?)');
  const updateTurn = db.prepare('UPDATE saved_chat_turns SET prompt = ?, reply = ? WHERE chat_id = ? AND id = ?');
  const removeLaterTurns = db.prepare('DELETE FROM saved_chat_turns WHERE chat_id = ? AND id > ?');
  const readProfile = db.prepare('SELECT profile FROM long_term_memory WHERE id = 1');
  const writeProfile = db.prepare(`INSERT INTO long_term_memory (id, profile) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET profile = excluded.profile`);
  const profile = () => JSON.parse(readProfile.get()?.profile ?? '{}');

  api.get('/api/admin/memory', (_req, res) => res.json(profile()));
  function saveMemory(req, res) {
    const partial = req.method === 'PATCH';
    const keys = partial ? Object.keys(req.body ?? {}) : Object.keys(memoryFields);
    if (!keys.length || keys.some(key => !Object.hasOwn(memoryFields, key))) {
      return res.status(400).json({error: 'Choose valid memory fields.'});
    }
    const memory = partial ? profile() : {};
    for (const key of keys) {
      const value = req.body?.[key];
      if (typeof value !== 'string' || value.length > 2000) {
        return res.status(400).json({error: 'Each memory field must have at most 2,000 characters.'});
      }
      memory[key] = value.trim();
    }
    writeProfile.run(JSON.stringify(memory));
    res.json(memory);
  }
  api.put('/api/admin/memory', saveMemory);
  api.patch('/api/admin/memory', saveMemory);

  const listChats = db.prepare(`
    SELECT c.id, COALESCE(o.title, substr(first.prompt, 1, 60), 'New chat') AS title,
      COALESCE(o.pinned, 0) AS pinned, COALESCE(o.locked, 0) AS locked, p.root
    FROM saved_chats c LEFT JOIN saved_chat_options o ON o.chat_id = c.id
    LEFT JOIN saved_chat_projects p ON p.chat_id = c.id
    JOIN saved_chat_turns first
      ON first.id = (SELECT min(id) FROM saved_chat_turns WHERE chat_id = c.id)
    ORDER BY c.created_at DESC, c.rowid DESC
  `);
  const createChat = db.prepare('INSERT INTO saved_chats (id, created_at) VALUES (?, ?)');
  api.get('/api/admin/chats', (_req, res) => res.json(listChats.all().map(({root, pinned, locked, ...chat}) => ({
    ...chat, pinned: Boolean(pinned), locked: Boolean(locked),
    project: root ? {name: basename(root), key: createHash('sha256').update(rootKey(root)).digest('hex')} : null,
  }))));
  api.post('/api/admin/chats', (_req, res) => {
    const id = randomUUID();
    createChat.run(id, Date.now());
    res.status(201).json({id, title: 'New chat'});
  });
  const saveOptions = db.prepare(`
    INSERT INTO saved_chat_options (chat_id, title, pinned, locked) VALUES (?, ?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, pinned = excluded.pinned, locked = excluded.locked
  `);
  const deleteChatRows = ['saved_chat_turns', 'saved_chat_projects', 'saved_chat_options', 'saved_chat_activity']
    .map(table => db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`));
  const deleteChat = db.prepare('DELETE FROM saved_chats WHERE id = ?');

  api.post('/api/admin/chats/:id/manage', (req, res) => {
    const {id} = req.params;
    const {action, title, password} = req.body ?? {};
    if (!findChat.get(id)) return res.status(404).json({error: 'Chat not found.'});
    if (active.has(id)) return res.status(409).json({error: 'Wait for the chat to finish its current operation.'});
    const current = options.get(id) ?? {title: null, pinned: 0, locked: 0};
    if (['unlock', 'delete'].includes(action) && current.locked) {
      const failure = verifyPassword(password);
      if (failure) return res.status(failure.status).json({error: failure.error});
    }
    switch (action) {
      case 'rename':
        if (typeof title !== 'string' || !title.trim() || title.length > 120) {
          return res.status(400).json({error: 'Enter a chat name of up to 120 characters.'});
        }
        current.title = title.trim();
        break;
      case 'pin': current.pinned = 1; break;
      case 'unpin': current.pinned = 0; break;
      case 'lock': current.locked = 1; break;
      case 'unlock': current.locked = 0; break;
      case 'delete':
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const remove of deleteChatRows) remove.run(id);
          deleteChat.run(id);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return res.json({deleted: true});
      default: return res.status(400).json({error: 'Unknown chat action.'});
    }
    saveOptions.run(id, current.title, current.pinned, current.locked);
    res.json({updated: true});
  });

  function requireUnlocked(req, res, next) {
    const {id} = req.params;
    if (!findChat.get(id)) return res.status(404).json({error: 'Chat not found.'});
    if (options.get(id)?.locked) return res.status(423).json({error: 'Unlock this chat to continue.'});
    next();
  }

  api.get('/api/admin/chats/:id', requireUnlocked, (req, res) => {
    res.json(listTurns.all(req.params.id, 0, -1).reverse());
  });

  const getProject = db.prepare('SELECT root, root_device, root_inode, after_turn FROM saved_chat_projects WHERE chat_id = ?');
  const beginActivity = db.prepare(`
    INSERT INTO saved_chat_activity (chat_id, tool, relative_path, status, created_at)
    VALUES (?, ?, ?, 'started', ?)
  `);
  const finishActivity = db.prepare('UPDATE saved_chat_activity SET status = ? WHERE id = ?');
  const activity = db.prepare(`
    SELECT id, tool, relative_path AS path, status, created_at AS createdAt FROM saved_chat_activity
    WHERE chat_id = ? AND id < ? ORDER BY id DESC LIMIT 51
  `);
  api.get('/api/admin/chats/:id/activity', requireUnlocked, (req, res) => {
    const {id} = req.params;
    if (!getProject.get(id)) return res.status(404).json({error: 'This chat has no attached project.'});
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isSafeInteger(before) || before <= 0) return res.status(400).json({error: 'Invalid activity page.'});
    const rows = activity.all(id, before);
    const entries = rows.slice(0, 50);
    res.json({entries, next: rows.length > 50 ? entries.at(-1).id : null});
  });
  const attachProject = db.prepare(`
    INSERT INTO saved_chat_projects (chat_id, root, root_device, root_inode, after_turn)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET root = excluded.root, root_device = excluded.root_device,
      root_inode = excluded.root_inode, after_turn = excluded.after_turn
  `);
  const lastTurn = db.prepare('SELECT max(id) AS id FROM saved_chat_turns WHERE chat_id = ?');
  const projectName = project => project ? basename(project.root) : null;

  api.get('/api/admin/chats/:id/project', requireUnlocked, (req, res) => {
    const {id} = req.params;
    res.json({name: projectName(getProject.get(id))});
  });
  api.post('/api/admin/chats/:id/project/pick', requireUnlocked, async (req, res) => {
    const {id} = req.params;
    if (active.has(id) || pickerOpen) return res.status(409).json({error: 'Wait for the current reply or folder picker to finish.'});
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    active.add(id);
    pickerOpen = true;
    try {
      const folder = await pickFolder(disconnected.signal);
      if (disconnected.signal.aborted) return;
      if (!signedIn(req)) return res.status(401).json({error: 'Sign in again to attach the project.'});
      if (folder === null) return res.json({name: projectName(getProject.get(id)), cancelled: true});
      const {root, device, inode} = await registerRoot(folder);
      if (disconnected.signal.aborted) return;
      if (!signedIn(req)) return res.status(401).json({error: 'Sign in again to attach the project.'});
      const previous = getProject.get(id);
      const sameFolder = previous && rootKey(previous.root) === rootKey(root) &&
        previous.root_device === device && previous.root_inode === inode;
      const after = previous && !sameFolder ? lastTurn.get(id).id ?? 0 : previous?.after_turn ?? 0;
      attachProject.run(id, root, device, inode, after);
      res.json({name: basename(root)});
    } catch (error) {
      if (disconnected.signal.aborted) return;
      res.status(error instanceof ProjectError ? error.status : 500).json({
        error: error instanceof ProjectError ? error.message : 'Could not attach the selected project.',
      });
    } finally {
      pickerOpen = false;
      active.delete(id);
    }
  });

  const stream = chatHandler(adapter, (req, res) => {
    const {id} = req.params;
    const {prompt, replaceTurnId} = req.body ?? {};
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000) {
      res.status(400).json({error: 'Enter a message of up to 16,000 characters.'});
      return;
    }
    const memory = profile();
    const project = getProject.get(id);
    const afterTurn = project?.after_turn ?? 0;
    if (replaceTurnId !== undefined) {
      if (!Number.isSafeInteger(replaceTurnId) || !findTurn.get(id, replaceTurnId)) {
        return void res.status(404).json({error: 'That message is no longer in this chat.'});
      }
      if (replaceTurnId <= afterTurn) {
        return void res.status(409).json({error: 'This message was sent before the current project was attached and cannot be replaced.'});
      }
    }
    const notes = Object.entries(memoryFields)
      .filter(([key]) => memory[key])
      .map(([key, label]) => `${label}: ${memory[key]}`);
    const messages = [{role: 'user', content: prompt}];
    let bytes = Buffer.byteLength(JSON.stringify(messages)) + Buffer.byteLength(notes.join('\n'));
    const context = replaceTurnId === undefined ? listTurns.all(id, afterTurn, 20) :
      earlierTurns.all(id, afterTurn, replaceTurnId);
    for (const turn of context) {
      const pair = [{role: 'user', content: turn.prompt}, {role: 'assistant', content: turn.reply}];
      bytes += Buffer.byteLength(JSON.stringify(pair));
      if (bytes > 240 * 1024) break;
      messages.unshift(...pair);
    }
    if (notes.length) messages.unshift({role: 'system', content: 'Use this saved profile when relevant.\n' + notes.join('\n')});
    return {
      messages,
      projectAttached: Boolean(project),
      adapter: project ? withProjectInspection(adapter, project, () => {
        const current = getProject.get(id);
        return signedIn(req) && current?.root === project.root &&
          current.root_device === project.root_device && current.root_inode === project.root_inode &&
          current.after_turn === project.after_turn;
      }, (tool, path) => {
        const entry = beginActivity.run(id, tool, path, Date.now()).lastInsertRowid;
        return status => finishActivity.run(status, entry);
      }) : adapter,
      save(reply) {
        if (replaceTurnId === undefined) return Number(saveTurn.run(id, prompt, reply).lastInsertRowid);
        db.exec('BEGIN IMMEDIATE');
        try {
          updateTurn.run(prompt, reply, id, replaceTurnId);
          removeLaterTurns.run(id, replaceTurnId);
          db.exec('COMMIT');
          return replaceTurnId;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    };
  }, webSearch);

  api.post('/api/admin/chats/:id/messages', requireUnlocked, async (req, res) => {
    const {id} = req.params;
    if (active.has(id)) return res.status(409).json({error: 'This chat already has a reply in progress.'});
    active.add(id);
    try {
      await stream(req, res);
    } finally {
      active.delete(id);
    }
  });
}
