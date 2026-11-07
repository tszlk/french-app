import { nextVoiceIndex, speak } from '../audio.js';
import { isSpace } from './keys.js';

// What the voice should read for a bit of lesson French: "un/une" and "a → b" as lists,
// "petit(e)" as "petit", "-ais" as "ais", blanks as a pause. Null when there is nothing to say.
export function speechText(text) {
  const out = String(text ?? '')
    .replace(/_{2,}/g, '…')
    .replace(/(\p{L})\(\p{L}{1,3}\)/gu, '$1')
    .replace(/\s*[/→⇒]\s*/g, ', ')
    .replace(/(^|[\s,])-(?=\p{L})/gu, '$1')
    .replace(/(\p{L})-(?=$|[\s,])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : null;
}

const hasSelection = () => {
  const selection = globalThis.getSelection?.();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
};

// Tap (or Enter/Space on) any .speakable inside `container` to hear it.
export function enableTapToHear(container, { voiceIndex = nextVoiceIndex() } = {}) {
  const say = (target) => {
    const text = speechText(target.textContent);
    if (text) speak(text, { voiceIndex });
  };
  container.addEventListener('click', (e) => {
    const target = e.target.closest?.('.speakable');
    // A drag that selects text ends in a click; that is for the selection popup.
    if (target && container.contains(target) && !hasSelection()) say(target);
  });
  container.addEventListener('keydown', (e) => {
    const target = e.target.closest?.('.speakable');
    if (!target || e.altKey || e.metaKey || e.ctrlKey || !(e.key === 'Enter' || isSpace(e))) return;
    // Keep screen shortcuts (Enter moves a lesson on) from acting on it too.
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) say(target);
  });
}
