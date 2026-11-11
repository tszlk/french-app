import { api } from '../api.js';
import { speak } from '../audio.js';
import { el, onKeys, setChildren } from '../lib/dom.js';
import { isSpace } from '../lib/keys.js';
import { selectionIn } from '../lib/select-speak.js';

export const MAX_SELECTION_WORDS = 25;
export const TOO_LONG = 'Select a word, phrase or sentence';
const SETTLE_MS = 250;
// A selection's popup opens below the floating 🔊 Listen button.
const SELECTION_GAP = 48;

const hasSelection = () => {
  const selection = document.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
};

// A tappable word of French text: click, Enter or Space calls `open(span)`. A span, not a
// button, so a drag across words selects their text. Enter is marked handled for screen shortcuts.
export function wordSpan(text, className, open) {
  return el('span', {
    class: className, role: 'button', tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    // A drag that selects text ends in a click; that is for the selection.
    onclick: (e) => { if (!hasSelection()) open(e.currentTarget); },
    onkeydown: (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey || !(e.key === 'Enter' || isSpace(e))) return;
      e.preventDefault();
      if (!e.repeat) open(e.currentTarget);
    },
  }, text);
}

// The `.word` elements of `scope` that share at least one character with `range`.
export function wordsIn(scope, range) {
  return [...scope.querySelectorAll('.word')].filter((word) => {
    const span = document.createRange();
    span.selectNodeContents(word);
    return range.compareBoundaryPoints(Range.END_TO_START, span) < 0
      && range.compareBoundaryPoints(Range.START_TO_END, span) > 0;
  });
}

// The text from the first to the last of `words`, whole, without the controls between them.
export function wordsText(words) {
  const range = document.createRange();
  range.setStartBefore(words[0]);
  range.setEndAfter(words.at(-1));
  const copy = range.cloneContents();
  for (const control of copy.querySelectorAll('button')) control.remove();
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

// Calls handle({ text, range }) once a selection inside scope() has settled (dragging, moving
// handles on a phone). scope() may return null while there is nothing to select in.
export function onSelection(scope, signal, handle) {
  let timer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const host = scope();
      const found = host && !signal.aborted ? selectionIn(host) : null;
      if (found) handle(found);
    }, SETTLE_MS);
  }, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

// The box a popup opens under: the selection's start and its last line.
export function selectionBox(range) {
  const rects = range.getClientRects();
  const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
  return { left: (rects[0] ?? last).left, bottom: last.bottom + SELECTION_GAP };
}

// The popup of a reading (spec §6.2): the meaning of a word or phrase in its sentence
// (POST /lookup, saved there and joined to the recap), the course's meanings, 🔊, and EN for the
// sentence's English. It opens inside `host`, a positioned element, and closes on Esc or a click
// elsewhere.
export function lookUpPopup({ reading, host, signal, voiceIndex }) {
  let popup = null;
  // `${sentenceIndex} ${text}` → a look-up that has its meaning; others are asked again.
  const found = new Map();

  document.addEventListener('click', (e) => {
    if (popup && !popup.node.contains(e.target) && !popup.anchor?.contains(e.target)) close();
  }, { signal });
  onKeys(signal, (e) => {
    if (e.key === 'Escape' && popup) {
      e.preventDefault();
      close();
    }
  });
  signal.addEventListener('abort', () => close(), { once: true });

  // sentenceIndex: where the text starts (null: not in the reading); lastIndex: where it ends.
  // anchor: the tapped word; box: { left, bottom } in viewport pixels when there is no anchor.
  // withEnglish: offer EN, the English of those sentences.
  function open({
    text, sentenceIndex, lastIndex = sentenceIndex, anchor = null, box = null, say = false, withEnglish = true,
  }) {
    if (signal.aborted) return;
    if (popup && popup.text === text && popup.sentenceIndex === sentenceIndex) return;
    close();
    const body = el('div', { class: 'word-pop-body', 'aria-live': 'polite' });
    const english = el('p', { class: 'word-pop-en', lang: 'en', hidden: true });
    const enButton = sentenceIndex === null || !withEnglish ? null : el('button', {
      type: 'button', class: 'btn-inline word-pop-en-button', 'aria-expanded': 'false',
      title: 'This sentence in English', onclick: () => toggleEnglish(current),
    }, 'EN');
    const node = el('div', { class: 'word-pop', role: 'dialog', 'aria-label': `Meaning of ${text}`, tabindex: '-1' },
      el('div', { class: 'word-pop-head' },
        el('strong', { lang: 'fr' }, text),
        el('button', { type: 'button', class: 'btn-inline', title: 'Listen', 'aria-label': 'Listen', onclick: () => speak(text, { voiceIndex }) }, '🔊'),
        enButton,
        el('button', { type: 'button', class: 'btn-inline word-pop-close', 'aria-label': 'Close', onclick: () => close() }, '×')),
      body,
      english);
    const current = { node, anchor, text, sentenceIndex, lastIndex, body, english, enButton };
    popup = current;
    anchor?.setAttribute('aria-expanded', 'true');
    host.append(node);
    place(node, anchor?.getBoundingClientRect() ?? box);
    node.focus({ preventScroll: true });
    if (say) speak(text, { voiceIndex });

    if (sentenceIndex === null) {
      body.replaceChildren(el('p', { class: 'muted small' }, 'Not in the text, so there is no meaning in context.'));
    } else {
      lookUp(current);
    }
  }

  function place(node, box) {
    const frame = host.getBoundingClientRect();
    const left = Math.min(box.left - frame.left, frame.width - node.offsetWidth - 12);
    node.style.left = `${Math.max(12, left)}px`;
    node.style.top = `${box.bottom - frame.top + 6}px`;
  }

  function close() {
    if (!popup) return;
    const { node, anchor } = popup;
    popup = null;
    const hadFocus = node.contains(document.activeElement);
    node.remove();
    anchor?.setAttribute('aria-expanded', 'false');
    if (anchor?.isConnected && (hadFocus || document.activeElement === document.body)) {
      anchor.focus({ preventScroll: true });
    }
  }

  async function lookUp(current) {
    const key = `${current.sentenceIndex} ${current.text}`;
    let result = found.get(key);
    if (!result) {
      current.body.replaceChildren(el('p', { class: 'muted small' }, 'Looking it up…'));
      try {
        result = await api.post(`/readings/${reading.id}/lookup`, { sentenceIndex: current.sentenceIndex, text: current.text });
      } catch (err) {
        if (popup === current) current.body.replaceChildren(el('p', { class: 'warn small' }, err.message));
        return;
      }
      if (result.meaningEn) found.set(key, result);
    }
    if (popup === current) setChildren(current.body, meaningLines(result));
  }

  function meaningLines({ meaningEn, noteEn, courseMeanings }) {
    const course = courseMeanings?.length
      ? el('p', { class: 'small' }, el('span', { class: 'muted' }, 'Course: '), courseMeanings.join(' · '))
      : null;
    if (!meaningEn) return [course ?? el('p', { class: 'muted small' }, 'Meaning needs the tutor')];
    return [
      el('p', { class: 'word-gloss' }, meaningEn),
      noteEn ? el('p', { class: 'muted small' }, noteEn) : null,
      course,
    ];
  }

  async function toggleEnglish(current) {
    const { english, enButton } = current;
    english.hidden = !english.hidden;
    enButton.setAttribute('aria-expanded', String(!english.hidden));
    if (english.hidden || english.dataset.state === 'done' || english.dataset.state === 'busy') return;
    english.dataset.state = 'busy';
    english.className = 'word-pop-en muted small';
    english.textContent = 'Translating…';
    const parts = [];
    try {
      for (let i = current.sentenceIndex; i <= current.lastIndex; i++) {
        const en = await sentenceEnglish(i);
        if (en === null) {
          english.textContent = 'The English needs the tutor';
          delete english.dataset.state;
          return;
        }
        parts.push(en);
      }
    } catch (err) {
      english.className = 'word-pop-en warn small';
      english.textContent = err.message;
      delete english.dataset.state;
      return;
    }
    english.className = 'word-pop-en';
    english.textContent = parts.join(' ');
    english.dataset.state = 'done';
  }

  // The sentence's English: saved with the reading, else asked (and saved) by POST /sentence-en.
  async function sentenceEnglish(index) {
    const saved = reading.sentencesEn?.[String(index)];
    if (typeof saved === 'string' && saved.trim()) return saved;
    const { en } = await api.post(`/readings/${reading.id}/sentence-en`, { sentenceIndex: index });
    if (en) reading.sentencesEn = { ...reading.sentencesEn, [String(index)]: en };
    return en;
  }

  return { open, close, isOpen: () => popup !== null };
}
