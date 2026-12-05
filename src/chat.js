import './chat.css';

const form = document.getElementById('composerForm');
const input = document.getElementById('composerInput');
const transcript = document.getElementById('chatTranscript');
const stage = transcript.parentElement;
const status = document.getElementById('chatStatus');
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
const newChat = document.getElementById('newSavedChat');
const memory = document.getElementById('editChatMemory');
const adminDialog = document.getElementById('adminDialog');
const memoryDialog = document.getElementById('memoryDialog');
const projectControl = document.getElementById('projectFolderControl');
const projectToggle = document.getElementById('projectFolderToggle');
const projectPanel = document.getElementById('projectFolderPanel');
const projectPick = document.getElementById('pickProjectFolder');
const projectName = document.getElementById('chatProjectName');
const history = [];
const encoder = new TextEncoder();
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
  for (const control of [signIn, signOut, newChat, memory, projectToggle, projectPick, ...sidebar.querySelectorAll('[data-chat-id]')]) {
    control.disabled = busy;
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
}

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
    showStatus(result.cancelled ? '' : 'Project attached. NVIDIA can read relevant files in this chat.');
    if (!result.cancelled) await refreshChats();
  }).then(() => projectToggle.focus());
});

function setSignedIn(value) {
  signedIn = value;
  signIn.hidden = value;
  historyStatus.hidden = value;
  for (const control of [signOut, newChat, memory, sidebarProfile]) control.hidden = !value;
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
  if (!response.ok) throw new Error(json.error);
  return json;
}

function updateConversationLayout() {
  const hasMessages = transcript.childElementCount > 0;
  transcript.hidden = !hasMessages;
  stage.classList.toggle('has-conversation', hasMessages);
}

function clearTranscript() {
  transcript.replaceChildren();
  updateConversationLayout();
  input.value = '';
  history.length = 0;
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
  for (const {prompt, reply} of turns) {
    addMessage('user', prompt);
    addMessage('assistant', reply);
  }
  if (focusComposer) {
    if (!wideLayout.matches) setSidebarExpanded(false);
    input.focus();
  }
}

async function createChat(focusComposer = false) {
  const chat = await adminRequest('/chats', 'POST');
  chats.unshift(chat);
  renderChats();
  await openChat(chat.id, focusComposer);
}

async function loadChats() {
  await refreshChats();
  const previous = sessionStorage.getItem('nexus-active-chat');
  const chat = chats.find(entry => entry.id === previous && !entry.locked) ?? chats.find(entry => !entry.locked);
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
signOut.addEventListener('click', () => withControls(async () => {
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
        await adminRequest('/memory', 'PUT', data);
        dialog.close();
        showStatus('Memory saved.');
      }
    } catch (error) {
      fields.querySelector('[role=status]').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

memory.addEventListener('click', () => withControls(async () => {
  const profile = await adminRequest('/memory');
  const fields = memoryDialog.querySelector('form');
  for (const [key, value] of Object.entries(profile)) fields.elements.namedItem(key).value = value;
  memoryDialog.showModal();
}));

withControls(async () => {
  const session = await adminRequest('/session');
  setSignedIn(session.signedIn);
  if (session.signedIn) await loadChats();
});

function requestBody(userMessage) {
  const messages = [userMessage];
  let body = JSON.stringify({messages});
  for (let index = history.length - 2; index >= 0; index -= 2) {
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
  message.dataset.role = role;
  if (role === 'assistant') {
    const heading = document.createElement('strong');
    heading.textContent = 'Nemotron';
    message.append(heading);
  } else {
    message.setAttribute('aria-label', 'You');
  }
  const body = document.createElement('p');
  body.textContent = text;
  message.append(body);
  transcript.append(message);
  updateConversationLayout();
  transcript.scrollTop = transcript.scrollHeight;
  return body;
}

async function streamReply(userMessage, reply) {
  const endpoint = activeChat ? `/api/admin/chats/${activeChat}/messages` : '/api/chat';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: activeChat ? JSON.stringify({prompt: userMessage.content}) : requestBody(userMessage),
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
      if (event.done) return text;
      const follow = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 32;
      text += event.text;
      reply.textContent = text;
      if (follow) transcript.scrollTop = transcript.scrollHeight;
    }
  }
  throw new Error('The response ended before completion.');
}

form.addEventListener('chat:submit', async ({detail}) => {
  if (signedIn && !activeChat) {
    showStatus('Open or create a saved chat first.');
    return;
  }
  setBusy(true);
  const firstMessage = transcript.childElementCount === 0;
  const userMessage = {role: 'user', content: detail.text};
  const prompt = addMessage('user', userMessage.content);
  const reply = addMessage('assistant');
  showStatus('Waiting for Nemotron…');
  try {
    const content = await streamReply(userMessage, reply);
    if (!activeChat) {
      history.push(userMessage, {role: 'assistant', content});
      if (history.length > 40) history.splice(0, history.length - 40);
    }
    showStatus('');
    if (activeChat && firstMessage) await refreshChats().catch(error => showStatus(error.message));
  } catch (error) {
    if (activeChat || !reply.textContent) {
      prompt.parentElement.remove();
      reply.parentElement.remove();
      updateConversationLayout();
    }
    if (!input.value) input.value = userMessage.content;
    showStatus(error.message);
  } finally {
    setBusy(false);
  }
});
