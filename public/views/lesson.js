import { api } from '../api.js';
import { childSignal, el, onKeys, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { renderMarkdown } from '../lib/markdown.js';
import { enableTapToHear } from '../lib/speakable.js';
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
    el('p', { class: 'muted small' }, 'Tap a French example to hear it, or highlight any text and press 🔊.'),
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

// ---------- #/lessons ----------

export async function lessonListView(root) {
  const lessons = await api.get('/lessons');
  const byLevel = Map.groupBy(lessons, (l) => l.level);
  root.replaceChildren(el('section', { class: 'page' },
    el('h1', { class: 'page-title' }, 'Lessons'),
    lessons.length === 0
      ? el('p', { class: 'muted' }, 'No lessons yet. Lessons come with the seed content; run `npm run seed` to load it.')
      : [...byLevel].map(([level, list]) => el('section', { class: 'lesson-group' },
        el('h2', { class: 'section-title' }, level),
        el('ol', { class: 'lesson-list' }, list.map((l) => el('li', {},
          el('a', { href: `#/lesson/${encodeURIComponent(l.slug)}` },
            el('span', { class: 'lesson-unit' }, l.unit ? `Unit ${l.unit}` : '—'),
            el('span', { class: 'lesson-title' }, l.title),
            el('span', { class: l.seen ? 'badge badge-done' : 'badge' }, l.seen ? 'Read' : 'New')))))))));
}

// ---------- #/lesson/:slug ----------

function drillList(drills) {
  if (drills.length === 0) return null;
  return el('section', { class: 'drills' },
    el('h2', { class: 'section-title' }, 'Practice'),
    el('p', { class: 'muted small' }, 'These drills also come up in your reviews. Try each one in your head, then reveal.'),
    el('ol', { class: 'drill-list' }, drills.map((d) => {
      const answer = el('span', { class: 'drill-answer', hidden: true },
        el('strong', { lang: 'fr' }, d.answers.join(' / ')), d.en ? ` — ${d.en}` : '');
      const reveal = el('button', {
        type: 'button', class: 'btn-inline',
        onclick: () => { answer.hidden = false; reveal.remove(); },
      }, 'Reveal');
      return el('li', {}, el('span', { lang: 'fr' }, d.prompt), ' ', reveal, answer);
    })));
}

export async function lessonView(root, { params: [slug] }) {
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
    drillList(lesson.drills)));
}
