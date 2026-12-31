import { api } from '../api.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { renderMarkdown } from '../lib/markdown.js';
import { enableTapToHear } from '../lib/speakable.js';
import { exerciseSection, practiceSection } from './exercises.js';
import { setFeedbackContext } from './feedback.js';
import { kbd } from './review-card.js';

// ---------- pieces shared with the session ----------

function lessonSheet(lesson, ...footer) {
  const prose = el('div', { class: 'prose', 'data-select-speak': true, html: renderMarkdown(lesson.bodyMd) });
  enableTapToHear(prose);
  return el('article', { class: 'sheet lesson' },
    el('header', { class: 'card-head' },
      el('span', { class: 'eyebrow' }, 'Lesson'),
      el('span', { class: 'tag' }, [lesson.level, lesson.unit ? `unit ${lesson.unit}` : null].filter(Boolean).join(' · '))),
    el('p', { class: 'muted small' }, 'Tap a French example to hear it, or highlight any text and press 🔊 Listen or 🌐 Translate.'),
    prose,
    footer.length ? el('div', { class: 'card-actions' }, footer) : null);
}

async function markSeen(slug) {
  try {
    await api.post(`/lessons/${encodeURIComponent(slug)}/seen`);
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

// Session step: the unit's lesson, marked read when the learner moves on.
export function lessonStep(root, lesson, { signal }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    let busy = false;
    const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => done() }, 'Got it — start the words ', kbd('Enter'));
    root.replaceChildren(lessonSheet(lesson, next));
    next.focus({ preventScroll: true });
    onKeys(keys.signal, (e) => {
      if (e.key === 'Enter' && shouldHandleKey(e, { owned: [next] })) {
        e.preventDefault();
        if (!e.repeat) done();
      }
    });
    async function done() {
      if (busy) return;
      busy = true;
      next.disabled = true;
      await markSeen(lesson.slug);
      keys.abort();
      resolve();
    }
  });
}

// ---------- back to top ----------

const TOP_BUTTON_AFTER_PX = 400;

// A button at the bottom left that appears once the page is scrolled down.
function backToTop(signal) {
  const button = el('button', {
    type: 'button', class: 'to-top', title: 'Back to the top', 'aria-label': 'Back to the top', hidden: true,
    onclick: () => {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
    },
  }, '↑');
  const update = () => { button.hidden = window.scrollY < TOP_BUTTON_AFTER_PX; };
  window.addEventListener('scroll', update, { passive: true, signal });
  requestAnimationFrame(update);
  return button;
}

// ---------- #/lessons ----------

const LEVEL_NAMES = {
  A1: 'Beginner', A2: 'Elementary', B1: 'Intermediate', B2: 'Upper intermediate', C1: 'Advanced', C2: 'Mastery',
};

export async function lessonListView(root, { signal }) {
  const lessons = await api.get('/lessons');
  const byLevel = Map.groupBy(lessons, (l) => l.level);
  root.replaceChildren(el('section', { class: 'page' },
    el('h1', { class: 'page-title' }, 'Lessons'),
    byLevel.size > 1
      ? el('nav', { class: 'level-jump', 'aria-label': 'Jump to a level' }, [...byLevel.keys()].map((level) => el('a', {
        href: `#/lessons`,
        onclick: (e) => {
          e.preventDefault();
          document.getElementById(`level-${level}`)?.scrollIntoView({ block: 'start' });
        },
      }, level)))
      : null,
    lessons.length === 0
      ? el('p', { class: 'muted' }, 'No lessons yet. Lessons come with the seed content; run `npm run seed` to load it.')
      : [...byLevel].map(([level, list]) => el('section', { class: 'lesson-group', id: `level-${level}` },
        el('h2', { class: 'section-title' }, LEVEL_NAMES[level] ? `${level} · ${LEVEL_NAMES[level]}` : level),
        el('ol', { class: 'lesson-list' }, list.map((l, i) => el('li', {},
          el('a', { href: `#/lesson/${encodeURIComponent(l.slug)}` },
            el('span', { class: 'lesson-unit' }, [String(i + 1).padStart(2, '0'), l.unit ? `unit ${l.unit}` : null].filter(Boolean).join(' · ')),
            el('span', { class: 'lesson-title' }, l.title),
            el('span', { class: 'lesson-badges' },
              l.exercisesTotal > 0
                ? el('span', { class: l.exercisesDone === l.exercisesTotal ? 'badge badge-done' : 'badge' },
                  `${l.exercisesDone}/${l.exercisesTotal} exercises`)
                : null,
              el('span', { class: l.seen ? 'badge badge-done' : 'badge' }, l.seen ? 'Read' : 'New'))))))))));
  root.append(backToTop(signal));
}

// ---------- #/lesson/:slug ----------

function exerciseList(lesson) {
  if (lesson.exercises.length === 0) return null;
  return el('section', { class: 'exercises' },
    el('h2', { class: 'section-title' }, 'Exercises'),
    el('p', { class: 'muted small' }, 'Answer every item, then press Check. Your answers also come up in your reviews.'),
    lesson.exercises.map((exercise) => exerciseSection(exercise)),
    practiceSection(lesson));
}

export async function lessonView(root, { signal, params: [slug] }) {
  const lesson = await api.get(`/lessons/${encodeURIComponent(slug)}`);
  setFeedbackContext({ screen: 'lesson', lessonSlug: lesson.slug });
  const mark = el('button', {
    type: 'button', class: 'btn btn-quiet',
    onclick: async () => {
      mark.disabled = true;
      if (await markSeen(lesson.slug)) mark.textContent = 'Marked as read';
      else mark.disabled = false;
    },
  }, 'Mark as read');
  root.replaceChildren(el('section', { class: 'page' },
    el('p', { class: 'crumbs' }, el('a', { href: '#/lessons' }, '← All lessons')),
    lessonSheet(lesson, mark),
    exerciseList(lesson)),
  backToTop(signal));
}
