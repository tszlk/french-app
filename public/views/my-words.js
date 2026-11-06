import { api } from '../api.js';
import { el, toast } from '../lib/dom.js';
import { parseMeanings } from '../lib/meanings.js';

// One saved word with a meanings field; Enter or Save sends PUT /api/items/:id.
function wordRow(item, { onSaved }) {
  const id = `meaning-${item.id}`;
  const input = el('input', {
    type: 'text', id, lang: 'en', autocomplete: 'off', placeholder: 'Meanings, separated by commas',
    'aria-label': `Meanings of ${item.fr}`,
  });
  const save = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save');
  const form = el('form', { class: 'my-word-form' }, input, save);
  const row = el('li', { class: 'my-word' },
    el('label', { class: 'my-word-head', for: id },
      el('span', { class: 'my-word-fr', lang: 'fr' }, item.fr),
      el('span', { class: 'tag' }, item.cefrLevel)),
    form);
  let busy = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const en = parseMeanings(input.value);
    if (en.length === 0) {
      toast('Type at least one meaning.', 'error');
      input.focus();
      return;
    }
    busy = true;
    input.disabled = true;
    save.disabled = true;
    let saved;
    try {
      saved = await api.put(`/items/${item.id}`, { en });
    } catch (err) {
      toast(err.message, 'error');
      busy = false;
      input.disabled = false;
      save.disabled = false;
      input.focus();
      return;
    }
    form.replaceWith(el('p', { class: 'my-word-saved' },
      el('span', { class: 'badge badge-done' }, 'Saved'), ' ', saved.en.join(' · '),
      el('span', { class: 'muted small' }, ' — it will come up among your new words.')));
    onSaved(row);
  });

  return { row, input };
}

// #/my-words — words saved from readings without a meaning.
export async function myWordsView(root, { signal }) {
  const items = await api.get('/items/unglossed');
  if (signal.aborted) return;

  const rows = items.map((item) => wordRow(item, {
    onSaved: (row) => {
      const next = rows.find((r) => r.row !== row && r.input.isConnected && !r.input.disabled);
      next?.input.focus();
    },
  }));

  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'My words'),
    el('p', { class: 'muted' }, 'Words you added from a reading when no meaning could be found. Give each one or more English meanings, separated by commas. Once saved, a word joins your new words.'),
    rows.length === 0
      ? el('p', { class: 'panel' }, 'Nothing to do: every word you saved has a meaning.')
      : el('ul', { class: 'my-words' }, rows.map((r) => r.row)),
    el('p', {}, el('a', { href: '#/' }, 'Back to Today'))));
  rows[0]?.input.focus();
}
