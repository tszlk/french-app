import { api } from '../api.js';
import { diffHtml, hasMistakes } from '../lib/diff.js';
import { el, toast } from '../lib/dom.js';
import { exerciseHeading, TYPE_LABELS, TYPED_TYPES } from '../lib/exercises.js';
import { answerControl } from './exercise-controls.js';
import { accentRow } from './review-card.js';

const PRACTICE_LABEL = 'Tutor practice — not saved';
const OFFLINE_LABEL = 'Tutor offline';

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
  const control = answerControl(type, item, n, hooks);
  const mark = el('span', { class: 'exercise-mark', 'aria-hidden': 'true' });
  const status = el('span', { class: 'visually-hidden' });
  const feedback = el('div', { class: 'exercise-feedback', 'aria-live': 'polite' });
  const head = control.head ?? el('span', { class: 'exercise-prompt', lang: type === 'translate' ? 'en' : 'fr' }, item.prompt);
  const q = el('div', { class: 'exercise-q' }, head, mark, status);
  const en = item.en && type !== 'translate' ? el('p', { class: 'muted small exercise-en' }, item.en) : null;
  // An order item has no prompt line: its number sits on the English hint, else on the tiles.
  const node = el('li', { class: `exercise-item exercise-item-${type}` },
    control.head ? [en, q] : [q, en],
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
// check(answers, { retry, indexes }) → { score, total, best?, results }: answers and results
// are for the items at `indexes` (every item on a first Check, the reopened ones on a retry);
// markSelf(index, right) → { score, total, best? }. `record` ({ last, best, total }) is the
// saved history of a curated exercise, null for More practice.

const isScore = (v) => v !== null && v !== undefined;

function exerciseBlock({ type, heading, tag, instruction, items, record, check, markSelf }) {
  let phase = 'answer'; // answer → marked
  let retrying = false;
  let busy = false;
  let selfInFlight = 0;
  // Start again (and Retry) bump this, so a response for an earlier round is ignored.
  let generation = 0;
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

  const recordLine = el('p', { class: 'muted small exercise-record' });
  const scoreLine = el('p', { class: 'score-line exercise-score', 'aria-live': 'polite' });
  const scoreNote = el('p', { class: 'muted small' });
  const accents = TYPED_TYPES.has(type) ? accentRow(insert) : null;
  const checkBtn = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => submit() }, 'Check');
  const retryBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => retryWrong() }, 'Retry wrong ones');
  const againBtn = el('button', { type: 'button', class: 'btn btn-quiet', onclick: () => startAgain() }, 'Start again');
  const section = el('section', { class: 'sheet exercise' },
    el('header', { class: 'card-head' },
      el('h3', { class: 'exercise-title' }, heading),
      tag ? el('span', { class: 'tag' }, tag) : null),
    el('p', { class: 'exercise-instruction' }, instruction),
    recordLine,
    el('ol', { class: 'exercise-list' }, rows.map((r) => r.node)),
    accents,
    scoreLine,
    scoreNote,
    el('div', { class: 'card-actions' }, againBtn, retryBtn, checkBtn));

  renderRecord();
  refresh();

  function renderRecord() {
    const parts = [];
    if (record && isScore(record.last)) parts.push(`Last ${record.last}/${record.total}`);
    if (record && isScore(record.best)) parts.push(`Best ${record.best}/${record.total}`);
    recordLine.textContent = parts.join(' · ');
    recordLine.hidden = parts.length === 0;
  }

  // A finished score becomes the exercise's last; best always comes from the server.
  function updateRecord(res) {
    if (!record) return;
    if (isScore(res.total)) record.total = res.total;
    if (isScore(res.score)) record.last = res.score;
    if (res.best !== undefined) record.best = res.best;
    renderRecord();
  }

  function setScore(score, total) {
    scoreLine.textContent = isScore(score) ? `${score}/${total}` : '';
    scoreLine.hidden = !scoreLine.textContent;
  }

  function lockButtons() {
    const locked = busy || selfInFlight > 0;
    checkBtn.disabled = locked;
    retryBtn.disabled = locked;
    againBtn.disabled = locked;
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
    lockButtons();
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
    section.setAttribute('aria-busy', String(on));
    for (const r of rows) if (r.status === 'open') r.control.enable(!on);
    lockButtons();
  }

  async function submit() {
    if (busy || selfInFlight || phase !== 'answer') return;
    const gen = generation;
    // A first Check sends every row; a retry only the rows it reopened.
    const indexes = rows.flatMap((r, i) => (r.status === 'open' ? [i] : []));
    const answers = indexes.map((i) => rows[i].answer());
    setBusy(true);
    let res;
    try {
      res = await check(answers, { retry: retrying, indexes });
    } catch (err) {
      if (gen !== generation) return;
      toast(err.message, 'error');
      setBusy(false);
      focusFirstOpen();
      return;
    }
    if (gen !== generation) return;
    setBusy(false);
    const retry = retrying;
    indexes.forEach((i, k) => {
      rows[i].show(res.results[k], { retry, onSelf: (right) => selfMark(rows[i], i, right) });
    });
    for (const r of rows) r.control.enable(false);
    phase = 'marked';
    if (retry) {
      scoreNote.textContent = 'Retries are for practice: your score stays as it was.';
      updateRecord({ best: res.best });
    } else {
      setScore(res.score, res.total);
      scoreNote.textContent = isScore(res.score) ? '' : 'Mark the items the tutor couldn\'t check to get your score.';
      updateRecord(res);
    }
    refresh();
    (retryBtn.hidden ? againBtn : retryBtn).focus({ preventScroll: true });
  }

  async function selfMark(row, index, right) {
    if (busy) return;
    const gen = generation;
    selfInFlight += 1;
    row.selfBusy(true);
    lockButtons();
    let res;
    try {
      res = await markSelf(index, right);
    } catch (err) {
      if (gen === generation) {
        toast(err.message, 'error');
        row.selfBusy(false);
      }
      return;
    } finally {
      selfInFlight -= 1;
      lockButtons();
    }
    if (gen !== generation) return;
    row.selfMarked(right);
    if (isScore(res.score)) {
      setScore(res.score, res.total);
      scoreNote.textContent = '';
    }
    updateRecord(res);
    refresh();
  }

  function retryWrong() {
    if (busy || selfInFlight) return;
    generation += 1;
    retrying = true;
    phase = 'answer';
    for (const r of rows) if (r.status === 'wrong' || r.status === 'unsure') r.reset();
    scoreNote.textContent = '';
    refresh();
    focusFirstOpen();
  }

  function startAgain() {
    if (busy || selfInFlight) return;
    generation += 1;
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
    record: { last: exercise.last, best: exercise.best, total: exercise.total },
    async check(answers, { retry, indexes }) {
      const body = { answers: indexes.map((i, k) => ({ itemId: ids[i], answer: answers[k] })) };
      if (retry) body.attemptId = attemptId;
      const res = await api.post(`/exercises/${exercise.id}/check`, body);
      attemptId = res.attemptId;
      const byId = new Map(res.results.map((r) => [r.itemId, r]));
      return { ...res, results: indexes.map((i) => byId.get(ids[i])) };
    },
    markSelf: (index, right) => api.post(`/exercise-attempts/${attemptId}/self`, { marks: [{ itemId: ids[index], right }] }),
  });
}

// ---------- More practice: written by the tutor, marked but never saved ----------

function practiceBlock(practice) {
  const total = practice.items.length;
  let correct = 0;
  let pending = new Set();
  return exerciseBlock({
    type: practice.type,
    heading: TYPE_LABELS[practice.type] ?? practice.type,
    tag: PRACTICE_LABEL,
    instruction: practice.instruction,
    items: practice.items,
    record: null,
    async check(answers, { retry, indexes }) {
      const { results } = await api.post('/practice/check', {
        type: practice.type,
        instruction: practice.instruction,
        items: indexes.map((i, k) => {
          const item = practice.items[i];
          return { prompt: item.prompt, options: item.options, answer: item.answer, note: item.note ?? '', given: answers[k] };
        }),
      });
      if (retry) return { results, total };
      correct = results.filter((r) => r.verdict === 'correct').length;
      pending = new Set(results.flatMap((r, k) => (r.verdict === 'self' ? [indexes[k]] : [])));
      return { results, total, score: pending.size ? null : correct };
    },
    async markSelf(index, right) {
      if (pending.delete(index) && right) correct += 1;
      return { total, score: pending.size ? null : correct };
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
