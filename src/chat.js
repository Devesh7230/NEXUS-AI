import './chat.css';
import {createChatReview} from './chat-review.js';

const form = document.getElementById('composerForm');
const input = document.getElementById('composerInput');
const transcript = document.getElementById('chatTranscript');
const status = document.getElementById('chatStatus');
const controls = document.getElementById('savedChatControls');
const sidebar = document.getElementById('chatSidebar');
const sidebarToggle = document.getElementById('chatSidebarToggle');
const sidebarPanel = document.getElementById('chatSidebarPanel');
const conversationList = document.getElementById('conversationHistory');
const conversationStatus = document.getElementById('conversationHistoryStatus');
const wideLayout = window.matchMedia('(min-width: 1200px) and (min-height: 480px)');
const create = document.getElementById('newConversation');
const older = document.getElementById('olderMessages');
const projectContext = document.getElementById('chatProjectContext');
const projectName = document.getElementById('chatProjectName');
const projectTools = document.getElementById('chatProjectTools');
const inspect = document.getElementById('inspectProject');
const draftFile = document.getElementById('draftFileChange');
const history = [];
const encoder = new TextEncoder();
let signedIn = false;
let activeId = null;
let previous = null;
let busy = false;
let refreshNeeded = false;
let chatProject = null;
const chatReview = createChatReview(currentChatId, showStatus);

export function currentChatId() {
  return activeId;
}

export function currentChatProject() {
  return chatProject;
}

async function linkProjectToChat(project, expectedChat) {
  if (!signedIn || activeId !== expectedChat) throw new Error('The active chat changed. Select the folder again in this chat.');
  if (activeId === null) {
    const conversation = await savedApi('', 'POST');
    activeId = conversation.id;
  }
  await savedApi(`/${activeId}/project`, 'PUT', {projectId: project.id});
  await loadSaved();
}

export async function linkPickedProject(project, expectedChat) {
  if (busy) throw new Error('Wait for the current message to finish, then select the folder again.');
  await run(() => linkProjectToChat(project, expectedChat), true);
}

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

function addMessage(label, text = '') {
  const message = document.createElement('article');
  const heading = document.createElement('strong');
  const body = document.createElement('p');
  heading.textContent = label;
  body.textContent = text;
  message.append(heading, body);
  transcript.append(message);
  transcript.hidden = false;
  transcript.scrollTop = transcript.scrollHeight;
  return body;
}

async function responseError(response) {
  const {error: message} = await response.json();
  const error = new Error(message);
  error.status = response.status;
  return error;
}

async function streamReply(url, body, reply, chatId) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body,
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok && contentType.includes('application/json')) throw await responseError(response);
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
      if (event.done) {
        showStatus('');
        return text;
      }
      if (event.activity) {
        chatReview.capture(chatId, event.activity);
        const labels = {
          list_project_directory: 'List directory', count_project_files: 'Count files',
          search_project_files: 'Search project', read_project_file: 'Read file', unknown: 'Unknown tool',
          propose_diagnostic: 'Propose diagnostic',
          propose_file_change: 'Draft file change',
          summarize_project_git: 'Summarize local Git changes',
        };
        const states = {running: 'running', complete: 'complete', failed: 'failed'};
        const label = labels[event.activity.tool];
        const state = states[event.activity.status];
        if (label && state) showStatus(`${label}: ${state}`);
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

async function savedApi(path = '', method = 'GET', body = {}) {
  const response = await fetch('/api/admin/conversations' + path, method === 'GET' ? {} : {
    method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  if (!response.ok) throw await responseError(response);
  return response.status === 204 ? null : response.json();
}

function clearTranscript() {
  transcript.replaceChildren();
  transcript.hidden = true;
}

function renderTurns(turns) {
  for (const turn of turns) {
    addMessage(turn.mode === 'inspection' ? 'You · Project inspection' : 'You', turn.prompt);
    if (turn.reply) addMessage('Nemotron', turn.reply);
    if (turn.status !== 'complete') addMessage('Response incomplete');
  }
}

function renderConversationList(list) {
  const selected = document.activeElement?.dataset.conversationId;
  conversationList.replaceChildren();
  conversationStatus.hidden = list.conversations.length > 0;
  conversationStatus.textContent = 'No saved chats yet.';
  for (const conversation of list.conversations) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = conversation.title;
    button.title = conversation.title;
    button.dataset.conversationId = conversation.id;
    if (conversation.id === list.activeId) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => run(async () => {
      if (activeId !== conversation.id) {
        await savedApi(`/${conversation.id}/active`, 'PUT');
        await loadSaved();
      }
      showStatus('');
      focusAfterSelection();
    }));
    item.append(button);
    conversationList.append(item);
    if (wideLayout.matches && selected === button.dataset.conversationId) button.focus();
  }
}

function focusAfterSelection() {
  if (wideLayout.matches) conversationList.querySelector('[aria-current]')?.focus();
  else {
    setSidebarExpanded(false);
    input.focus();
  }
}

async function loadSaved() {
  const list = await savedApi();
  const page = list.activeId === null ? {turns: [], previous: null} : await savedApi(`/${list.activeId}/turns`);
  signedIn = true;
  activeId = list.activeId;
  chatReview.refresh();
  chatProject = page.project ?? null;
  previous = page.previous;
  renderConversationList(list);
  clearTranscript();
  renderTurns(page.turns);
}

function temporaryChat() {
  if (signedIn) {
    clearTranscript();
    for (const message of history) addMessage(message.role === 'user' ? 'You' : 'Nemotron', message.content);
  }
  signedIn = false;
  chatProject = null;
  activeId = null;
  chatReview.reset();
  previous = null;
  conversationList.replaceChildren();
  conversationStatus.hidden = false;
  conversationStatus.textContent = 'Sign in through Settings to open saved chats.';
  window.dispatchEvent(new Event('chat:session-ended'));
}

function updateControls() {
  older.hidden = previous === null;
  controls.hidden = !signedIn || older.hidden;
  for (const button of conversationList.querySelectorAll('button')) button.disabled = busy;
  create.disabled = !signedIn || busy;
  older.disabled = busy;
  projectContext.hidden = !signedIn || !chatProject;
  projectName.textContent = chatProject ? `Active project · ${chatProject.name}` : '';
  projectContext.title = chatProject?.root ?? '';
  projectTools.hidden = projectContext.hidden;
  inspect.disabled = draftFile.disabled = projectTools.hidden || busy || !input.value.trim();
}

async function run(action, propagateError = false) {
  if (busy) return;
  busy = true;
  form.dataset.busy = 'true';
  input.readOnly = true;
  input.dispatchEvent(new Event('input'));
  try {
    await action();
  } catch (error) {
    if (error.status === 401) temporaryChat();
    if (propagateError) throw error;
    if (error.status !== 401) showStatus(error.message);
  } finally {
    busy = false;
    delete form.dataset.busy;
    input.readOnly = false;
    input.dispatchEvent(new Event('input'));
    if (refreshNeeded) {
      refreshNeeded = false;
      void run(loadSaved);
    }
  }
}

input.addEventListener('input', updateControls);
function setSidebarExpanded(expanded) {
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
  if (event.key !== 'Escape' || sidebarPanel.hidden) return;
  setSidebarExpanded(false);
  sidebarToggle.focus();
});
function submitInspection(authorizeFileProposal) {
  const text = input.value.trim();
  if (busy || !signedIn || projectContext.hidden || !text) return;
  input.value = '';
  input.dispatchEvent(new Event('input'));
  form.dispatchEvent(new CustomEvent('chat:submit', {detail: {text, inspect: true, authorizeFileProposal,
    projectId: chatProject.id}}));
  if (!wideLayout.matches) setSidebarExpanded(false);
  input.focus();
}
inspect.addEventListener('click', () => submitInspection(false));
draftFile.addEventListener('click', () => submitInspection(true));
create.addEventListener('click', () => run(async () => {
  await savedApi('', 'POST');
  await loadSaved();
  showStatus('');
  if (!wideLayout.matches) setSidebarExpanded(false);
  input.focus();
}));
older.addEventListener('click', () => run(async () => {
  const page = await savedApi(`/${activeId}/turns?before=${previous}`);
  const existing = [...transcript.childNodes];
  const priorHeight = transcript.scrollHeight;
  const priorTop = transcript.scrollTop;
  transcript.replaceChildren();
  renderTurns(page.turns);
  transcript.append(...existing);
  transcript.scrollTop = priorTop + transcript.scrollHeight - priorHeight;
  previous = page.previous;
}));
window.addEventListener('chat:auth-changed', () => {
  if (busy) refreshNeeded = true;
  else void run(loadSaved);
});

form.addEventListener('chat:submit', ({detail}) => run(async () => {
  const explicitInspection = detail.inspect === true;
  const projectId = explicitInspection ? detail.projectId : chatProject?.id ?? null;
  const inspection = explicitInspection || projectId !== null;
  const userMessage = {role: 'user', content: detail.text};
  let prompt;
  let reply;
  try {
    if (inspection && !signedIn) throw new Error('Sign in as administrator to inspect a project.');
    if (inspection && !projectId) throw new Error('Select a project before starting an inspection.');
    if (signedIn && activeId === null) {
      const conversation = await savedApi('', 'POST');
      activeId = conversation.id;
    }
    prompt = addMessage(inspection ? 'You · Project inspection' : 'You', userMessage.content);
    reply = addMessage('Nemotron');
    showStatus(inspection ? 'Inspecting the active project…' : 'Waiting for Nemotron…');
    const url = signedIn ? `/api/admin/conversations/${activeId}/${explicitInspection ? 'inspect' : 'chat'}` : '/api/chat';
    const body = signedIn ? JSON.stringify({text: detail.text, projectId, ...(explicitInspection ? {
      authorizeProjectInspection: true, authorizeFileProposal: detail.authorizeFileProposal === true,
    } : {})})
      : requestBody(userMessage);
    const content = await streamReply(url, body, reply, signedIn ? activeId : null);
    if (!signedIn) {
      history.push(userMessage, {role: 'assistant', content});
      if (history.length > 40) history.splice(0, history.length - 40);
    }
  } catch (error) {
    if (reply && !reply.textContent) {
      prompt.parentElement.remove();
      reply.parentElement.remove();
      transcript.hidden = !transcript.childElementCount;
    }
    if (!input.value) input.value = userMessage.content;
    if (error.status === 401) temporaryChat();
    showStatus(error.message);
  }
  if (signedIn) {
    try { await loadSaved(); }
    catch (error) { if (error.status === 401) temporaryChat(); }
    void chatReview.open();
  }
}));

void run(loadSaved);
