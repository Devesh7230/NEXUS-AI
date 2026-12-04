import './chat.css';

const form = document.getElementById('composerForm');
const input = document.getElementById('composerInput');
const send = document.getElementById('sendBtn');
const transcript = document.getElementById('chatTranscript');
const status = document.getElementById('chatStatus');
const history = [];
const encoder = new TextEncoder();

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

async function streamReply(userMessage, reply) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: requestBody(userMessage),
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
  form.dataset.busy = 'true';
  input.readOnly = true;
  send.disabled = true;
  const userMessage = {role: 'user', content: detail.text};
  const prompt = addMessage('You', userMessage.content);
  const reply = addMessage('Nemotron');
  showStatus('Waiting for Nemotron…');
  try {
    const content = await streamReply(userMessage, reply);
    history.push(userMessage, {role: 'assistant', content});
    if (history.length > 40) history.splice(0, history.length - 40);
    showStatus('');
  } catch (error) {
    if (!reply.textContent) {
      prompt.parentElement.remove();
      reply.parentElement.remove();
      transcript.hidden = !transcript.childElementCount;
    }
    if (!input.value) input.value = userMessage.content;
    showStatus(error.message);
  } finally {
    delete form.dataset.busy;
    input.readOnly = false;
    input.dispatchEvent(new Event('input'));
  }
});
