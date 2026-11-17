export const TYPE_LABELS = {
  fill: 'Fill in the blank',
  choice: 'Multiple choice',
  conjugate: 'Conjugate',
  transform: 'Transform',
  fix: 'Spot and fix the mistake',
  order: 'Put the words in order',
  translate: 'Translate into French',
};

// Types the learner types an answer for (choice and order are tapped).
export const TYPED_TYPES = new Set(['fill', 'conjugate', 'transform', 'fix', 'translate']);

export const stars = (level) => '★'.repeat(level);

export function exerciseHeading({ position, level, type }) {
  return `Exercice ${position} · ${stars(level)} · ${TYPE_LABELS[type] ?? type}`;
}

// Order tiles: `placed` lists tile indexes in the order they were tapped.
export function tiles(options) {
  return { tiles: [...(options ?? [])], placed: [] };
}

export function placeTile(state, i) {
  if (!Number.isInteger(i) || i < 0 || i >= state.tiles.length || state.placed.includes(i)) return state;
  return { ...state, placed: [...state.placed, i] };
}

// Removes the k-th placed tile, which goes back to the pool.
export function removeTile(state, k) {
  if (!Number.isInteger(k) || k < 0 || k >= state.placed.length) return state;
  return { ...state, placed: state.placed.filter((_, j) => j !== k) };
}

export function tileAnswer(state) {
  return state.placed.map((i) => state.tiles[i]).join(' ');
}

// Exercise types whose answer is a whole sentence, not the prompt with its gap filled.
const WHOLE_ANSWER_TYPES = new Set(['transform', 'fix', 'order', 'translate']);

// The French a review card plays, or null while playing it would give the answer away.
// A filled-in drill drops its cues in brackets, such as (être), wherever they are.
export function reviewFrench(card, expected) {
  if (card.direction === 'recog') return { fr: card.prompt, audioUrl: card.audioUrl };
  if (!expected) return null;
  if (card.direction === 'prod') return { fr: expected, audioUrl: card.audioUrl };
  if (WHOLE_ANSWER_TYPES.has(card.exerciseType)) return { fr: expected, audioUrl: null };
  const fr = card.prompt.replace('___', expected).replace(/\s*\([^)]*\)/g, '').replace(/\s{2,}/g, ' ').trim();
  return { fr, audioUrl: null };
}

// The options a drill card shows under its prompt. An order prompt is already its tiles.
export function reviewOptionsLine(card) {
  if (card?.exerciseType !== 'choice' || !Array.isArray(card.options) || card.options.length === 0) return null;
  return `(${card.options.join(' / ')})`;
}
