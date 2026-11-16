import { api } from '../api.js';
import { diffHtml, hasMistakes } from '../lib/diff.js';
import { el, toast } from '../lib/dom.js';
import { exerciseHeading, placeTile, removeTile, tileAnswer, tiles, TYPE_LABELS, TYPED_TYPES } from '../lib/exercises.js';
import { ACCENTS } from './review-card.js';

const PRACTICE_LABEL = 'Tutor practice — not saved';
const OFFLINE_LABEL = 'Tutor offline';

// ---------- answer controls: one per item ----------

function typedControl(n, lang, hooks) {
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

function choiceControl(n, options) {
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

function orderControl(n, options) {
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
    // The tapped tile moved, so keep keyboard focus inside the control.
    if (refocus) (pool.querySelector('button') ?? line.querySelector('button:last-child'))?.focus();
  }
  render();
  return {
    node: el('div', { class: 'tiles' }, line, pool),
    value: () => tileAnswer(state),
    clear: () => { state = tiles(options); render(); },
    enable: (on) => { enabled = on; render(); },
    focus: () => pool.querySelector('button')?.focus(),
  };
}

// ---------- one item: its control and, once checked, its result ----------

function yourAnswer(answer, diff) {
  if (!answer.trim()) return el('p', { class: 'yours muted' }, 'No answer given.');
  const body = hasMistakes(diff)
    ? el('span', { class: 'diff', html: diffHtml(diff, { final: true }) })
    : el('span', { class: 'diff' }, answer);
  return el('p', { class: 'yours' }, el('span', { class: 'label' }, 'You wrote'), body);
}

function answerLines(r) {
  const others = (r.accepted ?? []).filter((a) => a !== r.expected);
  return [
    el('p', { class: 'expected' }, el('span', { class: 'label' }, 'Answer'), el('strong', { lang: 'fr' }, r.expected)),
    others.length ? el('p', { class: 'muted small' }, 'Also right: ', el('span', { lang: 'fr' }, others.join(' / '))) : null,
  ];
}

const MARKS = { correct: '✓', wrong: '✗', self: '?', unsure: '?' };

function itemRow(type, item, n, hooks) {
  const typed = TYPED_TYPES.has(type);
  const control = typed
    ? typedControl(n, 'fr', hooks)
    : type === 'choice' ? choiceControl(n, item.options ?? []) : orderControl(n, item.options ?? []);
  const mark = el('span', { class: 'exercise-mark', 'aria-hidden': 'true' });
  const status = el('span', { class: 'visually-hidden' });
  const feedback = el('div', { class: 'exercise-feedback', 'aria-live': 'polite' });
  const node = el('li', { class: 'exercise-item' },
    el('p', { class: 'exercise-q' },
      type === 'order' ? null : el('span', { class: 'exercise-prompt', lang: type === 'translate' ? 'en' : 'fr' }, item.prompt),
      mark, status),
    item.en && type !== 'translate' ? el('p', { class: 'muted small exercise-en' }, item.en) : null,
    control.node,
    feedback);

  const row = {
    node, control, status: 'open', input: control.input ?? null,
    answer: () => control.value(),
    setStatus(next) {
      row.status = next;
      node.dataset.status = next;
      mark.textContent = MARKS[next] ?? '';
      status.textContent = { correct: 'Right.', wrong: 'Wrong.', self: 'Not marked yet.', unsure: 'Not marked.' }[next] ?? '';
    },
    reset() {
      control.clear();
      control.enable(true);
      feedback.replaceChildren();
      row.setStatus('open');
    },
    show(r, { retry, onSelf }) {
      const answer = control.value();
      const parts = [];
      if (r.verdict === 'correct') {
        row.setStatus('correct');
        if (typed && hasMistakes(r.diff)) parts.push(yourAnswer(answer, r.diff));
      } else if (r.verdict === 'self') {
        row.setStatus(retry ? 'unsure' : 'self');
        parts.push(yourAnswer(answer, null), ...answerLines(r));
        if (retry) {
          parts.push(el('p', { class: 'muted small' }, 'The tutor is offline, so this one isn\'t marked. Compare with the answer.'));
        } else {
          const buttons = el('div', { class: 'exercise-self' },
            el('button', { type: 'button', class: 'btn btn-good', onclick: () => onSelf(true) }, 'I was right'),
            el('button', { type: 'button', class: 'btn btn-again', onclick: () => onSelf(false) }, 'I was wrong'));
          parts.push(el('p', { class: 'exercise-self-hint muted small' }, 'The tutor couldn\'t mark this one. Compare with the answer.'), buttons);
        }
      } else {
        row.setStatus('wrong');
        parts.push(typed ? yourAnswer(answer, r.diff) : null, ...answerLines(r));
        if (r.note) parts.push(el('p', { class: 'exercise-note' }, r.note));
      }
      feedback.replaceChildren(...parts.filter(Boolean));
    },
    selfBusy(on) {
      for (const b of feedback.querySelectorAll('.exercise-self button')) b.disabled = on;
    },
    selfMarked(right) {
      row.setStatus(right ? 'correct' : 'wrong');
      feedback.querySelector('.exercise-self')?.replaceWith(el('p', { class: 'muted small' }, right ? 'You marked this right.' : 'You marked this wrong.'));
      feedback.querySelector('.exercise-self-hint')?.remove();
    },
  };
  row.setStatus('open');
  return row;
}

// ---------- one exercise ----------
// check(answers, { retry }) → { score, best, results } with results in item order;
// markSelf(index, right) → { score, best }.

function exerciseBlock({ type, heading, tag, instruction, items, total, best, check, markSelf }) {
  const typed = TYPED_TYPES.has(type);
  let phase = 'answer'; // answer → marked
  let retrying = false;
  let busy = false;
  let lastInput = null;

  const rows = items.map((item, i) => itemRow(type, item, i + 1, {
    focused: (input) => { lastInput = input; },
    enter: (input) => {
      const open = rows.filter((r) => r.input && !r.input.disabled).map((r) => r.input);
      const next = open[open.indexOf(input) + 1];
      if (next) next.focus();
      else submit();
    },
  }));

  const bestLine = el('p', { class: 'muted small exercise-best' });
  const scoreLine = el('p', { class: 'score-line exercise-score', 'aria-live': 'polite' });
  const scoreNote = el('p', { class: 'muted small' });
  const accents = typed
    ? el('div', { class: 'accents', role: 'group', 'aria-label': 'Insert an accented letter' },
      ACCENTS.map((ch) => el('button', {
        type: 'button', class: 'accent-key', tabindex: '-1', onmousedown: (e) => e.preventDefault(), onclick: () => insert(ch),
      }, ch)))
    : null;
  const checkBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => submit() }, 'Check');
  const retryBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => retryWrong() }, 'Retry wrong ones');
  const againBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => startAgain() }, 'Start again');
  const section = el('section', { class: 'sheet exercise' },
    el('header', { class: 'card-head' },
      el('h3', { class: 'exercise-title' }, heading),
      tag ? el('span', { class: 'tag' }, tag) : null),
    el('p', { class: 'exercise-instruction' }, instruction),
    bestLine,
    el('ol', { class: 'exercise-list' }, rows.map((r) => r.node)),
    accents,
    scoreLine,
    scoreNote,
    el('div', { class: 'card-actions' }, againBtn, retryBtn, checkBtn));

  setBest(best);
  refresh();

  function setBest(value) {
    best = value ?? null;
    bestLine.textContent = best === null || total === undefined ? '' : `Best ${best}/${total}`;
    bestLine.hidden = !bestLine.textContent;
  }

  function setScore(score) {
    scoreLine.textContent = score === null || score === undefined ? '' : `${score}/${items.length}`;
    scoreLine.hidden = !scoreLine.textContent;
  }

  function refresh() {
    const marked = phase === 'marked';
    const pendingSelf = rows.some((r) => r.status === 'self');
    checkBtn.hidden = marked;
    againBtn.hidden = !marked;
    retryBtn.hidden = !marked || pendingSelf || !rows.some((r) => r.status === 'wrong' || r.status === 'unsure');
    if (accents) accents.hidden = marked;
    if (!marked && !retrying) setScore(null);
    scoreNote.hidden = !scoreNote.textContent;
  }

  function insert(ch) {
    const input = lastInput && !lastInput.disabled ? lastInput : rows.find((r) => r.input && !r.input.disabled)?.input;
    if (!input) return;
    input.setRangeText(ch, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
  }

  function focusFirstOpen() {
    rows.find((r) => r.status === 'open')?.control.focus();
  }

  function setBusy(on) {
    busy = on;
    checkBtn.disabled = on;
    section.setAttribute('aria-busy', String(on));
    for (const r of rows) if (r.status === 'open') r.control.enable(!on);
  }

  async function submit() {
    if (busy || phase !== 'answer') return;
    const open = rows.filter((r) => r.status === 'open');
    const answers = rows.map((r) => r.answer());
    setBusy(true);
    let res;
    try {
      res = await check(answers, { retry: retrying });
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
      focusFirstOpen();
      return;
    }
    setBusy(false);
    const retry = retrying;
    for (const r of open) {
      const i = rows.indexOf(r);
      r.show(res.results[i], { retry, onSelf: (right) => selfMark(r, i, right) });
    }
    for (const r of rows) r.control.enable(false);
    phase = 'marked';
    if (retry) {
      scoreNote.textContent = 'Retries are for practice: your score stays as it was.';
    } else {
      setScore(res.score);
      scoreNote.textContent = res.score === null || res.score === undefined
        ? 'Mark the items the tutor couldn\'t check to get your score.'
        : '';
    }
    if (res.best !== undefined) setBest(res.best);
    refresh();
    (retryBtn.hidden ? againBtn : retryBtn).focus({ preventScroll: true });
  }

  async function selfMark(row, index, right) {
    row.selfBusy(true);
    let res;
    try {
      res = await markSelf(index, right);
    } catch (err) {
      toast(err.message, 'error');
      row.selfBusy(false);
      return;
    }
    row.selfMarked(right);
    if (res.score !== null && res.score !== undefined) {
      setScore(res.score);
      scoreNote.textContent = '';
    }
    if (res.best !== undefined) setBest(res.best);
    refresh();
  }

  function retryWrong() {
    if (busy) return;
    retrying = true;
    phase = 'answer';
    for (const r of rows) if (r.status === 'wrong' || r.status === 'unsure') r.reset();
    scoreNote.textContent = '';
    refresh();
    focusFirstOpen();
  }

  function startAgain() {
    if (busy) return;
    retrying = false;
    phase = 'answer';
    for (const r of rows) r.reset();
    scoreNote.textContent = '';
    refresh();
    focusFirstOpen();
  }

  return section;
}

// ---------- a curated exercise: marked and saved by the server ----------

export function exerciseSection(exercise) {
  let attemptId = null;
  const ids = exercise.items.map((i) => i.itemId);
  return exerciseBlock({
    type: exercise.type,
    heading: exerciseHeading(exercise),
    instruction: exercise.instruction,
    items: exercise.items,
    total: exercise.total,
    best: exercise.best,
    async check(answers, { retry }) {
      const body = { answers: ids.map((itemId, i) => ({ itemId, answer: answers[i] })) };
      if (retry) body.attemptId = attemptId;
      const res = await api.post(`/exercises/${exercise.id}/check`, body);
      attemptId = res.attemptId;
      const byId = new Map(res.results.map((r) => [r.itemId, r]));
      return { ...res, results: ids.map((id) => byId.get(id)) };
    },
    markSelf: (index, right) => api.post(`/exercise-attempts/${attemptId}/self`, { marks: [{ itemId: ids[index], right }] }),
  });
}

// ---------- More practice: written by the tutor, marked but never saved ----------

function practiceBlock(practice) {
  let correct = 0;
  let pending = new Set();
  return exerciseBlock({
    type: practice.type,
    heading: TYPE_LABELS[practice.type] ?? practice.type,
    tag: PRACTICE_LABEL,
    instruction: practice.instruction,
    items: practice.items,
    async check(answers, { retry }) {
      const { results } = await api.post('/practice/check', {
        type: practice.type,
        instruction: practice.instruction,
        items: practice.items.map((item, i) => ({
          prompt: item.prompt, options: item.options, answer: item.answer, note: item.note ?? '', given: answers[i],
        })),
      });
      if (retry) return { results };
      correct = results.filter((r) => r.verdict === 'correct').length;
      pending = new Set(results.flatMap((r, i) => (r.verdict === 'self' ? [i] : [])));
      return { results, score: pending.size ? null : correct };
    },
    async markSelf(index, right) {
      if (pending.delete(index) && right) correct += 1;
      return { score: pending.size ? null : correct };
    },
  });
}

export function practiceSection(lesson) {
  const types = [...new Set(lesson.exercises.map((e) => e.type))];
  if (types.length === 0) return null;
  const offline = lesson.llmOnline === false;
  const select = el('select', { class: 'practice-type', 'aria-label': 'Exercise type' },
    types.map((t) => el('option', { value: t, selected: t === lesson.practiceType }, TYPE_LABELS[t] ?? t)));
  const button = el('button', {
    type: 'button', class: 'btn btn-primary', disabled: offline, onclick: () => generate(),
  }, offline ? OFFLINE_LABEL : 'More practice');
  const status = el('div', { class: 'practice-status', 'aria-live': 'polite' });
  const out = el('div', { class: 'practice-out' });
  if (offline) select.disabled = true;

  async function generate() {
    button.disabled = true;
    select.disabled = true;
    status.replaceChildren(el('p', { class: 'muted' }, 'The tutor is writing an exercise…'));
    try {
      const practice = await api.post(`/lessons/${encodeURIComponent(lesson.slug)}/practice`, { type: select.value });
      status.replaceChildren();
      out.replaceChildren(practiceBlock(practice));
      out.querySelector('input, .exercise-item button')?.focus({ preventScroll: false });
    } catch (err) {
      status.replaceChildren(el('p', { class: 'practice-error' }, err.message, ' ',
        el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => generate() }, 'Try again')));
    } finally {
      button.disabled = false;
      select.disabled = false;
    }
  }

  return el('section', { class: 'practice' },
    el('h2', { class: 'section-title' }, 'More practice'),
    el('p', { class: 'muted small' }, 'The tutor writes 6 new items on this lesson. They are marked but not saved.'),
    el('div', { class: 'practice-controls' }, select, button),
    status,
    out);
}
