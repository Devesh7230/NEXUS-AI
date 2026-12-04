const endpoint = (id, action, query) => `projects/${id}/${action}?${new URLSearchParams(query)}`;

const availability = {
  available: 'Available',
  missing: 'Missing',
  inaccessible: 'Inaccessible',
  changed: 'Directory changed',
};

export function projectsPage(panel, data, controls, refresh, activeContext) {
  const {element, button, field, submitForm, api, status} = controls;
  const active = data.projects.find(project => project.id === data.activeId);
  activeContext(active ?? null);
  const manage = element('section');
  manage.append(element('h3', 'Registered projects'));
  panel.append(manage);

  function edit(project) {
    manage.querySelector('form')?.remove();
    const form = element('form');
    form.append(element('h4', project ? 'Rename project' : 'Add project'));
    const name = field(form, 'name', 'Project name', 'text', {required: '', maxlength: '120'});
    name.value = project?.name ?? '';
    const root = project ? null : field(form, 'root', 'Absolute folder path', 'text',
      {required: '', placeholder: 'C:\\Work\\MyProject', maxlength: '4096', spellcheck: 'false'});
    if (root) form.append(element('p', 'Paste a path from Windows File Explorer. NEXUS AI validates the folder on this computer.'));
    manage.append(form);
    submitForm(form, project ? 'Save name' : 'Register project', async () => {
      const body = root ? {name: name.value, root: root.value.trim()} : {name: name.value};
      await api(project ? `projects/${project.id}` : 'projects', project ? 'PUT' : 'POST', body);
      await refresh();
      status.textContent = project ? 'Project renamed.' : 'Project registered.';
    });
  }

  const actions = element('div', '', {class: 'project-actions'});
  actions.append(button('Add project', () => edit()), button('Refresh', refresh));
  manage.append(actions);
  if (!data.projects.length) manage.append(element('p', 'No projects registered.'));
  for (const project of data.projects) {
    const entry = element('article', '', {class: 'project-entry'});
    const state = project.active ? `Active · ${availability[project.availability]}` : availability[project.availability];
    entry.append(element('strong', project.name), element('p', project.root),
      element('p', `${state} · Registered ${new Date(project.registeredAt).toLocaleString()}`));
    const controlsRow = element('div', '', {class: 'project-actions'});
    if (!project.active && project.availability === 'available') {
      controlsRow.append(button('Select', async () => {
        await api(`projects/${project.id}/active`, 'PUT');
        await refresh();
        status.textContent = 'Active project updated.';
      }));
    }
    controlsRow.append(button('Rename', () => edit(project)), button('Remove registration', async () => {
      if (!confirm(`Remove the registration for ${project.name}? The folder and its files will stay on disk.`)) return;
      await api(`projects/${project.id}`, 'DELETE', {confirm: true});
      await refresh();
      status.textContent = 'Registration removed.';
    }));
    entry.append(controlsRow);
    manage.append(entry);
  }

  if (!active) {
    panel.append(element('p', 'Select a registered project to browse its files.'));
    return;
  }
  if (active.availability !== 'available') {
    panel.append(element('p', 'The active directory is unavailable. Restore it or select an available project.'));
    return;
  }
  browse(panel, active, controls);
}

function browse(panel, project, controls) {
  const {element, button, field, submitForm, api} = controls;
  const section = element('section', '', {class: 'monitor-section'});
  section.append(element('h3', `Explore ${project.name}`));
  panel.append(section);
  const git = element('section', '', {'aria-live': 'polite'});
  section.append(button('Inspect Git', async () => {
    git.replaceChildren(element('p', 'Inspecting Git snapshot…'));
    try {
      const result = await api(`projects/${project.id}/git`);
      const head = result.branch ?? `Detached HEAD (${result.commit.slice(0, 12)})`;
      const summary = (label, delta) =>
        `${label} · ${delta.files} files · +${delta.added} / −${delta.deleted} lines · ${delta.binary} binary`;
      git.replaceChildren(element('h4', head),
        element('p', summary('Staged', result.staged)), element('p', summary('Unstaged', result.unstaged)));
      if (result.changes.length) {
        const list = element('ul');
        const names = {M: 'modified', A: 'added', D: 'deleted', T: 'type changed', U: 'unmerged'};
        for (const {path, index, worktree} of result.changes) {
          const states = index === '?' ? 'Untracked'
            : [index !== ' ' && `staged ${names[index] ?? index}`, worktree !== ' ' && `unstaged ${names[worktree] ?? worktree}`]
              .filter(Boolean).join(', ');
          list.append(element('li', `${path} · ${states}`));
        }
        git.append(list);
      } else git.append(element('p', 'No changes in the inspected files.'));
      if (result.omitted || result.limited) git.append(element('p', 'Some files were excluded, unavailable, or beyond inspection limits.'));
    } catch (error) {
      git.replaceChildren(element('p', error.message));
      throw error;
    }
  }), git);
  const searchForm = element('form');
  const query = field(searchForm, 'q', 'Search files', 'search', {required: '', maxlength: '120'});
  const contents = field(searchForm, 'contents', 'Include text contents', 'checkbox');
  section.append(searchForm);
  const matches = element('div', '', {'aria-live': 'polite'});
  section.append(matches);
  const layout = element('div', '', {class: 'project-browser'});
  const tree = element('div', '', {class: 'project-tree'});
  const preview = element('section', '', {'aria-live': 'polite'});
  layout.append(tree, preview);
  section.append(layout);
  let previewVersion = 0;

  async function showFile(relative) {
    const version = ++previewVersion;
    preview.replaceChildren(element('p', 'Loading file…'));
    try {
      const result = await api(endpoint(project.id, 'file', {path: relative}));
      if (version !== previewVersion) return;
      preview.replaceChildren(element('h4', result.path), element('p', result.encoding.toUpperCase()),
        element('pre', result.content, {class: 'project-preview', tabindex: '0'}));
    } catch (error) {
      if (version !== previewVersion) return;
      preview.replaceChildren(element('h4', relative), element('p', error.message));
      if (error.status === 401) throw error;
    }
  }

  async function showDirectory(container, relative) {
    container.replaceChildren(element('p', 'Loading folder…'));
    try {
      const directory = await api(endpoint(project.id, 'directory', {path: relative}));
      const list = element('ul');
      for (const entry of directory.entries) {
        const item = element('li');
        if (entry.kind === 'directory') {
          const detail = element('details');
          const branch = element('div');
          detail.append(element('summary', entry.name + '/'), branch);
          let loaded = false;
          detail.addEventListener('toggle', async () => {
            if (!detail.open || loaded) return;
            loaded = true;
            loaded = await showDirectory(branch, entry.path);
          });
          item.append(detail);
        } else {
          const type = entry.extension ? ` (${entry.extension})` : '';
          item.append(button(entry.name + type, () => showFile(entry.path)));
        }
        list.append(item);
      }
      container.replaceChildren(directory.entries.length ? list : element('p', 'No accessible entries.'));
      if (directory.truncated) container.append(element('p', 'Directory listing reached the entry limit.'));
      return true;
    } catch (error) {
      container.replaceChildren(element('p', error.message));
      return false;
    }
  }

  submitForm(searchForm, 'Search', async () => {
    matches.replaceChildren(element('p', 'Searching…'));
    try {
      const result = await api(endpoint(project.id, 'search', {q: query.value, contents: contents.checked ? '1' : '0'}));
      const list = element('ul');
      for (const hit of result.results) {
        const row = element('li');
        row.append(button(hit.path, () => showFile(hit.path)));
        if (hit.match) row.append(element('p', `Line ${hit.match.line} · ${hit.match.text}`));
        list.append(row);
      }
      matches.replaceChildren(result.results.length ? list : element('p', 'No matches found.'));
      if (result.truncated || result.skipped) {
        matches.append(element('p', 'Search was limited or skipped files that could not be searched safely.'));
      }
    } catch (error) {
      matches.replaceChildren(element('p', error.message));
      throw error;
    }
  }, false);
  preview.append(element('p', 'Select a file to preview its text.'));
  void showDirectory(tree, '');
}
