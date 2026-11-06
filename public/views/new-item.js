import { play, playExample, stopAudio } from '../audio.js';
import { childSignal, el, onKeys } from '../lib/dom.js';
import { isSpace, shouldHandleKey } from '../lib/keys.js';
import { kbd } from './review-card.js';

const GENDER = { m: 'masculine', f: 'feminine' };

// The recognition card of a new item, shaped like a CardDTO from GET /api/session.
export function recogCardFromItem(item) {
  return {
    cardId: item.cardId,
    itemId: item.itemId,
    direction: 'recog',
    kind: item.kind,
    prompt: item.fr,
    answerLang: 'en',
    audioUrl: item.audioUrl,
    exampleFr: item.exampleFr,
    exampleEn: item.exampleEn,
    exampleAudioUrl: item.exampleAudioUrl,
    gender: item.gender,
    pos: item.pos,
    lessonSlug: null,
  };
}

function cue(item) {
  const parts = [item.pos, GENDER[item.gender]].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

// Presents a new item (word, meanings, example) and plays it. Resolves when the learner moves on.
export function newItemIntro(root, item, { signal, voiceIndex, position }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    const listen = (slow) => play(item, { slow, voiceIndex });
    const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => done() }, 'Test me ', kbd('Enter'));
    const where = [item.level, item.unit ? `unit ${item.unit}` : null].filter(Boolean).join(' · ');

    root.replaceChildren(el('article', { class: 'sheet card card-new' },
      el('header', { class: 'card-head' },
        el('span', { class: 'eyebrow' }, `New ${item.kind === 'phrase' ? 'phrase' : 'word'}${position ? ` · ${position}` : ''}`),
        where ? el('span', { class: 'tag' }, where) : null),
      el('h2', { class: 'prompt', lang: 'fr' }, item.fr),
      cue(item) ? el('p', { class: 'cue' }, cue(item)) : null,
      el('p', { class: 'meanings' }, item.en.join(' · ')),
      el('div', { class: 'card-audio' },
        el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(false) }, '🔊 Listen ', kbd('Space')),
        el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => listen(true) }, 'Slow ', kbd('S'))),
      item.exampleFr
        ? el('div', { class: 'example' },
          el('p', { class: 'example-fr', lang: 'fr' }, item.exampleFr, ' ',
            el('button', { type: 'button', class: 'btn-inline', title: 'Play the example', onclick: () => playExample(item, { voiceIndex }) }, '🔊')),
          item.exampleEn ? el('p', { class: 'example-en' }, item.exampleEn) : null)
        : null,
      el('div', { class: 'card-actions' }, next)));
    next.focus();
    listen(false);

    onKeys(keys.signal, (e) => {
      if (!shouldHandleKey(e, { owned: [next] })) return;
      if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) done(); }
      else if (isSpace(e)) { e.preventDefault(); listen(e.shiftKey); }
      else if (!e.ctrlKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); listen(true); }
    });

    function done() {
      keys.abort();
      stopAudio();
      resolve();
    }
  });
}
