export function renderFileProposal(card, proposal, element) {
  const describe = ({encoding, lineEndings, finalNewline}) =>
    `${encoding} · ${lineEndings} · Final newline ${finalNewline ? 'present' : 'absent'}`;
  const operation = proposal.operation === 'create' ? 'Create' : 'Modify';
  card.append(element('h5', `${operation} ${proposal.path}`),
    element('p', `Project: ${proposal.project.name} (${proposal.project.root})`));
  if (proposal.before) card.append(element('p', `Before: ${describe(proposal.before)}`));
  const preview = element('pre', '', {class: 'project-preview'});
  preview.textContent = proposal.diff || 'No changed text lines. Review the file metadata above.';
  card.append(element('p', `Proposed: ${describe(proposal.after)}`), preview,
    element('p', `Review expires ${new Date(proposal.expiresAt).toLocaleTimeString()}.`));
}

export function fileProposalsPanel(panel, {proposals}, {element, button, api, status}, refresh) {
  const section = element('section', '', {class: 'monitor-section'});
  section.append(element('h4', 'File proposals'));
  if (!proposals.length) section.append(element('p', 'No pending proposals for this project and session.'));
  for (const proposal of proposals) {
    const card = element('article', '', {class: 'monitor-section'});
    renderFileProposal(card, proposal, element);
    async function review(decision) {
      try {
        const result = await api(`file-proposals/${proposal.id}/review`, 'POST', {decision, digest: proposal.digest});
        await refresh();
        if (result?.state === 'created' && status) status.textContent = `Created ${result.path}.`;
      } catch (error) {
        if (error.status === 409) await refresh();
        throw error;
      }
    }
    card.append(button(proposal.canCreate ? 'Approve and create' : 'Approve proposal (review only)',
      () => review(proposal.canCreate ? 'create' : 'approve')),
      button('Reject proposal', () => review('reject')));
    section.append(card);
  }
  section.append(button('Refresh file proposals', refresh));
  panel.append(section);
}
