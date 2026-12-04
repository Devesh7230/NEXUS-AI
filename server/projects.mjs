import express from 'express';
import {inspectProjectGit} from './project-git.mjs';
import {
  ProjectError, projectAvailability, registerRoot, rootKey,
  listProjectDirectory, readProjectFile, searchProject,
} from './project-files.mjs';

export function projectRegistry(db) {
  const all = db.prepare('SELECT * FROM projects ORDER BY id');
  const get = db.prepare('SELECT * FROM projects WHERE id = ?');
  const selection = db.prepare('SELECT project_id FROM project_selection WHERE id = 1');
  const activate = db.prepare(`INSERT INTO project_selection VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id`);
  const insert = db.prepare('INSERT OR IGNORE INTO projects (name, root, root_key, root_device, root_inode) VALUES (?, ?, ?, ?, ?)');
  const rename = db.prepare('UPDATE projects SET name = ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM projects WHERE id = ?');
  const updateStatus = db.prepare('UPDATE projects SET availability = ? WHERE id = ? AND availability <> ?');
  const selectedId = () => selection.get()?.project_id ?? null;

  function record(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new ProjectError(400, 'Invalid project identifier.');
    const project = get.get(id);
    if (!project) throw new ProjectError(404, 'Project registration not found.');
    return project;
  }

  function name(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 || /[\x00-\x1f]/.test(value)) {
      throw new ProjectError(400, 'Enter a project name from 1 to 120 characters.');
    }
    return value.trim();
  }

  async function refresh(project) {
    const availability = await projectAvailability(project);
    updateStatus.run(availability, project.id, availability);
    return {...project, availability};
  }

  function summary(project, activeId) {
    return {id: project.id, name: project.name, root: project.root, registeredAt: project.registered_at,
      availability: project.availability, active: project.id === activeId};
  }

  return {
    async list() {
      const projects = [];
      for (const project of all.all()) projects.push(await refresh(project));
      const id = selectedId();
      return {projects: projects.filter(project => get.get(project.id)).map(project => summary(project, id)), activeId: id};
    },
    activeProject() {
      const id = selectedId();
      if (id === null) return null;
      const project = get.get(id);
      return project ? {id, name: project.name, root: project.root} : null;
    },
    async add(input) {
      const title = name(input?.name);
      const directory = await registerRoot(input?.root);
      const result = insert.run(title, directory.root, rootKey(directory.root), directory.device, directory.inode);
      if (!result.changes) throw new ProjectError(409, 'This directory is already registered.');
      return summary(get.get(result.lastInsertRowid), selectedId());
    },
    rename(id, input) {
      record(id);
      rename.run(name(input?.name), id);
      return summary(get.get(id), selectedId());
    },
    async select(id) {
      const project = await refresh(record(id));
      if (project.availability !== 'available') throw new ProjectError(409, 'The project directory is currently unavailable.');
      record(id);
      activate.run(id);
      return summary(get.get(id), id);
    },
    remove(id) {
      record(id);
      remove.run(id);
    },
    async inspect(id, operation) {
      const project = record(id);
      if (selectedId() !== id) throw new ProjectError(409, 'Select this project before accessing its files.');
      const result = await operation(project);
      if (selectedId() !== id) throw new ProjectError(409, 'The active project changed. Refresh and try again.');
      return result;
    },
  };
}

export function projectRoutes(projects) {
  const router = express.Router();
  let gitInspectionRunning = false;
  const route = handler => (req, res, next) => {
    Promise.resolve().then(() => handler(req, res)).catch(error => {
      if (res.destroyed) return;
      if (error instanceof ProjectError) return res.status(error.status).json({error: error.message});
      next(error);
    });
  };
  const id = req => /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  router.get('/', route(async (_req, res) => res.json(await projects.list())));
  router.get('/active', route((_req, res) => res.json({project: projects.activeProject()})));
  router.post('/', route(async (req, res) => res.status(201).json({project: await projects.add(req.body)})));
  router.put('/:id', route((req, res) => res.json({project: projects.rename(id(req), req.body)})));
  router.put('/:id/active', route(async (req, res) => res.json({project: await projects.select(id(req))})));
  router.delete('/:id', route((req, res) => {
    if (req.body?.confirm !== true) throw new ProjectError(400, 'Confirm removal of this registration.');
    projects.remove(id(req));
    res.sendStatus(204);
  }));
  router.get('/:id/directory', route(async (req, res) =>
    res.json(await projects.inspect(id(req), project => listProjectDirectory(project, req.query.path)))));
  router.get('/:id/file', route(async (req, res) =>
    res.json(await projects.inspect(id(req), project => readProjectFile(project, req.query.path)))));
  router.get('/:id/git', route(async (req, res) => {
    if (gitInspectionRunning) throw new ProjectError(409, 'A Git inspection is already running.');
    const controller = new AbortController();
    const abort = () => controller.abort();
    gitInspectionRunning = true;
    res.once('close', abort);
    try {
      const result = await projects.inspect(id(req), project => inspectProjectGit(project, controller.signal));
      if (!res.destroyed) res.json(result);
    } finally {
      res.off('close', abort);
      gitInspectionRunning = false;
    }
  }));
  router.get('/:id/search', route(async (req, res) => {
    const disconnect = new AbortController();
    const abort = () => disconnect.abort();
    res.once('close', abort);
    try {
      const result = await projects.inspect(id(req), project =>
        searchProject(project, req.query.q, req.query.contents === '1', disconnect.signal));
      if (!res.destroyed) res.json(result);
    } finally {
      res.off('close', abort);
    }
  }));
  return router;
}
