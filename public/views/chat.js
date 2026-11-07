import { api, ApiError } from '../api.js';
import { nextVoiceIndex, speak, stopAudio } from '../audio.js';
import { el, toast } from '../lib/dom.js';
import { setFeedbackContext } from './feedback.js';

const MAX_TEXT = 500;
const STORE_KEY = 'carnet.chat';

const OFFLINE_TEXT = 'Role-play needs the local tutor model, and it is not answering right now. '
  + 'Reviews still work: sentence answers you get wrong become self-rated. '
  + 'Start the model server, then check again.';

function stored() {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORE_KEY));
    return value && typeof value.scenarioId === 'string' && Number.isInteger(value.sessionId) ? value : null;
  } catch {
    return null;
  }
}

function store(value) {
  if (value) sessionStorage.setItem(STORE_KEY, JSON.stringify(value));
  else sessionStorage.removeItem(STORE_KEY);
}

async function llmOnline() {
  try {
    return (await api.get('/health')).llm === true;
  } catch {
    return false;
  }
}

function listenButton(text, voiceIndex, label = 'Listen') {
  return el('button', { type: 'button', class: 'btn-inline', title: label, 'aria-label': label, onclick: () => speak(text, { voiceIndex }) }, '🔊');
}

function correctionBlock(correction, voiceIndex) {
  if (!correction?.has_error) return null;
  return el('div', { class: 'msg-correction' },
    el('p', {},
      el('span', { class: 'label' }, 'Better'),
      correction.corrected ? el('strong', { lang: 'fr' }, correction.corrected) : el('span', { class: 'muted' }, '—'),
      correction.corrected ? listenButton(correction.corrected, voiceIndex, 'Listen to the correction') : null,
      correction.error_type ? el('span', { class: 'badge' }, correction.error_type.replace('_', ' ')) : null),
    correction.explanation_en ? el('p', { class: 'msg-explain' }, correction.explanation_en) : null);
}

// The learner's lines (and their corrections) are read in their own voice, not the tutor's.
function userMessage(text, correction, voiceIndex) {
  const node = el('li', { class: 'msg msg-user' },
    el('p', { class: 'msg-text', lang: 'fr' }, text),
    el('div', { class: 'msg-tools' }, listenButton(text, voiceIndex, 'Listen to your message')));
  const setCorrection = (c) => {
    node.querySelector('.msg-correction')?.remove();
    const block = correctionBlock(c, voiceIndex);
    if (block) node.append(block);
  };
  setCorrection(correction);
  return { node, setCorrection };
}

function botMessage(fr, en, voiceIndex) {
  const english = en ? el('p', { class: 'msg-en', hidden: true }, en) : null;
  const toggle = english
    ? el('button', {
      type: 'button', class: 'btn-inline', 'aria-expanded': 'false',
      onclick: () => {
        english.hidden = !english.hidden;
        toggle.setAttribute('aria-expanded', String(!english.hidden));
        toggle.textContent = english.hidden ? 'Show English' : 'Hide English';
      },
    }, 'Show English')
    : null;
  return el('li', { class: 'msg msg-bot' },
    el('p', { class: 'msg-text', lang: 'fr' }, fr),
    el('div', { class: 'msg-tools' },
      listenButton(fr, voiceIndex),
      toggle),
    english);
}

export async function chatView(root, { signal }) {
  const [scenarios, online] = await Promise.all([api.get('/scenarios'), llmOnline()]);
  if (signal.aborted) return;
  signal.addEventListener('abort', () => stopAudio(), { once: true });

  const voiceIndex = nextVoiceIndex();
  const userVoiceIndex = nextVoiceIndex();
  let isOnline = online;
  let scenario = null;
  let sessionId = null;
  let busy = false;

  const offline = el('div', { class: 'verdict verdict-retry chat-offline', role: 'status' },
    el('p', { class: 'verdict-title' }, 'The tutor is offline'),
    el('p', {}, OFFLINE_TEXT),
    el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => recheck() }, 'Check again'));

  const picker = el('section', { class: 'scenario-picker' },
    el('h2', { class: 'section-title' }, 'Choose a scene'),
    scenarios.length === 0
      ? el('p', { class: 'muted' }, 'No scenarios yet. They come with the seed content (seed/scenarios.json).')
      : el('ul', { class: 'scenario-list' }, scenarios.map((s) => el('li', {},
        el('button', { type: 'button', class: 'scenario', onclick: () => start(s) },
          el('span', { class: 'scenario-title' }, s.title),
          el('span', { class: 'scenario-setup' }, s.setup_en),
          el('span', { class: 'badge' }, s.level))))));

  const log = el('ol', { class: 'chat-log', 'aria-live': 'polite' });
  const input = el('input', {
    type: 'text', class: 'chat-input', lang: 'fr', maxlength: String(MAX_TEXT), autocomplete: 'off',
    'aria-label': 'Your message in French', placeholder: 'Écrivez en français…',
  });
  const send = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Send');
  const form = el('form', { class: 'chat-form', onsubmit: (e) => { e.preventDefault(); submit(); } }, input, send);
  const title = el('h2', { class: 'chat-title' });
  const setup = el('p', { class: 'muted' });
  const conversation = el('article', { class: 'sheet chat', hidden: true },
    el('header', { class: 'card-head' },
      el('span', { class: 'eyebrow' }, 'Role-play'),
      el('span', { class: 'chat-head-actions' },
        el('button', { type: 'button', class: 'btn-inline', onclick: () => restart() }, 'New conversation'),
        el('button', { type: 'button', class: 'btn-inline', onclick: () => leave() }, 'Change scene'))),
    title,
    setup,
    log,
    form);

  root.replaceChildren(el('section', { class: 'page page-narrow chat-page' },
    el('h1', { class: 'page-title' }, 'Role-play'),
    el('p', { class: 'muted' }, 'Talk with the tutor in French. Each message you send comes back with a reply and, when needed, a correction.'),
    offline,
    picker,
    conversation));
  render();

  const saved = stored();
  const savedScenario = saved && scenarios.find((s) => s.id === saved.scenarioId);
  if (savedScenario) await resume(savedScenario, saved.sessionId);

  function render() {
    offline.hidden = isOnline;
    for (const b of picker.querySelectorAll('button')) b.disabled = !isOnline;
    picker.hidden = Boolean(scenario);
    conversation.hidden = !scenario;
    input.disabled = !isOnline || busy;
    send.disabled = !isOnline || busy;
    setFeedbackContext({ screen: 'chat', scenarioId: scenario?.id, chatSessionId: sessionId ?? undefined });
  }

  function open(s) {
    scenario = s;
    title.textContent = s.title;
    setup.textContent = s.setup_en;
    log.replaceChildren(el('li', { class: 'msg-hint muted small' }, 'Start in French — say hello to the ', el('span', { lang: 'fr' }, s.bot_role_fr), '.'));
    render();
  }

  function start(s) {
    sessionId = null;
    store(null);
    open(s);
    input.focus();
  }

  async function resume(s, id) {
    let messages;
    try {
      ({ messages } = await api.get(`/chat/${id}`));
    } catch {
      store(null);
      return;
    }
    if (signal.aborted) return;
    sessionId = id;
    open(s);
    if (messages.length) log.replaceChildren();
    for (const m of messages) {
      log.append(m.role === 'user' ? userMessage(m.content, m.correction, userVoiceIndex).node : botMessage(m.content, m.contentEn, voiceIndex));
    }
    log.lastElementChild?.scrollIntoView({ block: 'nearest' });
    if (isOnline) input.focus();
  }

  function restart() {
    stopAudio();
    start(scenario);
  }

  function leave() {
    stopAudio();
    scenario = null;
    sessionId = null;
    store(null);
    render();
  }

  async function recheck() {
    isOnline = await llmOnline();
    if (signal.aborted) return;
    render();
    if (!isOnline) toast('The tutor is still offline.');
    else if (scenario) input.focus();
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || busy || !isOnline || !scenario) return;
    busy = true;
    stopAudio();
    const mine = userMessage(text, null, userVoiceIndex);
    const typing = el('li', { class: 'msg msg-bot msg-typing muted' }, 'The tutor is typing…');
    log.querySelector('.msg-hint')?.remove();
    log.append(mine.node, typing);
    typing.scrollIntoView({ block: 'nearest' });
    input.value = '';
    render();

    let reply;
    try {
      reply = await api.post('/chat', { sessionId, scenarioId: scenario.id, text });
    } catch (err) {
      if (signal.aborted) return;
      // Nothing was stored: take the message back so it can be sent again.
      mine.node.remove();
      typing.remove();
      input.value = text;
      busy = false;
      if (err instanceof ApiError && err.status === 503) {
        isOnline = false;
        toast('The tutor went offline, so your message was not sent.', 'error');
      } else {
        toast(err.message, 'error');
      }
      render();
      if (isOnline) input.focus();
      else offline.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    if (signal.aborted) return;
    busy = false;
    sessionId = reply.sessionId;
    store({ scenarioId: scenario.id, sessionId });
    typing.remove();
    mine.setCorrection(reply.correction);
    const bot = botMessage(reply.reply_fr, reply.reply_en, voiceIndex);
    log.append(bot);
    bot.scrollIntoView({ block: 'nearest' });
    render();
    input.focus();
    speak(reply.reply_fr, { voiceIndex });
  }
}
