import {renderFileProposal} from './file-proposals.js';

const proposalTypes = {propose_file_change: 'file', propose_diagnostic: 'diagnostic'};

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  node.textContent = text;
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

async function request(path, body) {
  const response = await fetch('/api/admin/' + path, body === undefined ? {cache: 'no-store'} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  if (response.status === 204 || response.status === 202) return null;
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'Unable to review the request.'), {status: response.status});
  return result;
}

export function createChatReview(currentChatId, notify) {
  const dialog = document.getElementById('chatReviewDialog');
  const title = document.getElementById('chatReviewTitle');
  const details = document.getElementById('chatReviewDetails');
  const status = document.getElementById('chatReviewStatus');
  const later = document.getElementById('chatReviewLater');
  const actions = document.getElementById('chatReviewActions');
  const approve = document.getElementById('chatReviewApprove');
  const reject = document.getElementById('chatReviewReject');
  const reopen = document.getElementById('chatReviewPending');
  const pending = new Map();
  let current = null;
  let busy = false;

  const next = () => [...pending.values()].find(item => item.chatId === currentChatId());
  function refresh() { reopen.hidden = !next(); }

  async function open() {
    const item = next();
    if (!item || dialog.open || document.querySelector('dialog[open]')) return;
    current = {item, proposal: null};
    const opening = current;
    const file = item.type === 'file';
    title.textContent = file ? 'Review file change' : 'Review diagnostic';
    details.replaceChildren();
    status.textContent = 'Loading request…';
    actions.hidden = true;
    later.textContent = 'Later';
    dialog.showModal();
    try {
      const data = await request(file ? 'file-proposals' : 'diagnostics');
      if (current !== opening || !dialog.open || item.chatId !== currentChatId()) return;
      const proposal = (file ? data.proposals : data.history).find(row => row.id === item.id);
      if (!proposal || (!file && (!proposal.approvalDigest || !data.available))) {
        pending.delete(item.id);
        later.textContent = 'Close';
        status.textContent = 'This request is no longer available. Ask Nemotron to make a new proposal.';
        refresh();
        return;
      }
      if (file) {
        renderFileProposal(details, proposal, element);
        approve.textContent = proposal.canCreate ? 'Approve and create' : 'Approve (review only)';
        status.textContent = proposal.canCreate
          ? 'Approval creates this new file with the text shown above.'
          : 'This decision does not write to the project.';
      } else {
        details.append(element('p', proposal.effects), element('pre', proposal.command, {class: 'project-preview'}),
          element('p', `Working directory: ${proposal.cwd}`),
          element('p', `Project: ${proposal.project.root}`),
          element('p', `Timeout: ${proposal.timeoutMs / 1000}s · ${proposal.network} · ${proposal.outputSharing}`),
          element('p', `Review expires ${new Date(proposal.expiresAt).toLocaleTimeString()}.`));
        approve.textContent = 'Approve and run';
        status.textContent = 'Approval runs this fixed Windows diagnostic.';
      }
      opening.proposal = proposal;
      actions.hidden = false;
    } catch (error) {
      if (current === opening && dialog.open) status.textContent = error.message;
    }
  }

  async function decide(decision) {
    if (busy || !current?.proposal || current.item.chatId !== currentChatId()) return;
    const {item, proposal} = current;
    const file = item.type === 'file';
    busy = true;
    for (const button of [approve, reject, later]) button.disabled = true;
    status.textContent = decision === 'approve'
      ? file ? (proposal.canCreate ? 'Creating file…' : 'Recording decision…') : 'Running diagnostic…'
      : 'Recording decision…';
    try {
      const result = file ? await request(`file-proposals/${item.id}/review`, {
        decision: decision === 'approve' && proposal.canCreate ? 'create' : decision, digest: proposal.digest,
      })
        : decision === 'approve' ? await request(`diagnostics/${item.id}/approve`, {digest: proposal.approvalDigest})
          : await request(`diagnostics/${item.id}/cancel`, {});
      pending.delete(item.id);
      refresh();
      if (result && !file) {
        actions.hidden = true;
        later.textContent = 'Close';
        if (result.stdout) details.append(element('h3', 'Output'), element('pre', result.stdout, {class: 'project-preview'}));
        if (result.stderr) details.append(element('h3', 'Errors'), element('pre', result.stderr, {class: 'project-preview'}));
        status.textContent = `Diagnostic ${result.state}${result.exitCode == null ? '' : ` · exit ${result.exitCode}`}${result.truncated ? ' · output truncated' : ''}.`;
      } else {
        notify(decision === 'reject' ? 'Request rejected.' : result?.state === 'created'
          ? `Created ${result.path}.` : 'Proposal approved for review. Project files are unchanged.');
        dialog.close();
      }
    } catch (error) {
      status.textContent = error.message;
      if ([401, 409, 503].includes(error.status)) {
        actions.hidden = true;
        pending.delete(item.id);
        later.textContent = 'Close';
        refresh();
      }
    } finally {
      busy = false;
      for (const button of [approve, reject, later]) button.disabled = false;
    }
  }

  approve.addEventListener('click', () => void decide('approve'));
  reject.addEventListener('click', () => void decide('reject'));
  later.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    current = null;
    details.replaceChildren();
    refresh();
  });
  reopen.addEventListener('click', () => void open());

  return {
    capture(chatId, activity) {
      const type = proposalTypes[activity.tool];
      if (chatId === null || !type || typeof activity.proposalId !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(activity.proposalId)) return;
      pending.set(activity.proposalId, {id: activity.proposalId, type, chatId});
      refresh();
    },
    open, refresh,
    reset() {
      pending.clear();
      if (dialog.open && !busy) dialog.close();
      if (!busy) details.replaceChildren();
      refresh();
    },
  };
}
