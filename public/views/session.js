import { api } from '../api.js';
import { nextVoiceIndex, stopAudio } from '../audio.js';
import { el, formatClock, onKeys, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { reviewQueue } from '../lib/review-queue.js';
import { setFeedbackContext } from './feedback.js';
import { lessonStep } from './lesson.js';
import { newItemIntro, recogCardFromItem } from './new-item.js';
import { runPairs } from './pairs.js';
import { runReading } from './reading.js';
import { kbd, reviewCard } from './review-card.js';
import { runShadow } from './shadow.js';

// The session runs these steps in order, skipping those with nothing to do.
// Once time is up, `timed` steps start no new card, so the session moves on to ear training.
const STEPS = [
  { kind: 'lesson', label: 'Lesson', timed: true, has: (s) => Boolean(s.lesson) },
  { kind: 'new', label: 'New words', timed: true, has: (s) => s.newItems.length > 0 },
  { kind: 'reviews', label: 'Reviews', timed: true, has: (s) => s.reviews.length > 0 },
  { kind: 'pairs', label: 'Ear training', has: (s) => s.pairs.length > 0 },
  { kind: 'shadow', label: 'Shadowing', has: (s) => s.activity === 'shadow' && s.shadow.length > 0 },
  { kind: 'reading', label: 'Reading', has: (s) => s.activity === 'reading' && Boolean(s.reading) },
];

// ---------- step registry ----------
// kind → async run(ctx), resolving when the step is over. ctx has:
//   session  the GET /api/session payload
//   stage    the element to render into
//   signal   aborts when the learner leaves the session
//   timeUp() true once the session time is used up
//   llmOnline, progress(text), record({ verdict, rating }), tally
const runners = {
  lesson: runLesson,
  new: runNewItems,
  reviews: runReviews,
  pairs: runPairs,
  shadow: runShadow,
  reading: runReading,
};

// ---------- built-in steps ----------

async function runLesson(ctx) {
  const { lesson } = ctx.session;
  setFeedbackContext({ screen: 'lesson', lessonSlug: lesson.slug });
  await lessonStep(ctx.stage, lesson, { signal: ctx.signal });
}

async function runNewItems(ctx) {
  const items = ctx.session.newItems;
  for (const [i, item] of items.entries()) {
    if (ctx.signal.aborted || ctx.timeUp()) return;
    ctx.progress(`${i + 1} / ${items.length}`);
    setFeedbackContext({ screen: 'new-item', itemId: item.itemId, cardId: item.cardId });
    const voiceIndex = nextVoiceIndex();
    await newItemIntro(ctx.stage, item, { signal: ctx.signal, voiceIndex, position: `${i + 1} of ${items.length}` });
    if (ctx.signal.aborted) return;
    ctx.record(await reviewCard(ctx.stage, recogCardFromItem(item), { signal: ctx.signal, llmOnline: ctx.llmOnline, voiceIndex }));
    ctx.tally.newWords += 1;
  }
}

// A card that ends wrong comes back once at the end of the step.
async function runReviews(ctx) {
  const { queue, record } = reviewQueue(ctx.session.reviews);
  for (let i = 0; i < queue.length; i++) {
    if (ctx.signal.aborted || ctx.timeUp()) return;
    const card = queue[i];
    ctx.progress(`${i + 1} / ${queue.length}`);
    setFeedbackContext({ screen: 'review', cardId: card.cardId, itemId: card.itemId, direction: card.direction });
    const outcome = await reviewCard(ctx.stage, card, { signal: ctx.signal, llmOnline: ctx.llmOnline });
    ctx.record(outcome);
    record(card, outcome);
  }
}

// ---------- the runner ----------

function summary(tally, elapsedMs) {
  const reviewed = tally.cards;
  const pct = reviewed ? Math.round((tally.right / reviewed) * 100) : null;
  const back = el('a', { class: 'btn btn-primary', href: '#/' }, 'Back to today ', kbd('Enter'));
  const node = el('article', { class: 'sheet card summary' },
    el('header', { class: 'card-head' }, el('span', { class: 'eyebrow' }, 'Session complete')),
    el('h2', { class: 'prompt', lang: 'fr' }, reviewed ? 'Bien joué !' : 'C’est tout pour aujourd’hui.'),
    el('dl', { class: 'summary-stats' },
      el('div', {}, el('dt', {}, 'Cards'), el('dd', {}, String(reviewed))),
      el('div', {}, el('dt', {}, 'Right'), el('dd', {}, pct === null ? '—' : `${pct}%`)),
      el('div', {}, el('dt', {}, 'New words'), el('dd', {}, String(tally.newWords))),
      el('div', {}, el('dt', {}, 'Time'), el('dd', {}, formatClock(elapsedMs)))),
    el('div', { class: 'card-actions' }, back));
  return { node, back };
}

export async function sessionView(root, { signal }) {
  root.replaceChildren(el('section', { class: 'page' }, el('p', { class: 'muted loading' }, 'Preparing your session…')));
  const [session, settings] = await Promise.all([api.get('/session'), api.get('/settings')]);
  if (signal.aborted) return;

  const steps = STEPS.filter((s) => s.has(session));
  const limitMs = settings.session_minutes * 60_000;
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const tally = { cards: 0, right: 0, newWords: 0 };

  const stepPills = steps.map((s) => el('li', { class: 'step' }, s.label));
  const progress = el('span', { class: 'step-progress' });
  const timer = el('span', { class: 'timer', title: 'Elapsed / session length' });
  const stage = el('div', { class: 'stage' });
  root.replaceChildren(el('section', { class: 'page session' },
    el('div', { class: 'session-bar' },
      el('ol', { class: 'steps', 'aria-label': 'Session steps' }, stepPills),
      progress,
      timer),
    stage));

  const tick = () => {
    const over = elapsed() >= limitMs;
    timer.textContent = `${formatClock(elapsed())} / ${formatClock(limitMs)}`;
    timer.classList.toggle('timer-over', over);
  };
  tick();
  const interval = setInterval(tick, 1000);
  signal.addEventListener('abort', () => {
    clearInterval(interval);
    stopAudio();
  }, { once: true });

  const ctx = {
    session,
    stage,
    signal,
    llmOnline: session.stats.llmOnline,
    timeUp: () => elapsed() >= limitMs,
    progress: (text) => { progress.textContent = text; },
    record: ({ rating }) => {
      tally.cards += 1;
      if (rating && rating !== 'again') tally.right += 1;
    },
    tally,
  };

  let warnedTimeUp = false;
  for (const [i, step] of steps.entries()) {
    if (signal.aborted) return;
    if (step.timed && ctx.timeUp()) {
      if (!warnedTimeUp) toast('Time’s up — skipping the remaining cards.');
      warnedTimeUp = true;
      stepPills[i].classList.add('step-skipped');
      continue;
    }
    stepPills[i].setAttribute('aria-current', 'step');
    progress.textContent = '';
    await runners[step.kind](ctx);
    if (signal.aborted) return;
    stepPills[i].classList.add('step-done');
    stepPills[i].removeAttribute('aria-current');
  }

  clearInterval(interval);
  tick();
  progress.textContent = '';
  setFeedbackContext({ screen: 'session-summary' });
  const { node, back } = summary(tally, elapsed());
  stage.replaceChildren(node);
  back.focus();
  onKeys(signal, (e) => {
    if (e.key === 'Enter' && !e.repeat && shouldHandleKey(e, { owned: [back] })) {
      e.preventDefault();
      location.hash = '#/';
    }
  });
}
