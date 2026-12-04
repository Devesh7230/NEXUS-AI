export function diagnosticsPanel(panel, data, controls, refresh) {
  const {element, button, api} = controls;
  panel.append(element('h4', 'Reviewed Windows diagnostics'));
  if (!data.available) {
    panel.append(element('p', 'Execution is disabled until the Windows worker is installed and its SHA-256 pin matches.'));
  } else {
    panel.append(element('p', 'A diagnostic requires an active project and your approval. Output stays in this session.'));
    const choices = element('div', '', {class: 'project-actions'});
    for (const {operation, effects} of data.operations) {
      choices.append(button(effects, async () => {
        await api('diagnostics/proposals', 'POST', {operation, args: {}});
        await refresh();
      }));
    }
    panel.append(choices);
  }

  for (const item of data.history) {
    const card = element('article', '', {class: 'monitor-section'});
    const state = element('p', item.state);
    card.append(element('strong', item.effects), state,
      element('pre', item.command, {class: 'project-preview'}),
      element('p', `Working directory: ${item.cwd}`),
      element('p', `Project: ${item.project.root}`),
      element('p', `${item.permission} · approval required · ${item.timeoutMs / 1000}s timeout · ${item.network} · ${item.outputSharing}`));
    if (item.exitCode !== null) card.append(element('p', `Exit ${item.exitCode} · ${item.durationMs} ms`));
    card.append(element('p', new Date(item.createdAt).toLocaleString()));
    const cancel = button('Cancel', async () => {
      await api(`diagnostics/${item.id}/cancel`, 'POST');
      state.textContent = 'Cancellation requested. Waiting for worker confirmation.';
    });
    if (item.approvalDigest && data.available) {
      cancel.hidden = true;
      const approve = button('Approve and run', async () => {
          state.textContent = 'Validating approval…';
          cancel.hidden = false;
          try {
            const result = await api(`diagnostics/${item.id}/approve`, 'POST', {digest: item.approvalDigest});
            approve.remove();
            state.textContent = result.exitCode == null ? result.state
              : `${result.state} · exit ${result.exitCode} · ${result.durationMs} ms`;
            if (result.stdout) card.append(element('h5', 'Standard output'),
              element('pre', result.stdout, {class: 'project-preview'}));
            if (result.stderr) card.append(element('h5', 'Standard error'),
              element('pre', result.stderr, {class: 'project-preview'}));
            if (result.truncated) card.append(element('p', 'Output was truncated.'));
          } finally {
            cancel.hidden = true;
          }
        });
      card.append(element('p', `Approval expires ${new Date(item.expiresAt).toLocaleTimeString()}.`), approve, cancel);
    } else if (item.canCancel) card.append(cancel);
    panel.append(card);
  }
  panel.append(button('Refresh diagnostics', refresh));
}
