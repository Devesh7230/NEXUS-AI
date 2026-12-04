import './chat.css';

const form = document.getElementById('composerForm');
const input = document.getElementById('composerInput');
const transcript = document.getElementById('chatTranscript');
const status = document.getElementById('chatStatus');
const controls = document.getElementById('savedChatControls');
const picker = document.getElementById('conversationPicker');
const create = document.getElementById('newConversation');
const older = document.getElementById('olderMessages');
const inspect = document.getElementById('inspectProject');
const history = [];
const encoder = new TextEncoder();
let signedIn = false;
let activeId = null;
let previous = null;
let busy = false;
let refreshNeeded = false;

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

async function streamReply(url, body, reply) {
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
      if (event.done) return text;
      if (event.activity) {
        const labels = {
          list_project_directory: 'List directory', count_project_files: 'Count files',
          search_project_files: 'Search project', read_project_file: 'Read file', unknown: 'Unknown tool',
          propose_diagnostic: 'Propose diagnostic',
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

async function savedApi(path = '', method = 'GET') {
  const response = await fetch('/api/admin/conversations' + path, method === 'GET' ? {} : {
    method, headers: {'Content-Type': 'application/json'}, body: '{}',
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

function renderPicker(list) {
  picker.replaceChildren();
  if (list.activeId === null) picker.add(new Option('No conversation selected', ''));
  for (const conversation of list.conversations) picker.add(new Option(conversation.title, conversation.id));
  picker.value = list.activeId ?? '';
}

async function loadSaved() {
  const list = await savedApi();
  const page = list.activeId === null ? {turns: [], previous: null} : await savedApi(`/${list.activeId}/turns`);
  signedIn = true;
  activeId = list.activeId;
  previous = page.previous;
  renderPicker(list);
  clearTranscript();
  renderTurns(page.turns);
}

function temporaryChat() {
  if (signedIn) {
    clearTranscript();
    for (const message of history) addMessage(message.role === 'user' ? 'You' : 'Nemotron', message.content);
  }
  signedIn = false;
  activeId = null;
  previous = null;
  picker.replaceChildren();
}

function updateControls() {
  controls.hidden = !signedIn;
  older.hidden = previous === null;
  picker.disabled = busy;
  create.disabled = busy;
  older.disabled = busy;
  inspect.disabled = !signedIn || busy || !input.value.trim();
}

async function run(action) {
  if (busy) return;
  busy = true;
  form.dataset.busy = 'true';
  input.readOnly = true;
  input.dispatchEvent(new Event('input'));
  try {
    await action();
  } catch (error) {
    if (error.status === 401) temporaryChat();
    else showStatus(error.message);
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
inspect.addEventListener('click', () => {
  const text = input.value.trim();
  if (busy || !signedIn || !text) return;
  input.value = '';
  input.dispatchEvent(new Event('input'));
  form.dispatchEvent(new CustomEvent('chat:submit', {detail: {text, inspect: true}}));
});
create.addEventListener('click', () => run(async () => {
  await savedApi('', 'POST');
  await loadSaved();
  showStatus('');
}));
picker.addEventListener('change', () => run(async () => {
  const id = Number(picker.value);
  if (!id) return;
  await savedApi(`/${id}/active`, 'PUT');
  await loadSaved();
  showStatus('');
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
  const inspection = detail.inspect === true;
  const userMessage = {role: 'user', content: detail.text};
  let prompt;
  let reply;
  try {
    if (inspection && !signedIn) throw new Error('Sign in as administrator to inspect a project.');
    if (signedIn && activeId === null) {
      const conversation = await savedApi('', 'POST');
      activeId = conversation.id;
      picker.add(new Option(conversation.title, conversation.id));
      picker.value = conversation.id;
    }
    prompt = addMessage(inspection ? 'You · Project inspection' : 'You', userMessage.content);
    reply = addMessage('Nemotron');
    showStatus(inspection ? 'Inspecting the active project…' : 'Waiting for Nemotron…');
    const url = signedIn ? `/api/admin/conversations/${activeId}/${inspection ? 'inspect' : 'chat'}` : '/api/chat';
    const body = signedIn ? JSON.stringify({text: detail.text, ...(inspection ? {authorizeProjectInspection: true} : {})})
      : requestBody(userMessage);
    const content = await streamReply(url, body, reply);
    if (!signedIn) {
      history.push(userMessage, {role: 'assistant', content});
      if (history.length > 40) history.splice(0, history.length - 40);
    }
    if (!inspection) showStatus('');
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
  }
}));

void run(loadSaved);
