import { api, ApiError } from '../api.js';
import { nextVoiceIndex, play, playExample, stopAudio } from '../audio.js';
import { diffHtml, hasMistakes } from '../lib/diff.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { reviewOptionsLine } from '../lib/exercises.js';
import { isSpace, shouldHandleKey } from '../lib/keys.js';

export const ACCENTS = ['é', 'è', 'ê', 'ë', 'à', 'â', 'ç', 'î', 'ï', 'ô', 'ù', 'û', 'œ'];

// Accent buttons that leave focus in the answer field; onInsert(ch) puts the letter there.
export function accentRow(onInsert) {
  return el('div', { class: 'accents', role: 'group', 'aria-label': 'Insert an accented letter' },
    ACCENTS.map((ch) => el('button', {
      type: 'button', class: 'accent-key', tabindex: '-1',
      onmousedown: (e) => e.preventDefault(), onclick: () => onInsert(ch),
    }, ch)));
}

const EYEBROW = {
  recog: 'French → English',
  prod: 'English → French',
  drill: 'Fill the gap',
};

const PLACEHOLDER = {
  en: 'Type the meaning in English',
  fr: 'Écrivez en français',
};

export const kbd = (key) => el('kbd', {}, key);

// Exercise types whose answer is a whole sentence, not the prompt with its gap filled.
const WHOLE_ANSWER_TYPES = new Set(['transform', 'fix', 'order', 'translate']);

// The French to play for this card, or null while playing it would give the answer away.
function frenchFor(card, expected) {
  if (card.direction === 'recog') return { fr: card.prompt, audioUrl: card.audioUrl };
  if (!expected) return null;
  if (card.direction === 'prod') return { fr: expected, audioUrl: card.audioUrl };
  if (WHOLE_ANSWER_TYPES.has(card.exerciseType)) return { fr: expected, audioUrl: null };
  return { fr: card.prompt.replace('___', expected).replace(/\s*\([^)]*\)\s*$/, ''), audioUrl: null };
}

function promptContent(card, filled) {
  if (card.direction !== 'drill') return [card.prompt];
  const [before, ...after] = card.prompt.split('___');
  if (after.length === 0) return [card.prompt];
  const blank = filled
    ? el('span', { class: 'blank blank-filled' }, filled)
    : el('span', { class: 'blank', 'aria-label': 'blank' }, '\u2003\u2003\u2003');
  return [before, blank, after.join('___')];
}

function exampleBlock(card, voiceIndex) {
  if (!card.exampleFr) return null;
  return el('div', { class: 'example' },
    el('p', { class: 'example-fr', lang: 'fr' },
      card.exampleFr, ' ',
      el('button', {
        type: 'button', class: 'btn-inline', title: 'Play the example',
        onclick: () => playExample(card, { voiceIndex }),
      }, '🔊')),
    card.exampleEn ? el('p', { class: 'example-en' }, card.exampleEn) : null);
}

function yourAnswer(answer, diff, final) {
  if (!answer.trim()) return el('p', { class: 'yours muted' }, 'No answer given.');
  const body = hasMistakes(diff)
    ? el('span', { class: 'diff', html: diffHtml(diff, { final }) })
    : el('span', { class: 'diff' }, answer);
  return el('p', { class: 'yours' }, el('span', { class: 'label' }, 'You wrote'), body);
}

function expectedLine(card, expected, onPlay) {
  return el('p', { class: 'expected' },
    el('span', { class: 'label' }, 'Answer'),
    el('strong', { lang: card.answerLang }, expected),
    onPlay ? el('button', { type: 'button', class: 'btn-inline', title: 'Listen (Space)', onclick: onPlay }, '🔊') : null);
}

// Shows one card and grades it through the API. Resolves with { verdict, rating } once the
// card is finished; never resolves if `signal` aborts first (the screen was left).
export function reviewCard(root, card, { signal, llmOnline = false, voiceIndex = nextVoiceIndex() } = {}) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    let attempt = 1;
    let mode = 'answer'; // answer → (rate) → done
    let busy = false;
    let started = performance.now();
    let answerMs = 0;
    let answer = '';
    let result = null;
    let continueBtn = null;

    const promptLang = card.direction === 'prod' || card.exerciseType === 'translate' ? 'en' : 'fr';
    const prompt = el('h2', { class: 'prompt', lang: promptLang }, promptContent(card));
    const optionsLine = reviewOptionsLine(card);
    const eyebrow = card.direction === 'drill' ? card.instruction ?? EYEBROW.drill : EYEBROW[card.direction] ?? card.direction;
    const input = el('input', {
      class: 'answer-input', type: 'text', lang: card.answerLang, autocomplete: 'off', autocapitalize: 'off',
      spellcheck: 'false', 'aria-label': 'Your answer', placeholder: PLACEHOLDER[card.answerLang],
    });
    const checkBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => submit() }, 'Check ', kbd('Enter'));
    const audioRow = el('div', { class: 'card-audio' },
      el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(false) }, '🔊 Listen ', kbd('Space')),
      el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(true) }, 'Slow ', kbd('S')));
    const accents = card.answerLang === 'fr' ? accentRow(insert) : null;
    const feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
    const actions = el('div', { class: 'card-actions' });
    const article = el('article', { class: `sheet card card-${card.direction}`, tabindex: '-1' },
      el('header', { class: 'card-head' },
        el('span', { class: card.instruction && card.direction === 'drill' ? 'eyebrow eyebrow-instruction' : 'eyebrow' }, eyebrow),
        card.direction === 'recog' && card.pos ? el('span', { class: 'tag' }, card.pos) : null),
      prompt,
      optionsLine ? el('p', { class: 'cue', lang: 'fr' }, optionsLine) : null,
      audioRow,
      el('div', { class: 'answer-row' }, input, checkBtn),
      accents,
      feedback,
      actions);

    root.replaceChildren(article);
    audioRow.hidden = !frenchFor(card, null);
    input.focus();
    if (card.direction === 'recog') listen(false);

    onKeys(keys.signal, (e) => {
      if (!shouldHandleKey(e, { owned: [input, checkBtn, continueBtn] })) return;
      if (e.key === 'Enter') {
        // A held Enter must not fall through to the Continue button focused after submitting.
        if (e.repeat) { e.preventDefault(); return; }
        if (mode === 'answer') { e.preventDefault(); submit(); }
        else if (mode === 'done') { e.preventDefault(); finish(); }
        return;
      }
      if (isSpace(e)) {
        e.preventDefault();
        listen(e.shiftKey);
        return;
      }
      if (e.ctrlKey) return;
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); listen(true); }
      else if (mode === 'rate' && (e.key === '1' || e.key === '2')) {
        e.preventDefault();
        rate(e.key === '1' ? 'again' : 'good');
      }
    });

    function listen(slow) {
      const source = frenchFor(card, result?.expected);
      if (source) play(source, { slow, voiceIndex });
    }

    function insert(ch) {
      if (input.disabled) return;
      input.setRangeText(ch, input.selectionStart, input.selectionEnd, 'end');
      input.focus();
    }

    function setBusy(on) {
      busy = on;
      input.disabled = on;
      checkBtn.disabled = on;
      article.setAttribute('aria-busy', String(on));
    }

    async function submit() {
      if (busy || mode !== 'answer') return;
      answer = input.value;
      answerMs = Math.round(performance.now() - started);
      setBusy(true);
      let r;
      try {
        r = await api.post('/answer', { cardId: card.cardId, answer, attempt, msTaken: answerMs });
      } catch (err) {
        toast(err.message, 'error');
        setBusy(false);
        input.focus();
        return;
      }
      if (keys.signal.aborted) return;
      busy = false;
      article.setAttribute('aria-busy', 'false');
      result = r;
      if (!r.final) retry(r);
      else if (r.verdict === 'self') askForRating(r);
      else reveal(r);
    }

    function retry(r) {
      attempt += 1;
      started = performance.now();
      feedback.replaceChildren(el('div', { class: 'verdict verdict-retry' },
        el('p', { class: 'verdict-title' }, r.verdict === 'typo' ? 'Almost' : 'Not yet — one more try'),
        r.hint ? el('p', { class: 'hint' }, r.hint) : null,
        yourAnswer(answer, r.diff, false),
        r.errorSpan ? el('p', { class: 'error-span' }, el('span', { class: 'label' }, 'Look at'), el('q', { lang: card.answerLang }, r.errorSpan)) : null));
      setBusy(false);
      input.focus();
      input.select();
    }

    function lockAnswer() {
      input.disabled = true;
      checkBtn.hidden = true;
      if (accents) accents.hidden = true;
      if (card.direction === 'drill') prompt.replaceChildren(...promptContent(card, result.expected));
      audioRow.hidden = !frenchFor(card, result.expected);
    }

    function showExample() {
      const example = exampleBlock(card, voiceIndex);
      if (example) feedback.append(example);
    }

    function reveal(r) {
      mode = 'done';
      lockAnswer();
      const ok = r.verdict === 'correct' || r.verdict === 'accent';
      const title = {
        correct: 'Correct',
        accent: 'Correct — mind the accents',
        typo: 'Nearly — counted as hard',
        wrong: 'Not quite',
      }[r.verdict] ?? r.verdict;
      const parts = [el('p', { class: 'verdict-title' }, title)];
      if (r.verdict !== 'correct') parts.push(yourAnswer(answer, r.diff, true));
      if (!ok || card.direction === 'recog') parts.push(expectedLine(card, r.expected, null));
      if (r.errorType && !ok) parts.push(el('p', { class: 'muted small' }, `Mistake type: ${r.errorType.replace('_', ' ')}`));
      const explain = el('p', { class: 'explain', hidden: true });
      const whyBtn = !ok && llmOnline
        ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => why(whyBtn, explain) }, 'Why?')
        : null;
      feedback.replaceChildren(el('div', { class: `verdict ${ok ? 'verdict-ok' : 'verdict-miss'}` }, parts, explain));
      showExample();
      continueBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => finish() }, 'Continue ', kbd('Enter'));
      actions.replaceChildren(...[whyBtn, continueBtn].filter(Boolean));
      continueBtn.focus();
      if (card.direction !== 'recog') listen(false);
    }

    function askForRating(r) {
      mode = 'rate';
      lockAnswer();
      feedback.replaceChildren(el('div', { class: 'verdict verdict-self' },
        el('p', { class: 'verdict-title' }, 'Compare with the answer'),
        el('p', { class: 'hint' }, 'The tutor could not judge this one. Rate yourself honestly.'),
        yourAnswer(answer, null, true),
        expectedLine(card, r.expected, null)));
      showExample();
      actions.replaceChildren(
        el('button', { type: 'button', class: 'btn btn-again', onclick: () => rate('again') }, 'Again ', kbd('1')),
        el('button', { type: 'button', class: 'btn btn-good', onclick: () => rate('good') }, 'Good ', kbd('2')));
      article.focus();
      if (card.direction !== 'recog') listen(false);
    }

    async function rate(rating) {
      if (busy || mode !== 'rate') return;
      busy = true;
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      try {
        await api.post('/rate', { cardId: card.cardId, rating, answer, msTaken: answerMs });
      } catch (err) {
        toast(err.message, 'error');
        busy = false;
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
        return;
      }
      result = { ...result, rating };
      busy = false;
      finish();
    }

    async function why(button, out) {
      if (busy) return;
      busy = true;
      button.disabled = true;
      try {
        const { explanation_en: text } = await api.post('/explain', { prompt: card.prompt, expected: result.expected, answer });
        out.textContent = text;
        out.hidden = false;
        button.remove();
      } catch (err) {
        if (err instanceof ApiError && err.status === 503) {
          out.textContent = 'The tutor is offline, so there is no explanation right now.';
          out.hidden = false;
          button.remove();
        } else {
          toast(err.message, 'error');
          button.disabled = false;
        }
      } finally {
        busy = false;
      }
    }

    function finish() {
      if (busy) return;
      keys.abort();
      stopAudio();
      resolve({ verdict: result.verdict, rating: result.rating });
    }
  });
}
