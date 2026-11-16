import { el } from '../lib/dom.js';
import { placeTile, removeTile, tileAnswer, tiles, TYPED_TYPES } from '../lib/exercises.js';

// The answer control of one exercise item. Each returns
// { node, head?, input?, value(), clear(), enable(on), focus() }; `head` goes on the item's
// first line, beside its mark, in place of the prompt.

export function typedControl(n, lang, hooks) {
  const input = el('input', {
    type: 'text', class: 'exercise-input', lang, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    'aria-label': `Answer ${n}`,
  });
  input.addEventListener('focus', () => hooks.focused(input));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (!e.repeat) hooks.enter(input);
  });
  return {
    node: input,
    input,
    value: () => input.value,
    clear: () => { input.value = ''; },
    enable: (on) => { input.disabled = !on; },
    focus: () => input.focus(),
  };
}

export function choiceControl(n, options) {
  let chosen = null;
  const buttons = options.map((option, i) => el('button', {
    type: 'button', class: 'chip', lang: 'fr', 'aria-pressed': 'false', onclick: () => pick(i),
  }, option));
  function pick(i) {
    chosen = i;
    buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
  }
  return {
    node: el('div', { class: 'chips exercise-choices', role: 'group', 'aria-label': `Options for ${n}` }, buttons),
    value: () => (chosen === null ? '' : options[chosen]),
    clear: () => { chosen = null; buttons.forEach((b) => b.setAttribute('aria-pressed', 'false')); },
    enable: (on) => { for (const b of buttons) b.disabled = !on; },
    focus: () => buttons[0]?.focus(),
  };
}

// The answer line (placed tiles) is the item's head; the pool of unplaced tiles sits under it
// and is hidden while the item is locked or every tile is placed.
export function orderControl(n, options) {
  let state = tiles(options);
  let enabled = true;
  const line = el('div', { class: 'tile-line', role: 'group', 'aria-label': `Your sentence for ${n}` });
  const pool = el('div', { class: 'tile-pool', role: 'group', 'aria-label': `Words for ${n}` });

  function render(refocus = false) {
    line.replaceChildren(...state.placed.map((i, k) => el('button', {
      type: 'button', class: 'tile tile-placed', lang: 'fr', disabled: !enabled, title: 'Take this word back',
      onclick: () => { state = removeTile(state, k); render(true); },
    }, state.tiles[i])));
    if (state.placed.length === 0) line.append(el('span', { class: 'muted small' }, 'Tap the words in order.'));
    pool.replaceChildren(...state.tiles.flatMap((t, i) => (state.placed.includes(i) ? [] : [el('button', {
      type: 'button', class: 'tile', lang: 'fr', disabled: !enabled,
      onclick: () => { state = placeTile(state, i); render(true); },
    }, t)])));
    pool.hidden = !enabled || pool.childElementCount === 0;
    // The tapped tile moved, so keep keyboard focus inside the control.
    if (refocus) (pool.querySelector('button') ?? line.querySelector('button:last-child'))?.focus();
  }
  render();
  return {
    head: line,
    node: pool,
    value: () => tileAnswer(state),
    clear: () => { state = tiles(options); render(); },
    enable: (on) => { enabled = on; render(); },
    focus: () => (pool.querySelector('button') ?? line.querySelector('button'))?.focus(),
  };
}

export function answerControl(type, item, n, hooks) {
  if (TYPED_TYPES.has(type)) return typedControl(n, 'fr', hooks);
  if (type === 'choice') return choiceControl(n, item.options ?? []);
  return orderControl(n, item.options ?? []);
}
