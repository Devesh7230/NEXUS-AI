import './terminal.css';
import {currentChatProject} from './chat.js';
import {terminalPreview} from './terminal-preview.js';

const dialog = document.getElementById('terminalDialog');
const launcher = document.getElementById('launchTerminal');
const directory = document.getElementById('terminalDirectory');
const expiry = document.getElementById('terminalExpiry');
const status = document.getElementById('terminalStatus');
const notice = document.getElementById('terminalNotice');
const demo = document.getElementById('terminalDemo');
const run = document.getElementById('runTerminalDemo');
const cancel = document.getElementById('cancelTerminalDemo');
const clear = document.getElementById('clearTerminalOutput');
const newSession = document.getElementById('newTerminalSession');
const output = document.getElementById('terminalOutput');
const history = document.getElementById('terminalHistory');
const preview = terminalPreview({onChange: render});

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function render() {
  const {session, running} = preview;
  if (!session) {
    for (const node of [directory, expiry, status, notice, output, history]) node.replaceChildren();
    return;
  }
  setText(directory, session.project ? `Working directory: ${session.project.root}` : 'Working directory: no project linked to this chat');
  setText(expiry, `Session expires ${new Date(session.expiresAt).toLocaleString()}`);
  const warning = session.expired ? 'Preview session expired.' : session.warning ? 'Preview session expires within five minutes.' : '';
  setText(notice, dialog.open ? '' : warning);
  const state = session.state;
  setText(status, session.expired ? warning : warning ? `${state} · ${warning}` : state);
  run.disabled = running || session.expired;
  demo.disabled = running || session.expired;
  cancel.disabled = !running;
  newSession.disabled = running;
  clear.disabled = !preview.output.length;

  const atEnd = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
  // Keep existing log nodes so assistive technology only announces new lines.
  while (output.firstChild && !preview.output.includes(output.firstChild.entry)) output.firstChild.remove();
  let line = output.lastChild?.entry ? preview.output.indexOf(output.lastChild.entry) + 1 : 0;
  for (; line < preview.output.length; line++) {
    const entry = preview.output[line];
    const item = document.createElement('span');
    item.entry = entry;
    item.textContent = entry.text + '\n';
    item.classList.toggle('terminal-error', entry.error);
    output.append(item);
  }
  if (atEnd) output.scrollTop = output.scrollHeight;

  if (history.firstChild?.entry !== preview.history[0]) {
    history.replaceChildren(...preview.history.map(entry => {
      const item = document.createElement('li');
      item.entry = entry;
      item.textContent = `${new Date(entry.finishedAt).toLocaleTimeString()} · ${entry.state} · ${entry.command}`;
      if (entry.directory) item.title = entry.directory;
      return item;
    }));
  }
}

launcher.addEventListener('click', () => {
  if (dialog.open) return;
  dialog.showModal();
  if (!preview.session) preview.start(currentChatProject());
  else {
    preview.sync();
    render();
  }
});
document.getElementById('closeTerminal').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  render();
  launcher.focus();
});
run.addEventListener('click', () => preview.run(demo.value));
cancel.addEventListener('click', () => preview.cancel());
clear.addEventListener('click', () => preview.clear());
newSession.addEventListener('click', () => preview.start(currentChatProject()));
window.addEventListener('chat:session-ended', () => {
  if (!preview.session?.project) return;
  preview.reset();
  if (dialog.open) dialog.close();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) preview.sync();
});
