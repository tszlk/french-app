const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const CONTROLS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'SUMMARY', 'TEXTAREA']);

export const isSpace = (event) => event.code === 'Space' || event.key === ' ';

export function isTextField(target) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && TEXT_INPUT_TYPES.has(String(target.type ?? 'text').toLowerCase());
}

// Whether a screen-wide shortcut may act on this keydown. `owned` lists the screen's own
// elements whose Enter it takes over (the answer field, its Check/Continue button):
// - in a text field, Enter only for an owned field, Space only with Ctrl, letters and digits never;
// - on an owned button, Enter and Space are the screen's (Space plays audio, as everywhere);
// - on any other focused control (button, link…), Enter and Space are left to the control;
// - anywhere else every shortcut applies.
export function shouldHandleKey(event, { owned = [] } = {}) {
  const target = event.target;
  const mine = owned.includes(target);
  if (isTextField(target)) {
    if (event.key === 'Enter') return mine;
    if (isSpace(event)) return Boolean(event.ctrlKey);
    return false;
  }
  if ((event.key === 'Enter' || isSpace(event)) && target && CONTROLS.has(target.tagName)) return mine;
  return true;
}
