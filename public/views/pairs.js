import { api } from '../api.js';
import { nextVoiceIndex, speak, stopAudio, voiceName } from '../audio.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { isSpace, shouldHandleKey } from '../lib/keys.js';
import { setFeedbackContext } from './feedback.js';
import { kbd } from './review-card.js';

// One minimal-pair trial (a PairDTO from GET /api/session: pairId, contrast, options, played):
// hear a word, pick it among its group, see ✓/✗. Resolves with { correct } once the learner
// moves on; never resolves if `signal` aborts first.
export function pairTrial(root, trial, { signal, voiceIndex, position }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    let mode = 'answer'; // answer → done
    let busy = false;
    let chosen = null;
    let correct = null;
    let playing = 0;
    let continueBtn = null;

    // Speaks the words one after another; a newer playback (or leaving) cuts the sequence short.
    async function say(...words) {
      const run = ++playing;
      for (const word of words) {
        if (run !== playing || keys.signal.aborted) return;
        await speak(word, { voiceIndex });
      }
    }
    const listen = () => (mode === 'done' && !correct ? say(trial.played, chosen) : say(trial.played));

    const optionBtns = trial.options.map((option, i) => el('button', {
      type: 'button', class: 'btn btn-quiet pair-option', onclick: () => choose(option.fr),
    }, kbd(String(i + 1)), el('span', { class: 'pair-fr', lang: 'fr' }, option.fr), el('span', { class: 'pair-en' }, option.en)));
    const replay = el('button', { type: 'button', class: 'btn btn-quiet', onclick: listen }, '🔊 Play again ', kbd('Space'));
    const feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
    const actions = el('div', { class: 'card-actions' });
    const article = el('article', { class: 'sheet card card-pairs' },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, `Ear training${position ? ` · ${position}` : ''}`),
        trial.contrast ? el('span', { class: 'tag' }, trial.contrast) : null),
      el('h2', { class: 'prompt prompt-question' }, 'Which word did you hear?'),
      el('div', { class: 'card-audio' }, replay),
      el('div', { class: 'pair-options', role: 'group', 'aria-label': 'Words' }, optionBtns),
      feedback,
      actions);

    root.replaceChildren(article);
    replay.focus();
    say(trial.played);

    onKeys(keys.signal, (e) => {
      if (!shouldHandleKey(e, { owned: [continueBtn] })) return;
      if (e.key === 'Enter') {
        if (mode !== 'done') return;
        e.preventDefault();
        if (!e.repeat) finish();
      } else if (isSpace(e)) {
        e.preventDefault();
        listen();
      } else if (!e.ctrlKey && mode === 'answer' && /^[1-9]$/.test(e.key)) {
        const option = trial.options[Number(e.key) - 1];
        if (option) {
          e.preventDefault();
          choose(option.fr);
        }
      }
    });

    async function choose(word) {
      if (busy || mode !== 'answer') return;
      busy = true;
      for (const b of optionBtns) b.disabled = true;
      let r;
      try {
        r = await api.post('/pairs/log', { pairId: trial.pairId, played: trial.played, chosen: word, voice: voiceName(voiceIndex) });
      } catch (err) {
        toast(err.message, 'error');
        busy = false;
        for (const b of optionBtns) b.disabled = false;
        return;
      }
      if (keys.signal.aborted) return;
      busy = false;
      mode = 'done';
      chosen = word;
      correct = r.correct;
      reveal();
    }

    function reveal() {
      trial.options.forEach((option, i) => {
        if (option.fr === trial.played) optionBtns[i].classList.add('pair-right');
        else if (option.fr === chosen) optionBtns[i].classList.add('pair-wrong');
      });
      const played = el('strong', { lang: 'fr' }, trial.played);
      feedback.replaceChildren(correct
        ? el('div', { class: 'verdict verdict-ok' }, el('p', { class: 'verdict-title' }, '✓ Right — ', played))
        : el('div', { class: 'verdict verdict-miss' },
          el('p', { class: 'verdict-title' }, '✗ Not quite'),
          el('p', {}, 'You heard ', played, ', not ', el('strong', { lang: 'fr' }, chosen), '. Listen to both:'),
          el('div', { class: 'pair-compare' },
            el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => say(trial.played) }, '🔊 ', el('span', { lang: 'fr' }, trial.played)),
            el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => say(chosen) }, '🔊 ', el('span', { lang: 'fr' }, chosen)))));
      replay.replaceChildren(correct ? '🔊 Play again ' : '🔊 Both again ', kbd('Space'));
      continueBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => finish() }, 'Continue ', kbd('Enter'));
      actions.replaceChildren(continueBtn);
      continueBtn.focus();
      if (!correct) say(trial.played, chosen);
    }

    function finish() {
      keys.abort();
      playing++;
      stopAudio();
      resolve({ correct });
    }
  });
}

// Session step: every trial of the day, each in a different voice from the one before.
export async function runPairs(ctx) {
  const trials = ctx.session.pairs;
  const firstVoice = nextVoiceIndex();
  for (const [i, trial] of trials.entries()) {
    if (ctx.signal.aborted) return;
    ctx.progress(`${i + 1} / ${trials.length}`);
    setFeedbackContext({ screen: 'pairs', pairId: trial.pairId, played: trial.played });
    await pairTrial(ctx.stage, trial, { signal: ctx.signal, voiceIndex: firstVoice + i, position: `${i + 1} of ${trials.length}` });
  }
}
