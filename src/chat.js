import './chat.css';
import './leo-mascot.js';
import './water-animal.js';

const form = document.getElementById('composerForm');
const input = document.getElementById('composerInput');
const transcript = document.getElementById('chatTranscript');
const stage = transcript.parentElement;
const status = document.getElementById('chatStatus');
const greeting = document.getElementById('greeting');
const editForm = document.getElementById('editMessageTemplate').content.firstElementChild.cloneNode(true);
const signIn = document.getElementById('adminSignIn');
const signOut = document.getElementById('adminSignOut');
const savedChats = document.getElementById('savedChats');
const pinnedChats = document.getElementById('pinnedChats');
const projectChats = document.getElementById('projectChats');
const chatLists = [savedChats, pinnedChats, projectChats];
const actions = document.getElementById('chatActions');
const actionDialog = document.getElementById('chatActionDialog');
const actionForm = actionDialog.querySelector('form');
const historyStatus = document.getElementById('conversationHistoryStatus');
const sidebar = document.getElementById('chatSidebar');
const sidebarToggle = document.getElementById('chatSidebarToggle');
const sidebarPanel = document.getElementById('chatSidebarPanel');
const sidebarProfile = document.getElementById('chatSidebarProfile');
const leo = sidebar.querySelector('leo-mascot');
const accountMenu = document.getElementById('chatAccountMenu');
const notepadButton = document.getElementById('openNotepad');
const notepad = document.getElementById('notepadDialog');
const notes = notepad.querySelector('textarea');
const notesStatus = notepad.querySelector('[role="status"]');
let savedNotes = '';
let notesTimer;
let savingNotes;
const newChat = document.getElementById('newSavedChat');
const memory = document.getElementById('editChatMemory');
const personality = document.getElementById('editChatPersonality');
const adminDialog = document.getElementById('adminDialog');
const memoryDialog = document.getElementById('memoryDialog');
const projectControl = document.getElementById('projectFolderControl');
const projectToggle = document.getElementById('projectFolderToggle');
const projectPanel = document.getElementById('projectFolderPanel');
const projectPick = document.getElementById('pickProjectFolder');
const projectName = document.getElementById('chatProjectName');
const activityButton = document.getElementById('projectActivityButton');
const activityDialog = document.getElementById('projectActivityDialog');
const activityStatus = document.getElementById('projectActivityStatus');
const activityEntries = document.getElementById('projectActivityEntries');
const activityOlder = document.getElementById('projectActivityOlder');
let nextActivity;
let activityRequest = 0;
const encoder = new TextEncoder();
let guestTurnId = 0;
let editingMessage;
let signedIn = false;
let activeChat = null;
let chats = [];
let menuChat;
let pendingAction;
const wideLayout = window.matchMedia('(min-width: 1200px) and (min-height: 480px)');

function setSidebarExpanded(expanded) {
  if (!expanded && actions.matches(':popover-open')) actions.hidePopover();
  if (!expanded && sidebarPanel.contains(document.activeElement)) sidebarToggle.focus();
  sidebar.classList.toggle('is-expanded', expanded);
  sidebarToggle.setAttribute('aria-expanded', String(expanded));
  sidebarToggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} NEXUS AI sidebar`);
  sidebarPanel.hidden = !expanded;
  leo.hidden = !expanded;
  if (expanded) leo.stretch();
}

wideLayout.addEventListener('change', event => setSidebarExpanded(event.matches));
setSidebarExpanded(wideLayout.matches);
sidebarToggle.addEventListener('click', () => setSidebarExpanded(sidebarPanel.hidden));
sidebar.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !sidebarPanel.hidden) {
    setSidebarExpanded(false);
    sidebarToggle.focus();
  }
});

function setBusy(busy) {
  if (busy) form.dataset.busy = 'true';
  else delete form.dataset.busy;
  input.readOnly = busy;
  for (const control of [signIn, signOut, newChat, memory, personality, notepadButton, sidebarProfile, projectToggle, projectPick, ...sidebar.querySelectorAll('[data-chat-id]')]) {
    control.disabled = busy;
  }
  for (const button of transcript.querySelectorAll('[data-message-action]:not([data-message-action="copy"])')) {
    button.disabled = busy;
  }
  input.dispatchEvent(new Event('input'));
}

function setProjectMenu(open) {
  projectPanel.hidden = !open;
  projectToggle.setAttribute('aria-expanded', String(open));
  projectToggle.setAttribute('aria-label', open ? 'Close project options' : 'Open project options');
}

function showProject(name) {
  setProjectMenu(false);
  projectName.hidden = !name;
  projectName.textContent = name ?? '';
  projectName.title = name ? 'Project attached to this chat: ' + name : '';
  activityButton.hidden = !name;
}

const activityLabels = {
  list_project_directory: 'Listed directory',
  count_project_files: 'Counted files',
  search_project_files: 'Searched project',
  read_project_file: 'Read file',
  create_project_file: 'Created file',
  edit_project_file: 'Edited file',
  create_project_directory: 'Created directory',
  delete_project_file: 'Deleted file',
};

async function loadActivity(before) {
  const request = ++activityRequest;
  activityOlder.disabled = true;
  activityStatus.textContent = 'Loading project activity…';
  try {
    const page = await adminRequest('/chats/' + activeChat + '/activity' + (before ? '?before=' + before : ''));
    if (request !== activityRequest) return;
    if (!before) activityEntries.replaceChildren();
    for (const entry of page.entries) {
      const row = document.createElement('li');
      const action = document.createElement('span');
      action.textContent = (activityLabels[entry.tool] ?? 'Project operation') + (entry.path ? ' · ' + entry.path : '');
      const detail = document.createElement('small');
      const state = {completed: 'Completed', failed: 'Failed', started: 'Started'}[entry.status];
      detail.textContent = state + ' · ' + new Date(entry.createdAt).toLocaleString();
      row.append(action, detail);
      activityEntries.append(row);
    }
    nextActivity = page.next;
    activityOlder.hidden = !nextActivity;
    activityStatus.textContent = activityEntries.childElementCount ? '' : 'No project activity yet.';
  } catch (error) {
    if (request === activityRequest) activityStatus.textContent = error.message;
  } finally {
    if (request === activityRequest) activityOlder.disabled = false;
  }
}

activityButton.addEventListener('click', () => {
  activityEntries.replaceChildren();
  activityOlder.hidden = true;
  activityDialog.showModal();
  loadActivity();
});
activityOlder.addEventListener('click', () => loadActivity(nextActivity));
document.getElementById('projectActivityClose').addEventListener('click', () => activityDialog.close());
activityDialog.addEventListener('close', () => { activityRequest++; });

projectToggle.addEventListener('click', () => setProjectMenu(projectPanel.hidden));
projectControl.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !projectPanel.hidden) {
    setProjectMenu(false);
    projectToggle.focus();
  }
});
document.addEventListener('pointerdown', event => {
  if (!projectControl.contains(event.target)) setProjectMenu(false);
});
projectPick.addEventListener('click', () => {
  setProjectMenu(false);
  if (!signedIn) {
    adminDialog.showModal();
    return;
  }
  if (!activeChat) {
    showStatus('Open or create a saved chat first.');
    return;
  }
  withControls(async () => {
    showStatus('Choose a folder in the Windows project picker.');
    const result = await adminRequest('/chats/' + activeChat + '/project/pick', 'POST');
    showProject(result.name);
    showStatus(result.cancelled ? '' : 'Project attached. NEXUS can read and change files for tasks in this chat.');
    if (!result.cancelled) await refreshChats();
  }).then(() => projectToggle.focus());
});

function updateGreeting() {
  const name = signedIn ? 'Devesh' : 'Guest';
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) greeting.textContent = `Good morning, ${name}`;
  else if (hour >= 12 && hour < 17) greeting.textContent = `Good afternoon, ${name}`;
  else if (hour >= 17 && hour < 22) greeting.textContent = `Good evening, ${name}`;
  else greeting.textContent = `Still up, ${name}?`;
}

updateGreeting();
setInterval(updateGreeting, 60000);

function setSignedIn(value) {
  signedIn = value;
  updateGreeting();
  signIn.hidden = value;
  historyStatus.hidden = value;
  for (const control of [newChat, sidebarProfile]) control.hidden = !value;
}

function historyEntry({id, title, pinned, locked}) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.chatId = id;
  button.className = 'chat-history-title';
  button.textContent = title;
  button.title = locked ? title + ' (locked)' : title;
  if (locked) button.setAttribute('aria-label', title + ' (locked)');
  if (id === activeChat) button.setAttribute('aria-current', 'true');
  item.append(button);
  for (const [action, label, icon] of [
    ['pin', pinned ? 'Unpin chat' : 'Pin chat', '<path d="m16 3 5 5-3 1-3 4v3l-2 2-7-7 2-2h3l4-3zM9 15l-6 6"/>'],
    ['menu', 'Chat options', '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>'],
  ]) {
    const control = document.createElement('button');
    control.type = 'button';
    control.dataset.chatId = id;
    control.dataset.rowAction = action;
    control.className = 'chat-history-action';
    control.setAttribute('aria-label', label);
    control.title = label;
    if (action === 'pin') control.setAttribute('aria-pressed', String(pinned));
    else control.setAttribute('aria-controls', actions.id);
    control.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
    item.append(control);
  }
  if (locked) item.classList.add('is-locked');
  if (form.dataset.busy === 'true') for (const control of item.children) control.disabled = true;
  return item;
}

function renderChats() {
  const projects = new Map();
  pinnedChats.replaceChildren();
  projectChats.replaceChildren();
  savedChats.replaceChildren();
  for (const chat of chats) {
    if (chat.pinned) pinnedChats.append(historyEntry(chat));
    if (chat.project) {
      const {key, name} = chat.project;
      if (!projects.has(key)) {
        const group = document.createElement('details');
        const label = document.createElement('summary');
        const entries = document.createElement('ul');
        label.textContent = name;
        group.open = true;
        group.append(label, entries);
        projects.set(key, entries);
        projectChats.append(group);
      }
      projects.get(key).append(historyEntry(chat));
    } else if (!chat.pinned) {
      savedChats.append(historyEntry(chat));
    }
  }
  pinnedChats.parentElement.hidden = !pinnedChats.childElementCount;
  projectChats.parentElement.hidden = !projectChats.childElementCount;
}

async function refreshChats() {
  chats = await adminRequest('/chats');
  renderChats();
}

async function adminRequest(path, method = 'GET', data = {}) {
  const response = await fetch('/api/admin' + path, method === 'GET' ? {} : {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data),
  });
  const json = await response.json();
  if (!response.ok) {
    const error = new Error(json.error);
    error.status = response.status;
    throw error;
  }
  return json;
}

function updateConversationLayout() {
  const hasMessages = transcript.childElementCount > 0;
  transcript.hidden = !hasMessages;
  stage.classList.toggle('has-conversation', hasMessages);
}

function clearTranscript() {
  closeMessageEditor();
  transcript.replaceChildren();
  updateConversationLayout();
  input.value = '';
}

async function openChat(id, focusComposer = false) {
  const [turns, project] = await Promise.all([
    adminRequest('/chats/' + id),
    adminRequest('/chats/' + id + '/project'),
  ]);
  activeChat = id;
  showProject(project.name);
  for (const button of sidebar.querySelectorAll('.chat-history-title')) {
    if (button.dataset.chatId === id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  sessionStorage.setItem('nexus-active-chat', id);
  clearTranscript();
  for (const {id: turnId, prompt, reply} of turns) {
    completeTurn(addMessage('user', prompt), addMessage('assistant', reply), turnId);
  }
  transcript.scrollTop = transcript.scrollHeight;
  if (focusComposer) {
    if (!wideLayout.matches) setSidebarExpanded(false);
    input.focus();
  }
}

async function createChat(focusComposer = false) {
  const chat = await adminRequest('/chats', 'POST');
  await openChat(chat.id, focusComposer);
}

async function loadChats() {
  await refreshChats();
  const previous = sessionStorage.getItem('nexus-active-chat');
  if (previous) {
    try {
      await openChat(previous);
      return;
    } catch (error) {
      if (error.status !== 404 && error.status !== 423) throw error;
      sessionStorage.removeItem('nexus-active-chat');
    }
  }
  const chat = chats.find(entry => !entry.locked);
  if (chat) await openChat(chat.id);
  else await createChat();
}

async function withControls(action) {
  setBusy(true);
  showStatus('');
  try {
    await action();
  } catch (error) {
    showStatus(error.message);
  } finally {
    setBusy(false);
  }
}

signIn.addEventListener('click', () => adminDialog.showModal());
sidebarProfile.addEventListener('click', () => {
  if (accountMenu.matches(':popover-open')) {
    accountMenu.hidePopover();
    return;
  }
  accountMenu.showPopover({source: sidebarProfile});
  const anchor = sidebarProfile.getBoundingClientRect();
  accountMenu.style.left = Math.min(anchor.left, Math.max(8, innerWidth - accountMenu.offsetWidth - 8)) + 'px';
  accountMenu.style.top = Math.max(8, anchor.top - accountMenu.offsetHeight - 8) + 'px';
});
accountMenu.addEventListener('toggle', () => {
  sidebarProfile.setAttribute('aria-expanded', String(accountMenu.matches(':popover-open')));
});
signOut.addEventListener('click', () => withControls(async () => {
  accountMenu.hidePopover();
  await adminRequest('/logout', 'POST');
  setSignedIn(false);
  activeChat = null;
  showProject(null);
  chats = [];
  renderChats();
  clearTranscript();
}));
newChat.addEventListener('click', () => withControls(() => createChat(true)));
for (const list of chatLists) list.addEventListener('click', event => {
  const button = event.target.closest('button[data-chat-id]');
  const chat = chats.find(entry => entry.id === button?.dataset.chatId);
  if (!chat || button.disabled) return;
  if (button.dataset.rowAction === 'menu') {
    menuChat = chat;
    const lock = actions.querySelector('[data-action="lock"]');
    lock.textContent = chat.locked ? 'Unlock' : 'Lock';
    actions.showPopover();
    const rect = button.getBoundingClientRect();
    actions.style.left = Math.max(8, Math.min(rect.right - actions.offsetWidth, innerWidth - actions.offsetWidth - 8)) + 'px';
    actions.style.top = Math.max(8, Math.min(rect.bottom + 4, innerHeight - actions.offsetHeight - 8)) + 'px';
    actions.querySelector('button').focus();
  } else if (button.dataset.rowAction === 'pin') {
    withControls(() => manageChat(chat, chat.pinned ? 'unpin' : 'pin'));
  } else if (chat.locked) {
    showChatAction(chat, 'unlock');
  } else {
    withControls(() => openChat(chat.id, true));
  }
});

actions.addEventListener('click', event => {
  const action = event.target.closest('button[data-action]')?.dataset.action;
  if (!action || !menuChat) return;
  actions.hidePopover();
  if (action === 'lock' && !menuChat.locked) withControls(() => manageChat(menuChat, 'lock'));
  else showChatAction(menuChat, action === 'lock' ? 'unlock' : action);
});

function showChatAction(chat, action) {
  pendingAction = {chat, action};
  const rename = action === 'rename';
  const deleting = action === 'delete';
  const needsPassword = action === 'unlock' || (deleting && chat.locked);
  const label = rename ? 'Rename chat' : deleting ? 'Delete chat' : 'Unlock chat';
  document.getElementById('chatActionHeading').textContent = label;
  const description = document.getElementById('chatActionDescription');
  description.hidden = !deleting;
  description.textContent = deleting ? `Permanently delete “${chat.title}” and its messages?` : '';
  document.getElementById('chatActionTitleLabel').hidden = !rename;
  document.getElementById('chatActionPasswordLabel').hidden = !needsPassword;
  actionForm.elements.title.value = rename ? chat.title : '';
  actionForm.elements.title.required = rename;
  actionForm.elements.password.required = needsPassword;
  document.getElementById('confirmChatAction').textContent = label;
  actionDialog.showModal();
  if (rename) actionForm.elements.title.select();
  if (needsPassword) actionForm.elements.password.focus();
}

async function manageChat(chat, action, fields = {}) {
  await adminRequest('/chats/' + chat.id + '/manage', 'POST', {action, ...fields});
  if (chat.id === activeChat && ['lock', 'delete'].includes(action)) {
    activeChat = null;
    sessionStorage.removeItem('nexus-active-chat');
    showProject(null);
    clearTranscript();
    await loadChats();
  } else {
    await refreshChats();
    if (action === 'unlock') await openChat(chat.id, true);
  }
}

actionDialog.querySelector('[data-close]').addEventListener('click', () => actionDialog.close());
actionDialog.addEventListener('close', () => {
  actionForm.reset();
  actionForm.querySelector('[role=status]').textContent = '';
});
actionForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  if (button.disabled) return;
  button.disabled = true;
  const {chat, action} = pendingAction;
  setBusy(true);
  try {
    await manageChat(chat, action, Object.fromEntries(new FormData(actionForm)));
    actionDialog.close();
    input.focus();
  } catch (error) {
    actionForm.querySelector('[role=status]').textContent = error.message;
  } finally {
    button.disabled = false;
    setBusy(false);
  }
});

for (const dialog of [adminDialog, memoryDialog]) {
  const fields = dialog.querySelector('form');
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    fields.reset();
    fields.querySelector('[role=status]').textContent = '';
  });
  fields.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(fields));
      if (dialog === adminDialog) {
        await adminRequest('/login', 'POST', data);
        dialog.close();
        await withControls(async () => {
          clearTranscript();
          setSignedIn(true);
          await loadChats();
        });
      } else {
        const personalityOnly = document.getElementById('memoryFields').hidden;
        const names = personalityOnly ? ['personality', 'prompt'] : ['name', 'work', 'preferences'];
        const changes = Object.fromEntries(names.map(name => [name, data[name]]));
        await adminRequest('/memory', 'PATCH', changes);
        dialog.close();
        showStatus(personalityOnly ? 'Personality saved.' : 'Memory saved.');
      }
    } catch (error) {
      fields.querySelector('[role=status]').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

function showAccountSettings(personalityOnly) {
  accountMenu.hidePopover();
  return withControls(async () => {
    const profile = await adminRequest('/memory');
    const fields = memoryDialog.querySelector('form');
    for (const [key, value] of Object.entries(profile)) fields.elements.namedItem(key).value = value;
    document.getElementById('memoryDialogTitle').textContent = personalityOnly ? 'Personality' : 'Settings';
    document.getElementById('accountSettingsNav').hidden = personalityOnly;
    document.getElementById('memorySectionTitle').hidden = personalityOnly;
    document.getElementById('memoryFields').hidden = personalityOnly;
    document.getElementById('personalityFields').hidden = !personalityOnly;
    memoryDialog.showModal();
  });
}

memory.addEventListener('click', () => showAccountSettings(false));
personality.addEventListener('click', () => showAccountSettings(true));

function saveNotes() {
  clearTimeout(notesTimer);
  if (savingNotes) return savingNotes;
  savingNotes = (async () => {
    while (notes.value !== savedNotes) {
      const body = notes.value;
      notesStatus.textContent = 'Saving…';
      await adminRequest('/notepad', 'PUT', {body});
      savedNotes = body;
    }
    notesStatus.textContent = 'Saved locally.';
    return true;
  })().catch(error => {
    notesStatus.textContent = 'Could not save your notes. ' + error.message;
    return false;
  }).finally(() => {
    savingNotes = undefined;
  });
  return savingNotes;
}

async function closeNotepad() {
  if (await saveNotes()) notepad.close();
}

notepadButton.addEventListener('click', () => {
  accountMenu.hidePopover();
  withControls(async () => {
    const {body} = await adminRequest('/notepad');
    savedNotes = notes.value = body;
    notesStatus.textContent = '';
    notepad.showModal();
  });
});
notes.addEventListener('input', () => {
  clearTimeout(notesTimer);
  notesStatus.textContent = 'Waiting to save…';
  notesTimer = setTimeout(saveNotes, 350);
});
notepad.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  saveNotes();
});
document.getElementById('closeNotepad').addEventListener('click', closeNotepad);
notepad.addEventListener('cancel', event => {
  event.preventDefault();
  closeNotepad();
});

withControls(async () => {
  const session = await adminRequest('/session');
  setSignedIn(session.signedIn);
  if (session.signedIn) await loadChats();
});

function requestBody(userMessage, replaceTurnId) {
  const history = [];
  for (const message of transcript.querySelectorAll('article[data-turn-id]')) {
    if (Number(message.dataset.turnId) === replaceTurnId) break;
    const body = message.querySelector('p');
    history.push({role: message.dataset.role, content: body.textContent + (body.dataset.sourceFooter ?? '')});
  }
  const messages = [userMessage];
  let body = JSON.stringify({messages});
  for (let index = history.length - 2; index >= Math.max(0, history.length - 40); index -= 2) {
    messages.unshift(history[index], history[index + 1]);
    const candidate = JSON.stringify({messages});
    if (encoder.encode(candidate).length > 240 * 1024) break;
    body = candidate;
  }
  return body;
}

function showStatus(text) {
  status.hidden = !text;
  status.textContent = text;
}

function addMessage(role, text = '') {
  const message = document.createElement('article');
  const bubble = document.createElement('div');
  bubble.className = 'chat-message-bubble';
  message.dataset.role = role;
  if (role === 'assistant') {
    const heading = document.createElement('strong');
    heading.textContent = 'Nemotron';
    bubble.append(heading);
  } else {
    message.setAttribute('aria-label', 'You');
  }
  const body = document.createElement('p');
  body.textContent = text;
  bubble.append(body);
  message.append(bubble);
  transcript.append(message);
  updateConversationLayout();
  transcript.scrollTop = transcript.scrollHeight;
  return body;
}

const messageIcons = {
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  edit: '<path d="m14 6 4 4M4 20l4-1 11-11a2.8 2.8 0 0 0-4-4L4 15z"/>',
  retry: '<path d="M20 5v5h-5M4 19v-5h5M5 10a7 7 0 0 1 12-4l3 4M4 14l3 4a7 7 0 0 0 12-4"/>',
};

function addSources(body, tools) {
  const text = body.textContent;
  const footer = /\n\nSources\n(\[1\] \S+(?:\n\[\d+\] \S+){0,4})\s*$/.exec(text);
  if (!footer) return;

  const list = document.createElement('ol');
  list.className = 'message-source-list';
  for (const [index, line] of footer[1].split('\n').entries()) {
    const prefix = `[${index + 1}] `;
    if (!line.startsWith(prefix)) return;
    const url = URL.parse(line.slice(prefix.length));
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = url.href;
    const item = document.createElement('li');
    item.append(link);
    list.append(item);
  }

  const sources = document.createElement('details');
  sources.className = 'message-sources';
  const toggle = document.createElement('summary');
  toggle.textContent = '@';
  toggle.title = 'Sources';
  toggle.setAttribute('aria-label', 'Sources for this reply');
  sources.append(toggle, list);
  tools.append(sources);
  body.dataset.sourceFooter = footer[0];
  body.textContent = text.slice(0, footer.index);
}

function completeTurn(prompt, reply, id) {
  for (const [body, action] of [[prompt, 'edit'], [reply, 'retry']]) {
    const message = body.closest('article');
    message.dataset.turnId = id;
    const tools = document.createElement('div');
    tools.className = 'message-tools';
    for (const [name, label] of [['copy', 'Copy message'], [action, action === 'edit' ? 'Edit message' : 'Retry reply']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.messageAction = name;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${messageIcons[name]}</svg>`;
      tools.append(button);
    }
    if (action === 'retry') addSources(body, tools);
    message.append(tools);
  }
}

async function streamReply(userMessage, reply, replaceTurnId) {
  const endpoint = activeChat ? `/api/admin/chats/${activeChat}/messages` : '/api/chat';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: activeChat ? JSON.stringify({prompt: userMessage.content, replaceTurnId}) : requestBody(userMessage, replaceTurnId),
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok && contentType.includes('application/json')) {
    throw new Error((await response.json()).error);
  }
  if (!response.ok || !response.body || !contentType.includes('application/x-ndjson')) {
    throw new Error('The local chat endpoint is unavailable.');
  }

  let pending = '';
  let text = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.error) throw new Error(event.error);
      if (event.done) return event.turnId;
      if (event.progress) {
        showStatus(event.progress);
        continue;
      }
      const follow = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 32;
      text += event.text;
      reply.textContent = text;
      if (follow) transcript.scrollTop = transcript.scrollHeight;
    }
  }
  throw new Error('The response ended before completion.');
}

async function submitMessage(text, replaceTurnId) {
  if (form.dataset.busy === 'true') return;
  if (signedIn && !activeChat) {
    showStatus('Open or create a saved chat first.');
    return;
  }
  closeMessageEditor();
  setBusy(true);
  const firstMessage = transcript.childElementCount === 0;
  const userMessage = {role: 'user', content: text};
  const replaced = replaceTurnId === undefined ? [] : [...transcript.querySelectorAll('article[data-turn-id]')]
    .filter(message => Number(message.dataset.turnId) >= replaceTurnId);
  const prompt = addMessage('user', userMessage.content);
  const reply = addMessage('assistant');
  showStatus('Waiting for Nemotron…');
  leo.thinking();
  try {
    const turnId = await streamReply(userMessage, reply, replaceTurnId);
    for (const message of replaced) message.remove();
    completeTurn(prompt, reply, turnId ?? replaceTurnId ?? ++guestTurnId);
    leo.done();
    transcript.scrollTop = transcript.scrollHeight;
    showStatus('');
    if (activeChat && (firstMessage || replaceTurnId !== undefined)) {
      await refreshChats().catch(error => showStatus(error.message));
    }
  } catch (error) {
    leo.rest();
    prompt.closest('article').remove();
    reply.closest('article').remove();
    updateConversationLayout();
    if (replaceTurnId === undefined && !input.value) input.value = userMessage.content;
    showStatus(error.message);
  } finally {
    setBusy(false);
    if (activityDialog.open) loadActivity();
  }
}

form.addEventListener('chat:submit', ({detail}) => submitMessage(detail.text));

transcript.addEventListener('click', async event => {
  const button = event.target.closest('[data-message-action]');
  if (!button) return;
  const message = button.closest('article');
  const {messageAction} = button.dataset;
  if (messageAction === 'copy') {
    try {
      const body = message.querySelector('p');
      await navigator.clipboard.writeText(body.textContent + (body.dataset.sourceFooter ?? ''));
      if (!form.dataset.busy) showStatus('Message copied.');
    } catch {
      if (!form.dataset.busy) showStatus('Could not copy the message.');
    }
    return;
  }
  if (form.dataset.busy) return;
  const id = Number(message.dataset.turnId);
  const pair = [...transcript.querySelectorAll(`article[data-turn-id="${id}"]`)];
  const text = pair[0].querySelector('p').textContent;
  const hasLaterMessages = Boolean(pair[1].nextElementSibling);
  if (messageAction === 'edit') {
    closeMessageEditor();
    editingMessage = message;
    message.dataset.editing = 'true';
    message.append(editForm);
    const field = editForm.elements.prompt;
    field.value = text;
    editForm.querySelector('.edit-message-note').hidden = !hasLaterMessages;
    field.focus();
    field.setSelectionRange(text.length, text.length);
  } else if (!hasLaterMessages || window.confirm('Retry this reply? Later messages will be removed once the new reply finishes.')) {
    submitMessage(text, id);
  }
});

function closeMessageEditor(restoreFocus = false) {
  if (!editingMessage) return;
  const message = editingMessage;
  delete message.dataset.editing;
  editingMessage = null;
  editForm.remove();
  if (restoreFocus) message.querySelector('[data-message-action="edit"]').focus();
}

editForm.querySelector('[data-close]').addEventListener('click', () => closeMessageEditor(true));
editForm.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeMessageEditor(true);
  }
});
editForm.addEventListener('submit', event => {
  event.preventDefault();
  const text = editForm.elements.prompt.value.trim();
  if (!text) return;
  submitMessage(text, Number(editingMessage.dataset.turnId));
});
