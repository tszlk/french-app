import { api } from '../api.js';
import { nextVoiceIndex, play, stopAudio } from '../audio.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { isSpace, shouldHandleKey } from '../lib/keys.js';
import { summarisePlacement } from '../lib/placement.js';
import { setFeedbackContext } from './feedback.js';
import { ACCENTS, kbd } from './review-card.js';

const LANGUAGE = { en: 'English', fr: 'French' };
const DIRECTION = { recog: 'French → English', prod: 'English → French' };

const promptLang = (q) => (q.direction === 'recog' ? 'fr' : 'en');

// A screen with one primary action on Enter. Resolves when it is taken; never if `signal` aborts.
function screen(root, article, button, signal) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    root.replaceChildren(article);
    button.focus({ preventScroll: true });
    const go = () => {
      keys.abort();
      resolve();
    };
    button.addEventListener('click', go, { signal: keys.signal });
    onKeys(keys.signal, (e) => {
      if (e.key === 'Enter' && shouldHandleKey(e, { owned: [button] })) {
        e.preventDefault();
        if (!e.repeat) go();
      }
    });
  });
}

function intro(root, level, count, signal) {
  const start = el('button', { type: 'button', class: 'btn btn-primary' }, 'Start ', kbd('Enter'));
  return screen(root, el('article', { class: 'sheet card' },
    el('header', { class: 'card-head' },
      el('span', { class: 'eyebrow' }, 'Placement check'),
      el('span', { class: 'tag' }, level)),
    el('h2', { class: 'prompt prompt-question' }, `The ${level} placement check`),
    el('p', {}, `${count} questions from ${level}, one at a time. Some show a French word to put into English, others an English word to put into French; each says which language to type.`),
    el('p', {}, 'You see no answers until the end. Leave a question blank if you don’t know it. You pass with 80% correct.'),
    el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet', href: '#/' }, 'Not now'), start)), start, signal);
}

// One question; resolves with the typed answer, never if `signal` aborts.
function ask(root, q, { signal, position, total, voiceIndex }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const recog = q.direction === 'recog';
    const last = position === total;
    const listen = (slow) => { if (recog) play({ fr: q.prompt, audioUrl: q.audioUrl }, { slow, voiceIndex }); };

    const input = el('input', {
      class: 'answer-input', type: 'text', lang: q.answerLang, autocomplete: 'off', autocapitalize: 'off',
      spellcheck: 'false', 'aria-label': `Your answer in ${LANGUAGE[q.answerLang]}`, placeholder: `Answer in ${LANGUAGE[q.answerLang]}`,
    });
    const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => done() }, last ? 'Finish ' : 'Next ', kbd('Enter'));
    const accents = q.answerLang === 'fr'
      ? el('div', { class: 'accents', role: 'group', 'aria-label': 'Insert an accented letter' },
        ACCENTS.map((ch) => el('button', {
          type: 'button', class: 'accent-key', tabindex: '-1',
          onmousedown: (e) => e.preventDefault(), onclick: () => insert(ch),
        }, ch)))
      : null;

    root.replaceChildren(el('article', { class: `sheet card card-${q.direction}` },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, `Question ${position} of ${total}`),
        el('span', { class: 'tag' }, DIRECTION[q.direction] ?? q.direction)),
      el('h2', { class: 'prompt', lang: promptLang(q) }, q.prompt),
      recog
        ? el('div', { class: 'card-audio' },
          el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(false) }, '🔊 Listen ', kbd('Space')),
          el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(true) }, 'Slow ', kbd('S')))
        : null,
      el('p', { class: 'answer-lang' }, 'Type your answer in ', el('strong', {}, LANGUAGE[q.answerLang])),
      el('div', { class: 'answer-row' }, input, next),
      accents));
    input.focus();
    listen(false);

    keys.signal.addEventListener('abort', () => stopAudio(), { once: true });
    onKeys(keys.signal, (e) => {
      if (!shouldHandleKey(e, { owned: [input, next] })) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat) done();
      } else if (recog && isSpace(e)) {
        e.preventDefault();
        listen(e.shiftKey);
      } else if (recog && !e.ctrlKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        listen(true);
      }
    });

    function insert(ch) {
      input.setRangeText(ch, input.selectionStart, input.selectionEnd, 'end');
      input.focus();
    }

    function done() {
      if (keys.signal.aborted) return;
      keys.abort();
      resolve(input.value);
    }
  });
}

// POSTs the answers, offering a retry on failure. Resolves with the result; never if `signal` aborts.
async function submit(root, level, questions, answers, signal) {
  const body = { answers: questions.map((q, i) => ({ itemId: q.itemId, direction: q.direction, answer: answers[i] })) };
  for (;;) {
    root.replaceChildren(el('p', { class: 'muted loading' }, 'Checking your answers…'));
    try {
      const result = await api.post(`/placement/${encodeURIComponent(level)}`, body);
      if (signal.aborted) return new Promise(() => {});
      return result;
    } catch (err) {
      if (signal.aborted) return new Promise(() => {});
      toast(err.message, 'error');
      const retry = el('button', { type: 'button', class: 'btn btn-primary' }, 'Try again ', kbd('Enter'));
      await screen(root, el('article', { class: 'sheet card' },
        el('p', { class: 'warn' }, 'Your answers could not be checked: ', err.message),
        el('div', { class: 'card-actions' }, retry)), retry, signal);
    }
  }
}

function resultRow(row) {
  const answer = row.answer.trim()
    ? el('span', { class: 'placement-answer', lang: row.answerLang }, row.answer)
    : el('span', { class: 'muted' }, 'no answer');
  return el('li', { class: row.correct ? 'placement-row placement-ok' : 'placement-row placement-miss' },
    el('span', { class: 'placement-mark', 'aria-label': row.correct ? 'correct' : 'wrong' }, row.correct ? '✓' : '✗'),
    el('span', { class: 'placement-prompt', lang: row.direction === 'recog' ? 'fr' : 'en' }, row.prompt),
    el('span', { class: 'placement-detail' },
      el('span', { class: 'label' }, 'You wrote'), answer, el('br'),
      el('span', { class: 'label' }, 'Answer'), el('strong', { lang: row.answerLang }, row.expected)));
}

function results(root, level, summary, { signal, retake }) {
  const back = el('a', { class: 'btn btn-primary', href: '#/' }, 'Back to Today ', kbd('Enter'));
  const again = summary.passed ? null : el('button', { type: 'button', class: 'btn btn-quiet' }, 'Take it again');
  const keys = childSignal(signal);
  root.replaceChildren(el('article', { class: 'sheet card' },
    el('header', { class: 'card-head' },
      el('span', { class: 'eyebrow' }, 'Placement check'),
      el('span', { class: 'tag' }, level)),
    el('h2', { class: 'prompt' }, `${summary.pct}%`),
    el('div', { class: `verdict ${summary.passed ? 'verdict-ok' : 'verdict-miss'}`, role: 'status' },
      el('p', { class: 'verdict-title' }, summary.title),
      el('p', {}, summary.scoreLine),
      el('p', {}, summary.note)),
    el('div', { class: 'card-actions' }, again, back),
    el('h3', { class: 'section-title placement-list-title' }, 'Your answers'),
    el('ol', { class: 'placement-list' }, summary.rows.map(resultRow))));
  back.focus({ preventScroll: true });
  onKeys(keys.signal, (e) => {
    if (e.key === 'Enter' && !e.repeat && shouldHandleKey(e, { owned: [back] })) {
      e.preventDefault();
      keys.abort();
      location.hash = '#/';
    }
  });
  // One retake per click: a double click must not start two checks.
  if (again) {
    again.addEventListener('click', () => {
      again.disabled = true;
      keys.abort();
      retake();
    }, { once: true, signal: keys.signal });
  }
}

// #/placement/:level — the level's placement check: typed answers, results at the end.
export async function placementView(root, { signal, params: [level] }) {
  setFeedbackContext({ screen: 'placement', level });
  const questions = await api.get(`/placement/${encodeURIComponent(level)}`);
  if (signal.aborted) return;
  const page = el('section', { class: 'page' });
  root.replaceChildren(page);

  if (questions.length === 0) {
    page.append(el('h1', { class: 'page-title' }, `${level} placement check`),
      el('p', { class: 'muted' }, `There are no ${level} words to ask about yet.`),
      el('p', {}, el('a', { href: '#/' }, 'Back to Today')));
    return;
  }

  await intro(page, level, questions.length, signal);
  const voiceIndex = nextVoiceIndex();
  const answers = [];
  for (const [i, q] of questions.entries()) {
    answers.push(await ask(page, q, { signal, position: i + 1, total: questions.length, voiceIndex }));
  }
  const result = await submit(page, level, questions, answers, signal);
  results(page, level, summarisePlacement(level, questions, answers, result), {
    signal,
    retake: () => {
      window.scrollTo(0, 0);
      placementView(root, { signal, params: [level] }).catch((err) => toast(err.message, 'error'));
    },
  });
}
