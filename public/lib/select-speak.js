import { api } from '../api.js';
import { nextVoiceIndex, speak } from '../audio.js';
import { el, setChildren } from './dom.js';
import { genderLabel } from './gender.js';
import { isTextField } from './keys.js';
import { speechText } from './speakable.js';

const MAX_CHARS = 400;
const SETTLE_MS = 250;
// Where highlighting French offers to read it: French text, and lessons (French in English prose).
const SCOPE = '[lang|="fr"], [data-select-speak]';
const OFFLINE = 'The translation needs the tutor';
const MAX_CONTEXT = 1000;
const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, .sentence, .question-text';

// The text to read for a highlighted selection; null when empty or longer than a passage.
export function selectionSpeech(text) {
  const out = speechText(text);
  return out && out.length <= MAX_CHARS ? out : null;
}

// The selection's range when it is not empty and lies within one French scope; else null. The
// scope is around the whole range: a double-clicked French word also takes the space after it.
function selectedRange(selection) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (isTextField(document.activeElement)) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const host = (common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement)?.closest(SCOPE);
  return host ? range : null;
}

// The text around a selection, for the meaning of a word in its sentence: its paragraph (or line,
// cell…), at most MAX_CONTEXT characters around the selection.
function contextOf(range, text) {
  const common = range.commonAncestorContainer;
  const node = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  const block = node?.closest(BLOCK) ?? node?.closest(SCOPE);
  const full = (block?.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (full.length <= MAX_CONTEXT) return full;
  const start = Math.max(0, full.indexOf(text) - MAX_CONTEXT / 2);
  return full.slice(start, start + MAX_CONTEXT);
}

function selectionInScope(selection) {
  const range = selectedRange(selection);
  const text = range && selectionSpeech(selection.toString());
  return text ? { text, range: range.cloneRange() } : null;
}

// Views that translate a selection their own way (a reading's look-up popup): Translate on a
// selection inside scope() calls handle({ text, range }) instead of opening the English bubble.
// scope() may return null while there is nothing to select in.
const translators = new Set();

export function onTranslate(scope, signal, handle) {
  if (signal.aborted) return;
  const entry = { scope, handle };
  translators.add(entry);
  signal.addEventListener('abort', () => translators.delete(entry), { once: true });
}

// One floating pill for the whole app: highlight French and 🔊 Listen | 🌐 Translate appears under
// the selection.
export function installSelectSpeak() {
  const voiceIndex = nextVoiceIndex();
  // English already fetched, by text.
  const english = new Map();
  let found = null;
  let timer = null;
  let bubble = null;

  // Pressing the pill or the bubble must not clear the selection they act on.
  const keepSelection = { onpointerdown: (e) => e.preventDefault(), onmousedown: (e) => e.preventDefault() };
  const listen = el('button', {
    type: 'button', class: 'select-speak-btn', title: 'Listen to the highlighted text',
    onclick: () => { if (found) speak(found.text, { voiceIndex }); },
  }, '🔊 Listen');
  const translateBtn = el('button', {
    type: 'button', class: 'select-speak-btn', title: 'Translate the highlighted text', 'aria-expanded': 'false',
    onclick: () => translate(),
  }, '🌐 Translate');
  const pill = el('div', {
    class: 'select-speak', role: 'group', 'aria-label': 'Highlighted text', hidden: true, ...keepSelection,
  }, listen, translateBtn);
  document.body.append(pill);

  const hide = () => {
    found = null;
    pill.hidden = true;
    closeBubble();
  };
  const update = () => {
    const next = selectionInScope(document.getSelection());
    if (!next) return hide();
    if (bubble && bubble.text !== next.text) closeBubble();
    found = next;
    const rects = found.range.getClientRects();
    const last = rects[rects.length - 1] ?? found.range.getBoundingClientRect();
    pill.hidden = false;
    const left = Math.min(Math.max(8, last.right - pill.offsetWidth / 2), document.documentElement.clientWidth - pill.offsetWidth - 8);
    pill.style.left = `${left + window.scrollX}px`;
    pill.style.top = `${last.bottom + window.scrollY + 8}px`;
    if (bubble) placeBubble();
  };

  function translate() {
    if (!found) return;
    const { text, range } = found;
    for (const { scope, handle } of translators) {
      const host = scope();
      if (host && host.contains(range.startContainer) && host.contains(range.endContainer)) {
        closeBubble();
        handle({ text, range });
        return;
      }
    }
    if (bubble?.text === text) return closeBubble();
    openBubble(text, contextOf(range, text));
  }

  function openBubble(text, context) {
    closeBubble();
    const node = el('div', { class: 'select-translate', role: 'status', 'aria-live': 'polite', ...keepSelection });
    const cacheKey = `${text}\n${context}`;
    bubble = { node, text };
    translateBtn.setAttribute('aria-expanded', 'true');
    document.body.append(node);
    show(english.get(cacheKey) ?? null);
    placeBubble();
    if (english.has(cacheKey)) return;
    const current = bubble;
    api.post('/translate', { text, context }).then((result) => {
      if (result.en) english.set(cacheKey, result);
      if (bubble === current) show(result);
    }, (err) => {
      if (bubble === current) show({ warn: err.message });
    });
  }

  // content: null while asking, { warn } for an error, else the reply of POST /translate.
  function show(content) {
    const { node } = bubble;
    if (content === null) return setChildren(node, el('p', { class: 'muted small' }, 'Translating…'));
    if (content.warn) return setChildren(node, el('p', { class: 'warn small' }, content.warn));
    const gender = genderLabel(content.gender, content.genderPos);
    setChildren(node,
      content.en ? el('p', { lang: 'en' }, content.en) : el('p', { class: 'muted small' }, OFFLINE),
      gender ? el('p', { class: 'word-gender small' }, gender) : null);
    placeBubble();
  }

  function placeBubble() {
    const { node } = bubble;
    const width = document.documentElement.clientWidth;
    const pillBox = pill.getBoundingClientRect();
    const left = Math.min(Math.max(8, pillBox.left + pillBox.width / 2 - node.offsetWidth / 2), width - node.offsetWidth - 8);
    node.style.left = `${left + window.scrollX}px`;
    node.style.top = `${pillBox.bottom + window.scrollY + 6}px`;
  }

  function closeBubble() {
    if (!bubble) return;
    bubble.node.remove();
    bubble = null;
    translateBtn.setAttribute('aria-expanded', 'false');
  }

  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    // Wait for the selection to settle (dragging, moving handles on a phone).
    timer = setTimeout(update, SETTLE_MS);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && bubble) closeBubble();
  });
  window.addEventListener('hashchange', hide);
}
