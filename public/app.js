import { api } from './api.js';
import { configureAudio } from './audio.js';
import { el } from './lib/dom.js';
import { dashboardView } from './views/dashboard.js';
import { feedbackView, mountFeedbackButton, setFeedbackContext } from './views/feedback.js';
import { lessonListView, lessonView } from './views/lesson.js';
import { sessionView } from './views/session.js';
import { settingsView } from './views/settings.js';

const HEALTH_POLL_MS = 60_000;

// views/chat.js arrives with Task 11; until then the route shows a placeholder.
async function chatView(root, ctx) {
  const mod = await import('./views/chat.js').catch(() => null);
  if (mod?.chatView) return mod.chatView(root, ctx);
  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'Role-play'),
    el('p', { class: 'muted' }, 'Café, directions and introductions with the tutor arrive in the next build.')));
}

function notFoundView(root) {
  root.replaceChildren(el('section', { class: 'page page-narrow' },
    el('h1', { class: 'page-title' }, 'Page not found'),
    el('p', {}, el('a', { href: '#/' }, 'Back to today'))));
}

const ROUTES = [
  { pattern: /^\/?$/, screen: 'dashboard', nav: '#/', view: dashboardView },
  { pattern: /^\/session$/, screen: 'session', nav: '#/', view: sessionView },
  { pattern: /^\/lessons$/, screen: 'lessons', nav: '#/lessons', view: lessonListView },
  { pattern: /^\/lesson\/([^/]+)$/, screen: 'lesson', nav: '#/lessons', view: lessonView },
  { pattern: /^\/chat$/, screen: 'chat', nav: '#/chat', view: chatView },
  { pattern: /^\/settings$/, screen: 'settings', nav: '#/settings', view: settingsView },
  { pattern: /^\/feedback$/, screen: 'feedback', nav: '#/feedback', view: feedbackView },
];

let current = null;

async function render() {
  current?.abort();
  current = new AbortController();
  const { signal } = current;
  const root = document.getElementById('view');
  const path = location.hash.replace(/^#/, '') || '/';
  let params = [];
  const route = ROUTES.find((r) => {
    const m = r.pattern.exec(path);
    if (m) params = m.slice(1).map(decodeURIComponent);
    return Boolean(m);
  });

  for (const link of document.querySelectorAll('.nav a')) {
    if (route && link.getAttribute('href') === route.nav) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  setFeedbackContext({ screen: route?.screen ?? 'unknown' });
  root.replaceChildren(el('p', { class: 'muted loading' }, 'Loading…'));
  window.scrollTo(0, 0);

  try {
    await (route ? route.view(root, { signal, params }) : notFoundView(root));
  } catch (err) {
    if (signal.aborted) return;
    root.replaceChildren(el('section', { class: 'page page-narrow' },
      el('h1', { class: 'page-title' }, 'Something went wrong'),
      el('p', { class: 'warn' }, err.message),
      el('p', {}, el('button', { type: 'button', class: 'btn btn-quiet', onclick: render }, 'Try again'))));
  }
}

async function pollHealth() {
  const pill = document.getElementById('llm-status');
  try {
    const { llm } = await api.get('/health');
    pill.dataset.state = llm ? 'on' : 'off';
    pill.textContent = llm ? 'Tutor online' : 'Tutor offline';
    pill.title = llm
      ? 'The local tutor model is reachable.'
      : 'The tutor model is unreachable: sentence answers become self-rated and role-play waits.';
  } catch {
    pill.dataset.state = 'error';
    pill.textContent = 'Server offline';
    pill.title = 'The app server is not answering. Is `npm start` still running?';
  }
}

api.get('/settings').then((s) => configureAudio({ slowRate: s.slow_rate }), () => {});
mountFeedbackButton(document.getElementById('note-host'));
window.addEventListener('hashchange', render);
render();
pollHealth();
setInterval(pollHealth, HEALTH_POLL_MS);
