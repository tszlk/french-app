import { fsrs, generatorParameters, createEmptyCard, Rating } from 'ts-fsrs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MASTERED_STABILITY = 21;

const RATINGS = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

export function newCardState(now, { delayDays = 0 } = {}) {
  const card = createEmptyCard(now);
  return { ...card, due: new Date(now.getTime() + delayDays * DAY_MS) };
}

export function review(state, rating, now, retention = 0.9) {
  const grade = RATINGS[rating];
  if (grade === undefined) throw new Error(`unknown rating: ${rating}`);
  const scheduler = fsrs(generatorParameters({ request_retention: retention, enable_fuzz: false }));
  const { card, log } = scheduler.next(state, now, grade);
  return { state: card, log };
}

export function isMastered(states) {
  return states.length > 0 && states.every((s) => s.stability >= MASTERED_STABILITY);
}

export function toRow(state) {
  return {
    due: state.due,
    stability: state.stability,
    difficulty: state.difficulty,
    scheduled_days: state.scheduled_days,
    learning_steps: state.learning_steps,
    reps: state.reps,
    lapses: state.lapses,
    state: state.state,
    last_review: state.last_review ?? null,
  };
}

export function fromRow(row) {
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review == null ? undefined : new Date(row.last_review),
  };
}
