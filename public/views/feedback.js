import { api } from '../api.js';
import { el, toast } from '../lib/dom.js';

// What the learner is looking at; views refine it (card, item, lesson) as they change.
let context = { screen: 'dashboard' };

export function setFeedbackContext(next) {
  context = { ...next };
}

async function saveNote(text) {
  const { screen, ...ids } = context;
  return api.post('/feedback', { screen, context: { hash: location.hash || '#/', ...ids }, text });
}

function noteForm({ onSaved, onCancel, autofocus = false }) {
  const textarea = el('textarea', {
    class: 'note-input', rows: '4', maxlength: '2000', 'aria-label': 'Note',
    placeholder: 'What felt off, confusing or wrong here?',
  });
  const save = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save note');
  const form = el('form', { class: 'note-form' },
    textarea,
    el('div', { class: 'note-actions' },
      el('span', { class: 'muted small' }, onCancel ? 'Ctrl+Enter saves · Esc closes' : 'Ctrl+Enter saves'),
      onCancel ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: onCancel }, 'Cancel') : null,
      save));
  let busy = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = textarea.value.trim();
    if (!text) {
      textarea.focus();
      return;
    }
    if (busy) return;
    busy = true;
    save.disabled = true;
    try {
      const note = await saveNote(text);
      textarea.value = '';
      toast('Note saved');
      onSaved?.(note);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busy = false;
      save.disabled = false;
    }
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.ctrlKey) {
      e.preventDefault();
      form.requestSubmit();
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
    }
  });
  if (autofocus) queueMicrotask(() => textarea.focus());
  return { form, textarea };
}

// The 💬 button in the corner of every screen.
export function mountFeedbackButton(host) {
  const panel = el('div', { class: 'note-pop', hidden: true, 'data-own-keys': '', role: 'dialog', 'aria-label': 'Leave a note' });
  const button = el('button', {
    type: 'button', class: 'note-fab', 'aria-expanded': 'false', title: 'Leave a note about this screen',
    onclick: () => (panel.hidden ? open() : close()),
  }, '💬');
  let returnFocus = null;

  function open() {
    returnFocus = document.activeElement;
    const { form, textarea } = noteForm({ onSaved: close, onCancel: close });
    panel.replaceChildren(
      el('p', { class: 'note-title' }, 'Note about ', el('strong', {}, context.screen)),
      form);
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    textarea.focus();
  }

  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
  }

  host.append(panel, button);
  window.addEventListener('hashchange', () => { if (!panel.hidden) close(); });
}

// ---------- #/feedback ----------

function noteItem(note) {
  const when = new Date(note.ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return el('li', { class: 'note' },
    el('p', { class: 'note-meta' }, el('span', { class: 'badge' }, note.screen), ' ', when),
    el('p', { class: 'note-text' }, note.text));
}

export async function feedbackView(root) {
  const notes = await api.get('/feedback');
  const list = el('ol', { class: 'note-list', reversed: true }, notes.slice().reverse().map(noteItem));
  const empty = el('p', { class: 'muted', hidden: notes.length > 0 }, 'No notes yet.');
  const { form } = noteForm({
    autofocus: true,
    onSaved: (note) => {
      list.prepend(noteItem(note));
      empty.hidden = true;
    },
  });
  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'Notes'),
    el('p', { class: 'muted' }, 'Notes go into the learner report, grouped by screen, to shape the next phase.'),
    el('div', { 'data-own-keys': '' }, form),
    el('h2', { class: 'section-title' }, 'Saved notes'),
    empty,
    list));
}
