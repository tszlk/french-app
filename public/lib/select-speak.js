import { nextVoiceIndex, speak } from '../audio.js';
import { el } from './dom.js';
import { isTextField } from './keys.js';
import { speechText } from './speakable.js';

const MAX_CHARS = 400;
const SETTLE_MS = 250;
// Where highlighting French offers to read it: French text, and lessons (French in English prose).
const SCOPE = '[lang|="fr"], [data-select-speak]';

// The text to read for a highlighted selection; null when empty or longer than a passage.
export function selectionSpeech(text) {
  const out = speechText(text);
  return out && out.length <= MAX_CHARS ? out : null;
}

// The selection's range when it is not empty and lies within one French scope; else null.
function selectedRange(selection) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (isTextField(document.activeElement)) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const host = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest(SCOPE);
  return host && host.contains(range.endContainer) ? range : null;
}

function selectionInScope(selection) {
  const range = selectedRange(selection);
  const text = range && selectionSpeech(selection.toString());
  return text ? { text, range } : null;
}

// The current selection when it lies inside `host` (French text): its text, whitespace runs as one
// space, and its range; null otherwise. Unlike the 🔊 button, a long selection is still returned.
export function selectionIn(host) {
  const selection = document.getSelection();
  const range = selectedRange(selection);
  if (!range || !host.contains(range.startContainer) || !host.contains(range.endContainer)) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  return text ? { text, range } : null;
}

// One floating 🔊 button for the whole app: highlight French and it appears under the selection.
export function installSelectSpeak() {
  const voiceIndex = nextVoiceIndex();
  let text = null;
  let timer = null;
  const button = el('button', {
    type: 'button', class: 'select-speak', hidden: true, title: 'Listen to the highlighted text', 'aria-label': 'Listen to the highlighted text',
    // Pressing the button must not clear the selection it reads.
    onpointerdown: (e) => e.preventDefault(),
    onmousedown: (e) => e.preventDefault(),
    onclick: () => { if (text) speak(text, { voiceIndex }); },
  }, '🔊 Listen');
  document.body.append(button);

  const hide = () => {
    text = null;
    button.hidden = true;
  };
  const update = () => {
    const found = selectionInScope(document.getSelection());
    if (!found) return hide();
    text = found.text;
    const rects = found.range.getClientRects();
    const last = rects[rects.length - 1] ?? found.range.getBoundingClientRect();
    button.hidden = false;
    const left = Math.min(Math.max(8, last.right - button.offsetWidth / 2), document.documentElement.clientWidth - button.offsetWidth - 8);
    button.style.left = `${left + window.scrollX}px`;
    button.style.top = `${last.bottom + window.scrollY + 8}px`;
  };

  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    // Wait for the selection to settle (dragging, moving handles on a phone).
    timer = setTimeout(update, SETTLE_MS);
  });
  window.addEventListener('hashchange', hide);
}
