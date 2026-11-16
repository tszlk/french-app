import { api } from '../api.js';
import { BANDS, bandIndex } from '../lib/bands.js';
import { el, toast } from '../lib/dom.js';

const SOURCES = [
  { id: 'all', label: 'All' },
  { id: 'stories', label: 'Stories' },
  { id: 'articles', label: 'Articles' },
  { id: 'classics', label: 'Classics' },
  { id: 'tutor', label: 'Tutor' },
];

const SOURCE_BADGES = {
  storybooks: 'Storybooks', storyweaver: 'StoryWeaver', vikidia: 'Vikidia', wikisource: 'Classique', llm: 'Tuteur', curated: 'Carnet',
};
const FRENCH_BADGES = new Set(['Classique', 'Tuteur', 'Adapté']);

const MAX_TOPIC = 80;
const STORY_LABEL = 'Write me a story';
const OFFLINE = 'The tutor is offline';
const NOT_IMPORTED = 'Run npm run import:readings first: the word list it downloads is needed to check difficulty.';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (pct) => `${Math.round(pct * 100)}%`;
const bandLabel = (id) => BANDS[bandIndex(id)]?.label ?? id;

function sourceBadge(reading) {
  const label = reading.source === 'llm' && reading.adaptedFrom ? 'Adapté' : SOURCE_BADGES[reading.source] ?? reading.source;
  return el('span', { class: 'badge', lang: FRENCH_BADGES.has(label) ? 'fr' : null }, label);
}

function readingRow(r) {
  const meta = [`${r.words} words · ~${r.minutes} min`, `${percent(r.pct)} known`, plural(r.newWords, 'new word'), r.sourceLevel];
  return el('li', {}, el('a', { class: 'library-row', href: `#/reading/${r.id}` },
    el('span', { class: 'library-head' },
      el('span', { class: 'library-title', lang: 'fr' }, r.title),
      sourceBadge(r)),
    el('span', { class: 'library-meta muted small' }, meta.filter(Boolean).join(' · ')),
    el('span', { class: 'library-marks' },
      r.hasAudio ? el('span', { role: 'img', 'aria-label': 'Native recording', title: 'Native recording' }, '🎧') : null,
      r.read ? el('span', { class: 'library-read', role: 'img', 'aria-label': 'Read', title: 'Read' }, '✓') : null)));
}

const press = (buttons, items, id) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(items[i].id === id)));

// #/reading — the texts in the chosen difficulty band, and stories written by the tutor on request.
export async function libraryView(root, { signal }) {
  const first = await api.get('/library?source=all');
  if (signal.aborted) return;

  let band = first.band;
  let source = 'all';
  let seq = 0;
  let saving = Promise.resolve();

  const bandButtons = BANDS.map((b) => el('button', {
    type: 'button', 'aria-pressed': String(b.id === band), onclick: () => chooseBand(b.id),
  }, el('span', {}, b.label), el('span', { class: 'segmented-sub' }, b.range)));
  const sourceButtons = SOURCES.map((s) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(s.id === source), onclick: () => chooseSource(s.id),
  }, s.label));

  // ---------- Write me a story ----------

  const topic = el('input', {
    type: 'text', maxlength: String(MAX_TOPIC), autocomplete: 'off',
    placeholder: 'A topic, if you like', 'aria-label': 'Story topic (optional)',
  });
  const write = el('button', { type: 'submit', class: 'btn btn-primary', disabled: true, title: 'Checking the tutor…' }, STORY_LABEL);
  const storyForm = el('form', { class: 'story-form' }, topic, write);
  const storyBox = el('div', { class: 'story-box' }, storyForm,
    el('p', { class: 'muted small' }, 'The tutor writes a new text for this band. It can take a few minutes.'));
  // Before npm run import:readings there is nothing to list, and a story's band cannot be checked.
  const imported = first.imported !== false;
  let online = false;
  let busy = false;

  const syncWrite = () => {
    write.disabled = busy || !online || !imported;
    if (!imported) write.title = NOT_IMPORTED;
    else if (online) write.removeAttribute('title');
    else write.title = OFFLINE;
  };

  // The LLM probe can take a few seconds; the list does not wait for it.
  api.get('/health').catch(() => ({ llm: false })).then(({ llm }) => {
    if (signal.aborted) return;
    online = llm;
    syncWrite();
  });

  storyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !online || !imported) return;
    busy = true;
    topic.disabled = true;
    write.textContent = 'Writing your story…';
    syncWrite();
    try {
      const story = await api.post('/library/story', { band, topic: topic.value.trim() || undefined });
      if (signal.aborted) return;
      if (story.landedBand !== story.band) toast(`Came out as ${bandLabel(story.landedBand)} (${percent(story.pct)})`);
      location.hash = `#/reading/${story.id}`;
    } catch (err) {
      if (signal.aborted) return;
      toast(err.message, 'error');
      if (err.status === 503) online = false;
      busy = false;
      topic.disabled = false;
      write.textContent = STORY_LABEL;
      syncWrite();
    }
  });

  // ---------- the list ----------

  const storySlot = el('div', {});
  const results = el('div', { class: 'library-results' });

  function show({ readings, nearest }) {
    if (readings.length > 0) {
      storySlot.append(storyBox);
      results.replaceChildren(el('ul', { class: 'library-list' }, readings.map(readingRow)));
      return;
    }
    const showNearest = nearest && el('button', {
      type: 'button', class: 'btn btn-quiet',
      onclick: () => {
        chooseBand(nearest.band);
        bandButtons[bandIndex(nearest.band)].focus();
      },
    }, `Show ${bandLabel(nearest.band)} (${nearest.count})`);
    results.replaceChildren(el('div', { class: 'panel library-empty' },
      el('p', {}, 'Nothing at this level yet.'),
      showNearest,
      storyBox));
  }

  // Only the latest request is shown.
  async function load() {
    const mine = ++seq;
    results.setAttribute('aria-busy', 'true');
    let data;
    try {
      data = await api.get(`/library?band=${encodeURIComponent(band)}&source=${encodeURIComponent(source)}`);
    } catch (err) {
      if (signal.aborted || mine !== seq) return;
      results.removeAttribute('aria-busy');
      toast(err.message, 'error');
      return;
    }
    if (signal.aborted || mine !== seq) return;
    results.removeAttribute('aria-busy');
    show(data);
  }

  function chooseBand(id) {
    if (id === band) return;
    band = id;
    press(bandButtons, BANDS, band);
    // Saved in order, so the last choice is the one kept.
    saving = saving.then(() => api.put('/settings', { reading_band: id }))
      .catch((err) => { if (!signal.aborted) toast(err.message, 'error'); });
    load();
  }

  function chooseSource(id) {
    if (id === source) return;
    source = id;
    press(sourceButtons, SOURCES, source);
    load();
  }

  if (!imported) {
    syncWrite();
    storyBox.append(el('p', { class: 'muted small' }, NOT_IMPORTED));
    root.replaceChildren(el('section', { class: 'page page-narrow' },
      el('h1', { class: 'page-title' }, 'Reading'),
      el('div', { class: 'panel library-empty' },
        el('p', {}, 'The library is empty until you run ', el('code', {}, 'npm run import:readings'), ' in the terminal.'),
        storyBox)));
    return;
  }

  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'Reading'),
    el('p', { class: 'muted' }, 'Pick a band by the share of a text’s words you already know.'),
    el('div', { class: 'library-controls' },
      el('div', { class: 'segmented', role: 'group', 'aria-label': 'Difficulty' }, bandButtons),
      el('div', { class: 'chips', role: 'group', 'aria-label': 'Source' }, sourceButtons)),
    storySlot,
    results));
  show(first);
}
