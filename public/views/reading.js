import { api } from '../api.js';
import { nextVoiceIndex, speak, stopAudio } from '../audio.js';
import { childSignal, el, onKeys, setChildren, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { splitSentences } from '../lib/sentences.js';
import { setFeedbackContext } from './feedback.js';
import { kbd } from './review-card.js';

const wordKey = (text) => text.toLowerCase().replace(/[’ʼ]/g, "'");

// A reading (GET /api/readings/:id): every word opens a gloss popup, words without a card
// are underlined, each sentence can be heard. Marked read when the learner finishes.
// Resolves then; never resolves if `signal` aborts first.
export function readingStep(root, reading, { signal }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const voiceIndex = nextVoiceIndex();
    // wordKey → { itemId, known, item? } — what we know about each word, shared by its runs.
    const words = new Map();
    for (const run of reading.words) {
      if (run.isWord && !words.has(wordKey(run.text))) words.set(wordKey(run.text), { itemId: run.itemId, known: run.known });
    }
    let popup = null;
    let busy = false;

    const body = el('div', { class: 'reading-body', lang: 'fr' }, splitSentences(reading.words).map((sentence) =>
      el('span', { class: 'sentence' },
        sentence.runs.map((run) => (run.isWord
          ? el('button', {
            type: 'button', class: run.known ? 'word' : 'word word-new', 'data-key': wordKey(run.text),
            onclick: (e) => openWord(run.text, e.currentTarget),
          }, run.text)
          : run.text)),
        el('button', {
          type: 'button', class: 'btn-inline sentence-play', title: 'Read this sentence aloud',
          'aria-label': 'Read this sentence aloud', onclick: () => speak(sentence.text, { voiceIndex }),
        }, '🔊'))));
    const english = reading.bodyEn ? el('div', { class: 'reading-en', hidden: true }, reading.bodyEn) : null;
    const englishBtn = english
      ? el('button', { type: 'button', class: 'btn btn-quiet', 'aria-expanded': 'false', onclick: () => toggleEnglish() }, 'Show English')
      : null;
    const doneBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => done() }, 'I’ve read it ', kbd('Enter'));
    const article = el('article', { class: 'sheet reading' },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, 'Reading'),
        el('span', { class: 'tag' }, reading.level)),
      el('h2', { class: 'reading-title', lang: 'fr' }, reading.title),
      el('p', { class: 'muted small' }, 'Tap a word for its meaning. Underlined words are not in your cards yet. 🔊 reads a sentence aloud.'),
      body,
      english,
      el('div', { class: 'card-actions' }, englishBtn, doneBtn));

    root.replaceChildren(article);
    doneBtn.focus({ preventScroll: true });

    keys.signal.addEventListener('abort', () => stopAudio(), { once: true });
    document.addEventListener('click', (e) => {
      if (popup && !popup.node.contains(e.target) && !e.target.closest?.('.word')) closeWord();
    }, { signal: keys.signal });
    onKeys(keys.signal, (e) => {
      if (e.key === 'Escape' && popup) {
        e.preventDefault();
        closeWord();
      } else if (e.key === 'Enter' && !popup && shouldHandleKey(e, { owned: [doneBtn] })) {
        e.preventDefault();
        if (!e.repeat) done();
      }
    });

    function toggleEnglish() {
      english.hidden = !english.hidden;
      englishBtn.setAttribute('aria-expanded', String(!english.hidden));
      englishBtn.textContent = english.hidden ? 'Show English' : 'Hide English';
    }

    function glossLine(item) {
      return item.en.length
        ? el('p', { class: 'word-gloss' }, item.en.join(' · '))
        : el('p', { class: 'word-gloss muted' }, 'No meaning saved yet.');
    }

    function openWord(text, button) {
      closeWord();
      const key = wordKey(text);
      const info = words.get(key);
      const gloss = el('div', { class: 'word-pop-body', 'aria-live': 'polite' });
      const node = el('div', { class: 'word-pop', role: 'dialog', 'aria-label': `Meaning of ${text}`, tabindex: '-1' },
        el('div', { class: 'word-pop-head' },
          el('strong', { lang: 'fr' }, text),
          el('button', { type: 'button', class: 'btn-inline', title: 'Listen', onclick: () => speak(text, { voiceIndex }) }, '🔊'),
          el('button', { type: 'button', class: 'btn-inline word-pop-close', 'aria-label': 'Close', onclick: () => closeWord() }, '×')),
        gloss);
      popup = { node, button, key };
      button.setAttribute('aria-expanded', 'true');
      article.append(node);
      place(node, button);
      node.focus({ preventScroll: true });
      speak(text, { voiceIndex });

      if (info.item) showItem(gloss, info);
      else if (info.itemId) lookUp(gloss, text, info);
      else if (info.known) gloss.replaceChildren(el('p', { class: 'muted small' }, 'Known from the course: a form of a word in its lessons and examples.'));
      else offerAdd(gloss, text, info);
    }

    function place(node, button) {
      const box = article.getBoundingClientRect();
      const word = button.getBoundingClientRect();
      const left = Math.min(word.left - box.left, box.width - node.offsetWidth - 12);
      node.style.left = `${Math.max(12, left)}px`;
      node.style.top = `${word.bottom - box.top + 6}px`;
    }

    function closeWord() {
      if (!popup) return;
      const { node, button } = popup;
      popup = null;
      node.remove();
      button.setAttribute('aria-expanded', 'false');
      if (button.isConnected && (document.activeElement === document.body || node.contains(document.activeElement))) {
        button.focus({ preventScroll: true });
      }
    }

    function stillOpen(key) {
      return popup?.key === key && !keys.signal.aborted;
    }

    function showItem(gloss, info, note) {
      setChildren(gloss,
        info.item.en.length || !note ? glossLine(info.item) : null,
        note ?? el('p', { class: 'muted small' }, status(info)));
    }

    function status({ known, item }) {
      if (known) return 'In your cards.';
      if (item.en.length === 0) return ['Saved without a meaning, so it cannot become a card yet. ', myWordsLink()];
      return 'In the course: it will come up among your new words.';
    }

    // Opens in a new tab so the session keeps its place.
    function myWordsLink() {
      return el('a', { href: '#/my-words', target: '_blank', rel: 'noopener' }, 'Add a meaning in My words');
    }

    // A word the course already has: POST add-word answers with that item and creates nothing.
    async function lookUp(gloss, text, info) {
      const key = wordKey(text);
      gloss.replaceChildren(el('p', { class: 'muted small' }, 'Looking it up…'));
      try {
        info.item = await api.post(`/readings/${reading.id}/add-word`, { text });
      } catch (err) {
        if (stillOpen(key)) gloss.replaceChildren(el('p', { class: 'warn small' }, err.message));
        return;
      }
      if (stillOpen(key)) showItem(gloss, info);
    }

    function offerAdd(gloss, text, info) {
      const add = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => addWord(gloss, text, info, add) }, 'Add to my cards');
      gloss.replaceChildren(el('p', { class: 'muted small' }, 'Not in your cards yet.'), add);
    }

    async function addWord(gloss, text, info, button) {
      if (busy) return;
      busy = true;
      button.disabled = true;
      button.textContent = 'Adding…';
      const key = wordKey(text);
      let item;
      try {
        item = await api.post(`/readings/${reading.id}/add-word`, { text });
      } catch (err) {
        toast(err.message, 'error');
        button.disabled = false;
        button.textContent = 'Add to my cards';
        return;
      } finally {
        busy = false;
      }
      info.item = item;
      info.itemId = item.itemId;
      if (!stillOpen(key)) return;
      showItem(gloss, info, el('p', { class: 'muted small' }, item.en.length
        ? 'Added: it will come up among your new words.'
        : ['Gloss unavailable, added anyway. ', myWordsLink()]));
    }

    async function done() {
      if (busy) return;
      busy = true;
      doneBtn.disabled = true;
      try {
        await api.post(`/readings/${reading.id}/read`);
      } catch (err) {
        toast(err.message, 'error');
      }
      keys.abort();
      resolve();
    }
  });
}

// Session step: today's reading.
export async function runReading(ctx) {
  const { id } = ctx.session.reading;
  setFeedbackContext({ screen: 'reading', readingId: id });
  let reading;
  try {
    reading = await api.get(`/readings/${id}`);
  } catch (err) {
    toast(`The reading could not load: ${err.message}`, 'error');
    return;
  }
  if (ctx.signal.aborted) return;
  await readingStep(ctx.stage, reading, { signal: ctx.signal });
}
