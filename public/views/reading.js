import { api } from '../api.js';
import { nextVoiceIndex, speak, stopAudio } from '../audio.js';
import { BANDS, bandIndex } from '../lib/bands.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { bandChip, creditParts, offersAdaptation } from '../lib/reading.js';
import { onTranslate } from '../lib/select-speak.js';
import { splitSentences } from '../lib/sentences.js';
import { setFeedbackContext } from './feedback.js';
import {
  lookUpPopup, MAX_SELECTION_WORDS, selectionBox, TOO_LONG, wordSpan, wordsIn, wordsText,
} from './look-up.js';
import { runAfterReading } from './reading-after.js';
import { kbd } from './review-card.js';

const SPEEDS = ['0.75', '1', '1.25'];
const ADAPT_LABEL = 'Read an adapted version';
const OFFLINE = 'The tutor is offline';

const bandLabel = (id) => BANDS[bandIndex(id)]?.label ?? id;

function creditLine(reading) {
  const parts = creditParts(reading);
  if (parts.length === 0) return null;
  return el('p', { class: 'reading-credit muted small' }, parts.flatMap((part, i) => [
    i > 0 ? ' · ' : null,
    part.href
      ? el('a', { href: part.href, target: '_blank', rel: 'noopener', lang: part.lang }, part.text)
      : el('span', { lang: part.lang }, part.text),
  ]));
}

function audioPlayer(url, signal) {
  const audio = el('audio', { controls: true, preload: 'none', src: url });
  const speed = el('select', {
    onchange: () => {
      audio.defaultPlaybackRate = Number(speed.value);
      audio.playbackRate = Number(speed.value);
    },
  }, SPEEDS.map((v) => el('option', { value: v, selected: v === '1' }, `${v}×`)));
  // A removed <audio> keeps playing.
  signal.addEventListener('abort', () => audio.pause(), { once: true });
  return el('div', { class: 'reading-audio' }, audio, el('label', { class: 'small muted' }, 'Speed ', speed));
}

// A reading (GET /api/readings/:id): tap a word or select a phrase for its meaning in the sentence,
// underlined words are new, each sentence can be heard. "I've read it" marks it read, then asks the
// questions and shows the recap (reading-after.js). `band`: the questions' band and the one an
// adapted version is written for. `after`: 'full' | 'skippable' (questions and recap can be skipped),
// or a function returning one, asked when the learner finishes reading. `inSession` leaves out the
// links that would leave the session. Resolves when done; never resolves if `signal` aborts first.
export function readingStep(root, reading, { signal, band = 'stretch', after = 'full', inSession = false }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const voiceIndex = nextVoiceIndex();
    const sentences = splitSentences(reading.words);
    let busy = false;

    const wrap = el('div', { class: 'reading-wrap' });
    const popup = lookUpPopup({ reading, host: wrap, signal: keys.signal, voiceIndex });

    const body = el('div', { class: 'reading-body', lang: 'fr' }, sentences.map((sentence, index) =>
      el('span', { class: 'sentence', 'data-index': String(index) },
        sentence.runs.map((run) => (run.isWord
          ? wordSpan(run.text, run.known ? 'word' : 'word word-new', (anchor) => popup.open({
            text: run.text, sentenceIndex: index, anchor, say: true,
          }))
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

    // ---------- header ----------

    const chip = bandChip(reading);
    const original = !inSession && reading.adaptedFrom
      ? el('a', { href: `#/reading/${reading.adaptedFrom}` }, 'Show original')
      : null;
    const adaptBtn = !inSession && offersAdaptation(reading.band, band)
      ? el('button', { type: 'button', class: 'btn-inline', disabled: true, title: 'Checking the tutor…', onclick: () => adapt() }, ADAPT_LABEL)
      : null;
    const adaptNote = el('span', { class: 'muted small', hidden: true }, 'It can take a few minutes.');
    const meta = chip || original || adaptBtn
      ? el('div', { class: 'reading-meta' }, chip ? el('span', { class: 'badge' }, chip) : null, original, adaptBtn, adaptBtn ? adaptNote : null)
      : null;

    const article = el('article', { class: 'sheet reading' },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, 'Reading'),
        el('span', { class: 'tag' }, reading.level)),
      el('h2', { class: 'reading-title', lang: 'fr' }, reading.title),
      creditLine(reading),
      meta,
      reading.audioUrl ? audioPlayer(reading.audioUrl, keys.signal) : null,
      el('p', { class: 'muted small' }, 'Tap a word, or select a phrase and press 🌐 Translate, for its meaning in the sentence. Underlined words are new to you. 🔊 reads a sentence aloud.'),
      body,
      english,
      el('div', { class: 'card-actions' }, englishBtn, doneBtn));
    const afterHost = el('div', { class: 'reading-after' });
    wrap.append(article, afterHost);

    root.replaceChildren(wrap);
    doneBtn.focus({ preventScroll: true });

    keys.signal.addEventListener('abort', () => stopAudio(), { once: true });
    onKeys(keys.signal, (e) => {
      if (e.defaultPrevented || e.target instanceof HTMLMediaElement) return;
      if (e.key === 'Enter' && !busy && !popup.isOpen() && shouldHandleKey(e, { owned: [doneBtn] })) {
        e.preventDefault();
        if (!e.repeat) done();
      }
    });
    onTranslate(() => body, keys.signal, ({ range }) => {
      const words = wordsIn(body, range);
      if (words.length === 0) return;
      if (words.length > MAX_SELECTION_WORDS) {
        toast(TOO_LONG);
        return;
      }
      const index = (word) => Number(word.closest('.sentence').dataset.index);
      popup.open({
        text: wordsText(words), sentenceIndex: index(words[0]), lastIndex: index(words.at(-1)), box: selectionBox(range),
      });
    });

    let online = false;
    let adapting = false;
    const syncAdapt = () => {
      adaptBtn.disabled = adapting || !online;
      if (online) adaptBtn.removeAttribute('title');
      else adaptBtn.title = OFFLINE;
    };
    if (adaptBtn) {
      api.get('/health').catch(() => ({ llm: false })).then(({ llm }) => {
        if (keys.signal.aborted) return;
        online = llm;
        syncAdapt();
      });
    }

    async function adapt() {
      if (adapting || !online) return;
      adapting = true;
      adaptBtn.textContent = 'Writing the adapted version…';
      adaptNote.hidden = false;
      syncAdapt();
      try {
        const result = await api.post(`/readings/${reading.id}/adapt`, { band });
        if (signal.aborted) return;
        if (result.landedBand !== result.band) toast(`Came out as ${bandLabel(result.landedBand)} (${Math.round(result.pct * 100)}%)`);
        location.hash = `#/reading/${result.id}`;
      } catch (err) {
        if (signal.aborted) return;
        toast(err.message, 'error');
        if (err.status === 503) online = false;
        adapting = false;
        adaptBtn.textContent = ADAPT_LABEL;
        adaptNote.hidden = true;
        syncAdapt();
      }
    }

    function toggleEnglish() {
      english.hidden = !english.hidden;
      englishBtn.setAttribute('aria-expanded', String(!english.hidden));
      englishBtn.textContent = english.hidden ? 'Show English' : 'Hide English';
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
      if (keys.signal.aborted) return;
      popup.close();
      doneBtn.remove();
      const mode = typeof after === 'function' ? after() : after;
      await runAfterReading(afterHost, reading, { signal: keys.signal, band, skippable: mode === 'skippable' });
      if (keys.signal.aborted) return;
      keys.abort();
      resolve();
    }
  });
}

// #/reading/<id> — a library reading on its own page.
export async function readingPageView(root, { signal, params: [id] }) {
  const [reading, settings] = await Promise.all([
    api.get(`/readings/${encodeURIComponent(id)}`),
    api.get('/settings'),
  ]);
  if (signal.aborted) return;
  setFeedbackContext({ screen: 'reading', readingId: reading.id });
  const host = el('div', {});
  const page = el('section', { class: 'page' },
    el('p', { class: 'crumbs reading-crumbs' }, el('a', { href: '#/reading' }, '← Reading')),
    host);
  root.replaceChildren(page);
  await readingStep(host, reading, { signal, band: settings.reading_band, after: 'full' });
  if (signal.aborted) return;
  const back = el('a', { class: 'btn btn-primary', href: '#/reading' }, 'Back to the library');
  page.append(el('div', { class: 'card-actions reading-wrap' }, back));
  back.focus();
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
  await readingStep(ctx.stage, reading, {
    signal: ctx.signal, band: 'stretch', after: () => (ctx.timeUp() ? 'skippable' : 'full'), inSession: true,
  });
}
