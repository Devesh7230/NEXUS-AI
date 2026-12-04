import './settings.css';
import {usagePage, notificationsPage, monitoringForm} from './monitoring.js';
import {projectsPage} from './projects.js';
import {diagnosticsPanel} from './diagnostics.js';

const dialog = document.getElementById('settingsDialog');
const status = document.getElementById('settingsStatus');
const login = document.getElementById('settingsLogin');
const workspace = document.getElementById('settingsWorkspace');
const nav = document.getElementById('settingsNav');
const panel = document.getElementById('settingsPanel');
const sections = [
  'General', 'AI Models & Providers', 'Personalities', 'Memory Management', 'Tools & Automation',
  'Voice & Audio', 'Notifications & Monitoring', 'Server & Network', 'Security & Access', 'Activity & Audit History',
];
const descriptions = {
  General: 'Manage the application through the settings sections.',
  Personalities: 'Personality settings will be available when the personality manager is implemented.',
  'Memory Management': 'Memory settings will be available when memory management is implemented.',
  'Voice & Audio': 'Speech model slots are listed under AI Models & Providers.',
  'Server & Network': 'NEXUS AI runs on the local loopback interface. Administrator access requires a direct local connection.',
};
let setupRequired = false;
let selected = 'General';
let view = 'settings';
let renderVersion = 0;
let projectContextVersion = 0;

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function button(text, action) {
  const node = element('button', text, {type: 'button'});
  node.addEventListener('click', () => act(node, action));
  return node;
}

function field(form, name, labelText, type, attributes = {}) {
  const input = element('input', '', {name, type, ...attributes});
  const label = element('label', labelText);
  label.append(input);
  form.append(label);
  return input;
}

async function api(path, method = 'GET', body = {}) {
  const response = await fetch('/api/admin/' + path, method === 'GET' ? {} : {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function act(control, action) {
  control.disabled = true;
  status.textContent = '';
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && !workspace.hidden) showLogin(false);
    status.textContent = error.message;
  } finally {
    control.disabled = false;
  }
}

function showLogin(setup) {
  showActiveProject(null);
  window.dispatchEvent(new Event('chat:auth-changed'));
  renderVersion++;
  setupRequired = setup;
  workspace.hidden = true;
  panel.replaceChildren();
  login.hidden = false;
  login.reset();
  const password = login.elements.password;
  password.autocomplete = setup ? 'new-password' : 'current-password';
  password.minLength = setup ? 12 : 0;
  login.elements.confirmation.required = setup;
  document.getElementById('settingsConfirmLabel').hidden = !setup;
  document.getElementById('settingsLoginTitle').textContent = setup ? 'Set up the administrator' : 'Administrator sign-in';
  document.getElementById('settingsLoginSubmit').textContent = setup ? 'Create administrator' : 'Sign in';
  password.focus();
}

async function openSettings(page) {
  view = page;
  document.getElementById('settingsTitle').textContent =
    {settings: 'Settings', usage: 'Usage & Infrastructure', notifications: 'Notifications', projects: 'Projects'}[page];
  dialog.showModal();
  const session = await api('status');
  if (!dialog.open) return;
  if (!session.authenticated) return showLogin(session.setupRequired);
  await showWorkspace();
}

async function showWorkspace() {
  if (!dialog.open) return;
  window.dispatchEvent(new Event('chat:auth-changed'));
  login.reset();
  login.hidden = true;
  workspace.hidden = false;
  const separatePage = view !== 'settings';
  nav.hidden = separatePage;
  workspace.classList.toggle('settings-wide', separatePage);
  if (view !== 'projects') void refreshProjectContext();
  if (separatePage) await showAdminPage();
  else await showSection(selected);
}

const controls = {element, button, field, submitForm, api, status};

function showActiveProject(project) {
  projectContextVersion++;
  const context = document.getElementById('chatProjectContext');
  context.hidden = !project;
  context.textContent = project ? `Active project · ${project.name}` : '';
  context.title = project?.root ?? '';
}

async function refreshProjectContext() {
  const version = ++projectContextVersion;
  try {
    const {project} = await api('projects/active');
    if (version === projectContextVersion) showActiveProject(project);
  } catch {
    if (version === projectContextVersion) showActiveProject(null);
  }
}

async function showAdminPage() {
  const version = ++renderVersion;
  const page = view;
  const data = await api(page);
  if (version !== renderVersion) return;
  panel.setAttribute('aria-labelledby', 'settingsTitle');
  panel.replaceChildren();
  if (page === 'usage') usagePage(panel, data, controls, showAdminPage);
  else if (page === 'notifications') notificationsPage(panel, data.notifications, controls, showAdminPage);
  else projectsPage(panel, data, controls, showAdminPage, showActiveProject);
}

async function showSection(section) {
  selected = section;
  const version = ++renderVersion;
  for (const item of nav.children) {
    if (item.textContent === section) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  panel.replaceChildren(element('h3', section, {id: 'settingsPanelTitle'}));
  panel.setAttribute('aria-labelledby', 'settingsPanelTitle');
  if (section === 'Tools & Automation') {
    const data = await api('diagnostics');
    if (version === renderVersion) diagnosticsPanel(panel, data, controls, () => showSection(section));
  } else if (descriptions[section]) {
    panel.append(element('p', descriptions[section]));
  } else if (section === 'AI Models & Providers') {
    const data = await api('settings');
    if (version === renderVersion) showModels(data);
  } else if (section === 'Notifications & Monitoring') {
    const data = await api('monitoring');
    if (version === renderVersion) monitoringForm(panel, data, controls);
  } else if (section === 'Security & Access') {
    panel.append(element('p', 'Signed in as the local administrator. Sessions expire after eight hours.'));
    panel.append(button('Sign out', async () => {
      await api('logout', 'POST');
      showLogin(false);
    }));
  } else {
    const {events} = await api('audit');
    if (version !== renderVersion) return;
    const list = element('ul', '', {class: 'settings-audit'});
    for (const {occurredAt, action, target} of events) {
      list.append(element('li', `${new Date(occurredAt).toLocaleString()} · ${action.replaceAll('-', ' ')}${target ? ` · ${target}` : ''}`));
    }
    panel.append(events.length ? list : element('p', 'No activity recorded.'));
  }
}

function showModels({providers, specialistSlots}) {
  for (const provider of providers) {
    panel.append(element('h4', provider.name), element('p', provider.baseUrl));
    const credential = provider.credentialSource === 'encrypted' ? 'Encrypted credential configured'
      : provider.credentialSource === 'environment' ? 'Credential loaded from server environment' : 'No credential configured';
    panel.append(element('p', credential));
    for (const model of provider.models) {
      const row = element('div', '', {class: 'settings-model'});
      const label = model.primary ? 'Primary · Active' : model.active ? 'Active' : 'Inactive';
      row.append(element('strong', model.id), element('p', `${label} · ${model.maxTokens} max tokens · Reasoning ${model.enableThinking ? 'on' : 'off'}`));
      const actions = element('div', '', {class: 'settings-actions'});
      actions.append(button('Edit', () => editModel(model)), ...(model.primary ? [] : [
        button(model.active ? 'Deactivate' : 'Activate', async () => {
          await api('models/' + encodeURIComponent(model.id), 'PUT', {...model, active: !model.active});
          await showSection(selected);
        }),
        button('Delete', async () => {
          if (!confirm(`Delete the configuration for ${model.id}?`)) return;
          await api('models/' + encodeURIComponent(model.id), 'DELETE');
          await showSection(selected);
        }),
      ]));
      row.append(actions);
      panel.append(row);
    }
    panel.append(button('Add chat model', () => editModel()), button('Replace API key', () => editCredential(provider.id)));
  }
  const slots = element('ul');
  for (const {label} of specialistSlots) slots.append(element('li', `${label} · Unconfigured`));
  panel.append(element('h4', 'Specialist slots'), slots);
}

function editForm(title) {
  document.getElementById('settingsEditor')?.remove();
  const form = element('form', '', {id: 'settingsEditor'});
  form.append(element('h4', title));
  panel.append(form);
  return form;
}

function submitForm(form, label, run, editing = true) {
  const submit = element('button', label, {type: 'submit'});
  form.append(submit);
  if (editing) form.append(button('Cancel', () => form.remove()));
  form.addEventListener('submit', event => {
    event.preventDefault();
    act(submit, run);
  });
  if (editing) form.querySelector('input')?.focus();
}

function editModel(model) {
  const form = editForm(model ? 'Edit model configuration' : 'Add chat model configuration');
  const id = field(form, 'id', 'Model identifier', 'text', {required: '', maxlength: '200'});
  id.value = model?.id ?? '';
  id.readOnly = Boolean(model);
  const tokens = field(form, 'tokens', 'Max output tokens', 'number', {required: '', min: '1', max: '32768'});
  tokens.value = model?.maxTokens ?? 4096;
  const thinking = field(form, 'thinking', 'Enable reasoning', 'checkbox');
  thinking.checked = model?.enableThinking ?? true;
  const active = field(form, 'active', 'Active', 'checkbox');
  active.checked = model?.active ?? false;
  active.disabled = Boolean(model?.primary);
  submitForm(form, 'Save model', async () => {
    const body = {id: id.value.trim(), maxTokens: tokens.valueAsNumber, enableThinking: thinking.checked, active: active.checked};
    await api(model ? 'models/' + encodeURIComponent(model.id) : 'models', model ? 'PUT' : 'POST', body);
    await showSection(selected);
    status.textContent = 'Model configuration saved.';
  });
}

function editCredential(providerId) {
  const form = editForm('Replace provider credential');
  const key = field(form, 'apiKey', 'New API key', 'password', {required: '', maxlength: '1024', autocomplete: 'off'});
  const password = field(form, 'password', 'Confirm administrator password', 'password', {required: '', maxlength: '256', autocomplete: 'current-password'});
  submitForm(form, 'Save credential', async () => {
    const body = {apiKey: key.value, password: password.value};
    form.reset();
    await api('providers/' + encodeURIComponent(providerId) + '/credential', 'PUT', body);
    await showSection(selected);
    status.textContent = 'Encrypted credential saved.';
  });
}

for (const section of sections) nav.append(button(section, () => showSection(section)));
window.addEventListener('focus', refreshProjectContext);
void refreshProjectContext();
for (const opener of document.querySelectorAll('[data-admin-view]')) {
  opener.addEventListener('click', () => act(opener, () => openSettings(opener.dataset.adminView)));
}
document.getElementById('closeSettings').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  renderVersion++;
  login.reset();
  login.hidden = true;
  workspace.hidden = true;
  panel.replaceChildren();
  status.textContent = '';
});
login.addEventListener('submit', event => {
  event.preventDefault();
  act(document.getElementById('settingsLoginSubmit'), async () => {
    const password = login.elements.password.value;
    if (setupRequired && password !== login.elements.confirmation.value) throw new Error('Passwords do not match.');
    login.reset();
    try {
      await api(setupRequired ? 'setup' : 'login', 'POST', {password});
    } catch (error) {
      if (setupRequired && error.status === 409) showLogin(false);
      throw error;
    }
    await showWorkspace();
  });
});
