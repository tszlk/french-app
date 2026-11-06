import { api } from '../api.js';
import { el, toast } from '../lib/dom.js';

function warningBanner(phase) {
  const dismiss = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Dismiss');
  const banner = el('aside', { class: 'phase-banner', role: 'status' },
    el('p', {}, phase.message),
    dismiss);
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = true;
    try {
      await api.post('/phase/dismiss');
      banner.remove();
    } catch (err) {
      toast(err.message, 'error');
      dismiss.disabled = false;
    }
  });
  return banner;
}

function completionModal(phase) {
  const result = el('div', { class: 'report-result', 'aria-live': 'polite' });
  const generate = el('button', { type: 'button', class: 'btn btn-primary' }, 'Generate learner report');
  const close = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Keep reviewing');
  const dialog = el('dialog', { class: 'phase-modal', 'aria-labelledby': 'phase-modal-title' },
    el('p', { class: 'eyebrow' }, `Phase ${phase.phase} complete`),
    el('h2', { id: 'phase-modal-title', class: 'phase-modal-title' }, phase.message),
    el('p', { class: 'muted' }, 'The report sums up your progress, weak spots and notes. Use it to plan the next phase. Your reviews keep going in the meantime.'),
    result,
    el('div', { class: 'card-actions' }, close, generate));

  generate.addEventListener('click', async () => {
    generate.disabled = true;
    generate.textContent = 'Writing the report…';
    try {
      const { mdPath, jsonPath } = await api.post('/report');
      result.replaceChildren(
        el('p', {}, 'Report written to:'),
        el('p', {}, el('code', {}, mdPath)),
        el('p', { class: 'muted small' }, 'Data: ', el('code', {}, jsonPath)));
      generate.textContent = 'Generate again';
    } catch (err) {
      toast(err.message, 'error');
      generate.textContent = 'Generate learner report';
    } finally {
      generate.disabled = false;
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  return dialog;
}

// Shows the 70% banner in `slot`, or the completion modal; the modal returns on every
// dashboard load for as long as the phase stays complete.
export function renderPhase(phase, slot) {
  slot.replaceChildren();
  if (phase?.kind === 'warn70') slot.append(warningBanner(phase));
  if (phase?.kind === 'complete') {
    const dialog = completionModal(phase);
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }
  return null;
}
