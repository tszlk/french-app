import { segment, wordKey } from '../public/lib/words.js';
import { loadSeed } from './seed.js';

// Shared with the reader, which splits question text the same way.
export { segment, wordKey };

export function tokens(text) {
  return segment(text).filter((run) => run.isWord).map((run) => wordKey(run.text));
}

// Every token of the seed text at `levels` (all levels when omitted): items' fr, alt_fr and
// example_fr, and exercise items' prompts, answers and options. Translate prompts are English and
// fix prompts hold a deliberate mistake, so those prompts are left out.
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
    for (const exercise of lesson.exercises ?? []) {
      const frenchPrompt = exercise.type !== 'translate' && exercise.type !== 'fix';
      for (const item of exercise.items ?? []) {
        if (frenchPrompt) add(item.prompt);
        (item.answer ?? []).forEach(add);
        (item.options ?? []).forEach(add);
      }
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
