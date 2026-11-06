import { loadSeed } from './seed.js';

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’ʼ][\p{L}\p{M}\p{N}]+)*/gu;
// L'école → L' + école; aujourd'hui stays whole.
const ELISION = /^(jusqu|lorsqu|puisqu|quoiqu|qu|[cdjlmnst])['’ʼ](.+)$/iu;

// The form a word is matched on: lowercase, with a plain apostrophe.
export const wordKey = (text) => text.toLowerCase().replace(/[’ʼ]/g, "'");

function splitElision(word) {
  const m = word.match(ELISION);
  return m ? [word.slice(0, m[1].length + 1), ...splitElision(m[2])] : [word];
}

// The whole text, in order, as surface runs: words (elisions split off) and the
// spaces/punctuation between them, so joining every run's text gives the text back.
export function segment(text) {
  const runs = [];
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index), isWord: false });
    for (const word of splitElision(m[0])) runs.push({ text: word, isWord: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at), isWord: false });
  return runs;
}

export function tokens(text) {
  return segment(text).filter((run) => run.isWord).map((run) => wordKey(run.text));
}

// Every token of the seed text at `levels` (all levels when omitted): items' fr, alt_fr and
// example_fr, and drill prompts and answers.
export function knownWords(seed, levels = null) {
  const atLevel = (x) => levels === null || levels.includes(x.level);
  const known = new Set();
  const add = (text) => {
    if (typeof text === 'string') for (const token of tokens(text)) known.add(token);
  };
  for (const unit of (seed.units ?? []).filter(atLevel)) {
    for (const item of unit.items ?? []) {
      add(item.fr);
      (item.alt_fr ?? []).forEach(add);
      add(item.example_fr);
    }
  }
  for (const lesson of (seed.lessons ?? []).filter(atLevel)) {
    for (const drill of lesson.drills ?? []) {
      add(drill.prompt);
      (drill.answer ?? []).forEach(add);
    }
  }
  return known;
}

const cache = new Map();

// The known words of the seed folder `dir`, read on first use and kept in memory.
export function loadKnownWords(dir) {
  if (!cache.has(dir)) {
    const known = loadSeed(dir).then((seed) => knownWords(seed));
    known.catch(() => cache.delete(dir));
    cache.set(dir, known);
  }
  return cache.get(dir);
}
