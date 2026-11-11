import { api } from './api.js';
import { configureAudio } from './audio.js';
import { el } from './lib/dom.js';
import { installSelectSpeak } from './lib/select-speak.js';
import { chatView } from './views/chat.js';
import { dashboardView } from './views/dashboard.js';
import { feedbackView, mountFeedbackButton, setFeedbackContext } from './views/feedback.js';
import { lessonListView, lessonView } from './views/lesson.js';
import { libraryView } from './views/library.js';
import { myWordsView } from './views/my-words.js';
import { placementView } from './views/placement.js';
import { readingPageView } from './views/reading.js';
import { sessionView } from './views/session.js';
import { settingsView } from './views/settings.js';

const HEALTH_POLL_MS = 60_000;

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
  { pattern: /^\/reading$/, screen: 'library', nav: '#/reading', view: libraryView },
  { pattern: /^\/reading\/([^/]+)$/, screen: 'reading', nav: '#/reading', view: readingPageView },
  { pattern: /^\/chat$/, screen: 'chat', nav: '#/chat', view: chatView },
  { pattern: /^\/settings$/, screen: 'settings', nav: '#/settings', view: settingsView },
  { pattern: /^\/feedback$/, screen: 'feedback', nav: '#/feedback', view: feedbackView },
  { pattern: /^\/placement\/([^/]+)$/, screen: 'placement', nav: '#/', view: placementView },
  { pattern: /^\/my-words$/, screen: 'my-words', nav: '#/', view: myWordsView },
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
    const { llm, llmModel } = await api.get('/health');
    pill.dataset.state = llm ? 'on' : 'off';
    pill.textContent = llm ? 'Tutor online' : 'Tutor offline';
    pill.title = llm
      ? `The tutor model${llmModel ? ` (${llmModel})` : ''} is reachable.`
      : 'No tutor model is reachable: sentence answers become self-rated and role-play waits.';
  } catch {
    pill.dataset.state = 'error';
    pill.textContent = 'Server offline';
    pill.title = 'The app server is not answering. Is `npm start` still running?';
  }
}

// The skip link's #view would be routed as a page; move focus there without touching the hash.
document.querySelector('.skip-link').addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('view').focus();
});

api.get('/settings').then((s) => configureAudio({ slowRate: s.slow_rate }), () => {});
mountFeedbackButton(document.getElementById('note-host'));
installSelectSpeak();
window.addEventListener('hashchange', render);
render();
pollHealth();
setInterval(pollHealth, HEALTH_POLL_MS);
