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

// The options a drill card shows under its prompt. An order prompt is already its tiles.
export function reviewOptionsLine(card) {
  if (card?.exerciseType !== 'choice' || !Array.isArray(card.options) || card.options.length === 0) return null;
  return `(${card.options.join(' / ')})`;
}
