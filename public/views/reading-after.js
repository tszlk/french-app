import { api } from '../api.js';
import { nextVoiceIndex } from '../audio.js';
import { childSignal, el, onKeys, setChildren, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { boldParts, scoreAnswers, scoreLine } from '../lib/reading.js';
import { onTranslate } from '../lib/select-speak.js';
import { segment } from '../lib/words.js';
import {
  lookUpPopup, MAX_SELECTION_WORDS, selectionBox, TOO_LONG, wordSpan, wordsIn, wordsText,
} from './look-up.js';
import { kbd } from './review-card.js';

const OPTION_KEYS = ['1', '2', '3', '4'];
const EVIDENCE = 'sentence-evidence';

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// A step's sheet under the reading; focused (tabindex -1) when its content changes.
function stepSheet(root, label) {
  const sheet = el('article', { class: 'sheet after-step', tabindex: '-1', 'aria-label': label });
  root.replaceChildren(sheet);
  return sheet;
}

// Focus `sheet` and bring its top into view (the text above it is long).
function present(sheet) {
  sheet.focus({ preventScroll: true });
  sheet.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
}

const head = (text) => el('header', { class: 'card-head' }, el('span', { class: 'eyebrow' }, text));

// After "I've read it" (spec §6.3): the comprehension questions, then the recap of the look-ups.
// `skippable` (the session's time is up) adds Skip to both. Resolves when both are done or skipped;
// never resolves if `signal` aborts first.
export async function runAfterReading(root, reading, { signal, band, skippable }) {
  await questionsStep(root, reading, { signal, band, skippable });
  if (signal.aborted) return;
  await recapStep(root, reading, { signal, skippable });
}

// ---------- questions ----------

function evidenceSentence(root, index) {
  const scope = root.closest('.reading-wrap') ?? document;
  return scope.querySelector(`.reading-body .sentence[data-index="${index}"]`);
}

function clearEvidence(root) {
  const scope = root.closest('.reading-wrap') ?? document;
  for (const node of scope.querySelectorAll(`.${EVIDENCE}`)) node.classList.remove(EVIDENCE);
}

function showEvidence(root, index) {
  clearEvidence(root);
  const sentence = evidenceSentence(root, index);
  if (!sentence) return;
  sentence.classList.add(EVIDENCE);
  const box = sentence.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight) {
    sentence.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }
}

function questionsStep(root, reading, { signal, band, skippable }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const popup = lookUpPopup({ reading, host: root, signal: keys.signal, voiceIndex: nextVoiceIndex() });
    const sheet = stepSheet(root, 'Questions');
    // Any popup of the reading view, the text's or a question's.
    const popupOpen = () => (root.closest('.reading-wrap') ?? root).querySelector('.word-pop') !== null;
    // What Enter presses, and the current question's state.
    let primary = null;
    let current = null;

    const finish = () => {
      clearEvidence(root);
      keys.abort();
      resolve();
    };
    const skipButton = () => (skippable
      ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: finish }, 'Skip')
      : null);

    // Off while a popup is open: a digit would pick an answer that cannot be taken back.
    onKeys(keys.signal, (e) => {
      if (e.defaultPrevented || popupOpen()) return;
      if (e.key === 'Enter' && primary && !primary.hidden && shouldHandleKey(e, { owned: [primary] })) {
        e.preventDefault();
        if (!e.repeat) primary.click();
      } else if (current && !current.answered && OPTION_KEYS.includes(e.key) && !e.ctrlKey && shouldHandleKey(e)) {
        e.preventDefault();
        current.choose(OPTION_KEYS.indexOf(e.key));
      }
    });
    onTranslate(() => current?.text ?? null, keys.signal, ({ range }) => {
      const words = wordsIn(current.text, range);
      if (words.length === 0) return;
      if (words.length > MAX_SELECTION_WORDS) {
        toast(TOO_LONG);
        return;
      }
      openInQuestion(wordsText(words), { box: selectionBox(range) });
    });

    // A French question's word or phrase, looked up in the question (POST /lookup { questionId }).
    function openInQuestion(text, where) {
      popup.open({ text, questionId: current.question.id, ...where });
    }

    load();

    async function load() {
      primary = null;
      setChildren(sheet, head('Questions'),
        el('p', { class: 'muted', role: 'status' }, 'Writing questions…'),
        el('div', { class: 'card-actions' }, skipButton()));
      present(sheet);
      let data;
      try {
        data = await api.get(`/readings/${reading.id}/questions?band=${encodeURIComponent(band)}`);
      } catch (err) {
        if (keys.signal.aborted) return;
        const retry = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => load() }, 'Try again');
        setChildren(sheet, head('Questions'),
          el('p', { class: 'warn', role: 'alert' }, err.message),
          el('div', { class: 'card-actions' },
            el('button', { type: 'button', class: 'btn btn-quiet', onclick: finish }, 'Skip'), retry));
        retry.focus();
        return;
      }
      if (keys.signal.aborted) return;
      if (data.questions.length === 0) {
        if (data.offline) toast('The questions need the tutor, so they are skipped this time.');
        finish();
        return;
      }
      ask(data.questions);
    }

    function ask(questions) {
      const choices = [];
      show(0);

      function show(n) {
        const q = questions[n];
        const fr = q.lang === 'fr';
        const text = el('p', { class: 'question-text', lang: fr ? 'fr' : 'en' }, fr
          ? segment(q.question).map((run) => (run.isWord
            ? wordSpan(run.text, 'word', (anchor) => openInQuestion(run.text, { anchor, say: true }))
            : run.text))
          : q.question);
        const questionEn = fr && q.questionEn ? el('p', { class: 'question-en muted', lang: 'en', hidden: true }, q.questionEn) : null;
        const optionsEn = [];
        const options = q.options.map((option, k) => {
          const en = fr && q.optionsEn?.[k] ? el('span', { class: 'option-en', lang: 'en', hidden: true }, q.optionsEn[k]) : null;
          if (en) optionsEn.push(en);
          return el('button', { type: 'button', class: 'btn btn-quiet option', onclick: () => choose(k) },
            kbd(OPTION_KEYS[k]),
            el('span', { class: 'option-text', lang: fr ? 'fr' : null }, option),
            en);
        });
        const enToggle = questionEn ? el('button', {
          type: 'button', class: 'btn-inline question-en-toggle', 'aria-pressed': 'false',
          title: 'Show the question and answers in English', onclick: () => toggleEnglish(),
        }, 'EN') : null;
        const verdict = el('div', { class: 'question-verdict', 'aria-live': 'polite' });
        const last = n + 1 === questions.length;
        const next = el('button', { type: 'button', class: 'btn btn-primary', hidden: true, onclick: () => (last ? score() : show(n + 1)) },
          last ? 'See my score ' : 'Next ', kbd('Enter'));

        popup.close();
        current = { question: q, text, answered: false, choose };
        primary = next;
        setChildren(sheet,
          head(`Question ${n + 1} of ${questions.length}`),
          el('div', { class: 'question-head' }, text, enToggle),
          questionEn,
          el('div', { class: 'options', role: 'group', 'aria-label': 'Answers' }, options),
          verdict,
          el('div', { class: 'card-actions' }, skipButton(), next));
        present(sheet);

        function toggleEnglish() {
          const shown = questionEn.hidden;
          questionEn.hidden = !shown;
          for (const en of optionsEn) en.hidden = !shown;
          enToggle.setAttribute('aria-pressed', String(shown));
        }

        function choose(k) {
          if (current.answered) return;
          current.answered = true;
          choices[n] = k;
          const right = k === q.answer;
          options.forEach((button, j) => {
            button.disabled = true;
            if (j === q.answer) button.classList.add('option-right');
          });
          if (!right) options[k].classList.add('option-wrong');
          setChildren(verdict, el('p', { class: right ? 'verdict-ok-text' : 'verdict-miss-text' },
            right ? 'Right.' : ['Not quite. The answer is ', el('q', { lang: fr ? 'fr' : null }, q.options[q.answer]), '.']),
          el('p', { class: 'muted small' }, 'The sentence that says so is highlighted in the text.'));
          showEvidence(root, q.evidenceSentence);
          next.hidden = false;
          next.focus({ preventScroll: true });
        }
      }

      async function score() {
        const result = scoreAnswers(questions, choices);
        current = null;
        primary = null;
        popup.close();
        clearEvidence(root);
        try {
          await api.post(`/readings/${reading.id}/attempt`, { band, ...result });
        } catch (err) {
          if (keys.signal.aborted) return;
          toast(err.message, 'error');
        }
        if (keys.signal.aborted) return;
        const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: finish }, 'Continue ', kbd('Enter'));
        primary = next;
        setChildren(sheet, head('Your score'),
          el('p', { class: 'score-line' }, scoreLine(result)),
          el('div', { class: 'card-actions' }, next));
        present(sheet);
        next.focus({ preventScroll: true });
      }
    }
  });
}

// ---------- recap ----------

function recapStep(root, reading, { signal, skippable }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const sheet = stepSheet(root, 'Words you looked up');
    let primary = null;

    // The recap stays on the page; its buttons that move on go.
    const finish = () => {
      for (const actions of sheet.querySelectorAll('.card-actions')) actions.remove();
      keys.abort();
      resolve();
    };

    onKeys(keys.signal, (e) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Enter' && primary && !primary.disabled && shouldHandleKey(e, { owned: [primary] })) {
        e.preventDefault();
        if (!e.repeat) primary.click();
      }
    });

    load();

    async function load() {
      setChildren(sheet, head('Words you looked up'), el('p', { class: 'muted', role: 'status' }, 'Loading your look-ups…'));
      let data;
      try {
        data = await api.get(`/readings/${reading.id}/recap`);
      } catch (err) {
        if (keys.signal.aborted) return;
        const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: finish }, 'Continue ', kbd('Enter'));
        primary = next;
        setChildren(sheet, head('Words you looked up'),
          el('p', { class: 'warn', role: 'alert' }, err.message),
          el('div', { class: 'card-actions' }, next));
        next.focus();
        return;
      }
      if (keys.signal.aborted) return;
      if (data.lookups.length === 0) {
        sheet.remove();
        finish();
        return;
      }
      show(data.lookups);
    }

    function show(lookups) {
      const rows = lookups.map((lookup) => recapRow(reading, lookup, () => sync()));
      let added = false;
      const add = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => (added ? finish() : addTicked()) });
      const skip = skippable ? el('button', { type: 'button', class: 'btn btn-quiet', onclick: finish }, 'Skip') : null;
      const result = el('div', { class: 'recap-result', role: 'status' });
      const ticked = () => rows.filter((row) => row.box.checked && !row.box.disabled);
      primary = add;

      // Nothing ticked: the button moves on instead.
      function sync() {
        setChildren(add, !added && ticked().length ? 'Add to my cards ' : 'Continue ', kbd('Enter'));
      }
      sync();

      setChildren(sheet, head('Words you looked up'),
        el('p', { class: 'muted small' }, 'Reveal each meaning and say whether you knew it. Ticked words go to your cards.'),
        el('ul', { class: 'recap-list' }, rows.map((row) => row.node)),
        result,
        el('div', { class: 'card-actions' }, skip, add));
      present(sheet);

      async function addTicked() {
        const chosen = ticked();
        if (chosen.length === 0) return finish();
        add.disabled = true;
        setChildren(add, 'Adding…');
        let counts;
        try {
          counts = await api.post(`/readings/${reading.id}/recap/add`, { lookupIds: chosen.map((row) => row.lookup.id) });
        } catch (err) {
          if (keys.signal.aborted) return;
          toast(err.message, 'error');
          add.disabled = false;
          sync();
          return;
        }
        if (keys.signal.aborted) return;
        for (const row of chosen) row.markAdded();
        setChildren(result,
          el('p', {}, `${counts.added + counts.queued} added — they come first among your new words (${counts.newPerDay} a day)`),
          counts.withoutMeaning > 0
            ? el('p', {}, `${counts.withoutMeaning} need a meaning in `,
              el('a', { href: '#/my-words', target: '_blank', rel: 'noopener' }, 'My words'))
            : null,
          counts.alreadyCarded > 0 ? el('p', { class: 'muted small' }, `${counts.alreadyCarded} already in your cards`) : null);
        skip?.remove();
        added = true;
        add.disabled = false;
        sync();
        add.focus();
      }
    }
  });
}

// One look-up of the recap: its sentence with the selection in bold, Reveal → the meaning and
// Knew it / Didn't, and the tick that adds it to the cards.
function recapRow(reading, lookup, changed) {
  const done = lookup.added || lookup.alreadyCarded;
  const box = el('input', {
    type: 'checkbox', checked: lookup.preselected, disabled: done,
    'aria-label': `Add “${lookup.text}” to my cards`, onchange: changed,
  });
  const status = el('span', { class: 'recap-status muted small' },
    lookup.added ? 'Added' : lookup.alreadyCarded ? 'Already in your cards' : null);
  const sentence = el('p', { class: 'recap-sentence', lang: 'fr' },
    boldParts(lookup.sentenceFr, lookup.text).map((part) => (part.bold ? el('strong', {}, part.text) : part.text)));

  const marks = ['knew', 'didnt'].map((result) => el('button', {
    type: 'button', class: 'btn btn-quiet recap-mark', 'aria-pressed': String(lookup.recapResult === result),
    onclick: () => mark(result),
  }, result === 'knew' ? 'Knew it' : 'Didn’t'));
  const meaning = el('div', { class: 'recap-meaning', hidden: true },
    lookup.meaningEn ? el('p', { class: 'word-gloss' }, lookup.meaningEn) : el('p', { class: 'muted' }, 'Meaning needs the tutor'),
    lookup.noteEn ? el('p', { class: 'muted small' }, lookup.noteEn) : null,
    el('div', { class: 'recap-marks', role: 'group', 'aria-label': 'Did you know it?' }, marks));
  const reveal = el('button', {
    type: 'button', class: 'btn btn-quiet recap-reveal',
    onclick: () => {
      meaning.hidden = false;
      reveal.remove();
      marks[0].focus();
    },
  }, 'Reveal');

  async function mark(result) {
    for (const button of marks) button.disabled = true;
    try {
      await api.post(`/readings/${reading.id}/recap/result`, { lookupId: lookup.id, result });
    } catch (err) {
      toast(err.message, 'error');
      return;
    } finally {
      for (const button of marks) button.disabled = false;
    }
    lookup.recapResult = result;
    marks.forEach((button, i) => button.setAttribute('aria-pressed', String(['knew', 'didnt'][i] === result)));
    if (!box.disabled) {
      box.checked = result === 'didnt';
      changed();
    }
  }

  const node = el('li', { class: 'recap-row' },
    el('label', { class: 'recap-tick' }, box),
    el('div', { class: 'recap-main' }, sentence, el('div', { class: 'recap-actions' }, reveal, status), meaning));

  return {
    node,
    box,
    lookup,
    markAdded() {
      box.disabled = true;
      box.checked = true;
      status.textContent = 'Added';
    },
  };
}
