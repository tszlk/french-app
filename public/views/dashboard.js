import { api } from '../api.js';
import { frenchVoices, voicesReady } from '../audio.js';
import { el, isTyping, onKeys } from '../lib/dom.js';
import { renderPhase } from './phase.js';
import { kbd } from './review-card.js';

export const NO_VOICE = 'No French voice installed — Settings → Time & language → Speech → Add voices → French';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function todayLine(session) {
  const reviews = session.reviews.length;
  const fresh = session.newItems.length;
  if (reviews === 0 && fresh === 0) {
    const later = session.stats.dueToday;
    return later
      ? `Nothing due right now; ${plural(later, 'card')} come${later === 1 ? 's' : ''} due later today.`
      : 'Nothing due right now. Ear training and speaking practice are still on.';
  }
  const parts = [];
  if (reviews) parts.push(el('span', {}, el('em', {}, String(reviews)), ` ${reviews === 1 ? 'card' : 'cards'} to review`));
  if (fresh) parts.push(el('span', {}, el('em', {}, String(fresh)), ` new ${fresh === 1 ? 'word' : 'words'}`));
  if (session.lesson) parts.push(el('span', {}, 'a lesson on ', el('em', {}, session.lesson.title)));
  return parts.flatMap((p, i) => (i === 0 ? [p] : [i === parts.length - 1 ? ' and ' : ', ', p])).concat('.');
}

function streakLine(days) {
  if (days === 0) return 'Study today to start a streak.';
  return `${plural(days, 'day')} in a row.`;
}

// stats.forecast (when the API provides it) is [{ day: 'YYYY-MM-DD', due }] for the next 7 local days.
function forecastPanel(stats) {
  const days = Array.isArray(stats.forecast) && stats.forecast.length
    ? stats.forecast
    : [{ day: null, due: stats.dueToday }];
  const max = Math.max(1, ...days.map((d) => d.due));
  const label = (d, i) => {
    if (i === 0) return 'Today';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'short' }).format(new Date(`${d.day}T12:00:00`));
  };
  return el('section', { class: 'panel' },
    el('h2', { class: 'section-title' }, days.length > 1 ? 'Due in the next 7 days' : 'Due today'),
    el('ol', { class: 'forecast', 'aria-label': 'Cards due per day' }, days.map((d, i) => el('li', {},
      el('span', { class: 'forecast-n' }, String(d.due)),
      el('span', { class: 'forecast-bar', style: `--h:${(d.due / max) * 100}%` }),
      el('span', { class: 'forecast-day' }, label(d, i))))));
}

function masteryPanel(levels, builtUpTo) {
  const built = levels.findIndex((l) => l.level === builtUpTo);
  return el('section', { class: 'panel' },
    el('h2', { class: 'section-title' }, 'Mastery by level'),
    el('ul', { class: 'mastery' }, levels.map((l, i) => {
      const pct = Math.round(l.pct * 100);
      const later = built !== -1 && i > built;
      return el('li', { class: later ? 'mastery-later' : '' },
        el('span', { class: 'mastery-level' }, l.level),
        el('span', { class: 'mastery-track', role: 'img', 'aria-label': `${l.level}: ${pct}% mastered` },
          el('span', { class: 'mastery-fill', style: `--w:${pct}%` })),
        el('span', { class: 'mastery-n' }, l.total ? `${pct}% · ${l.mastered}/${l.total}` : (later ? 'not built yet' : 'no items yet')));
    })));
}

function statusPanel(stats) {
  const voices = frenchVoices();
  return el('section', { class: 'panel status' },
    el('h2', { class: 'section-title' }, 'Setup'),
    el('p', {}, el('span', { class: `dot ${stats.llmOnline ? 'dot-on' : 'dot-off'}` }),
      stats.llmOnline
        ? 'Tutor online: sentence answers are judged, “Why?” explains mistakes.'
        : 'Tutor offline: sentence answers you get wrong become self-rated; role-play waits.'),
    voices.length
      ? el('p', {}, el('span', { class: 'dot dot-on' }), `French voice: ${voices[0].name}${voices.length > 1 ? ` (+${voices.length - 1} more)` : ''}`)
      : el('p', { class: 'warn' }, el('span', { class: 'dot dot-warn' }), NO_VOICE));
}

export async function dashboardView(root, { signal }) {
  const [session, { levels, phase }] = await Promise.all([api.get('/session'), api.get('/levels'), voicesReady]);
  if (signal.aborted) return;

  const start = el('a', { class: 'btn btn-primary btn-big', href: '#/session' }, 'Start session ', kbd('Enter'));
  const phaseSlot = el('div', { class: 'phase-slot' });
  const today = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());

  root.replaceChildren(el('section', { class: 'page dashboard' },
    phaseSlot,
    el('header', { class: 'hero' },
      el('p', { class: 'eyebrow', lang: 'fr' }, today),
      el('h1', { class: 'hero-line' }, todayLine(session)),
      el('div', { class: 'hero-actions' }, start, el('p', { class: 'streak' }, streakLine(session.stats.streak)))),
    el('div', { class: 'panels' },
      forecastPanel(session.stats),
      masteryPanel(levels, phase.builtUpTo),
      statusPanel(session.stats))));

  const dialog = renderPhase(phase, phaseSlot);
  signal.addEventListener('abort', () => dialog?.open && dialog.close(), { once: true });
  if (!dialog) start.focus();

  onKeys(signal, (e) => {
    if (e.key === 'Enter' && !isTyping(e) && !e.repeat && document.activeElement === document.body) {
      e.preventDefault();
      location.hash = '#/session';
    }
  });
}
