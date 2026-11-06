import { api } from '../api.js';
import { childSignal, el, escapeHtml, onKeys, toast } from '../lib/dom.js';
import { shouldHandleKey } from '../lib/keys.js';
import { setFeedbackContext } from './feedback.js';
import { kbd } from './review-card.js';

// ---------- a small, safe markdown renderer ----------
// Headings, paragraphs, bold/italic, inline and fenced code, lists, tables, quotes, rules.
// Every piece of text is HTML-escaped before any markup is added.

function inline(text) {
  const codes = [];
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(.+?)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*(?=\S)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=\S)(.+?)_(?!\w)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isTableRule = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line ?? '');
const LIST = { ul: /^\s*[-*+]\s+(.*)$/, ol: /^\s*\d+[.)]\s+(.*)$/ };

export function renderMarkdown(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (/^\s*```/.test(line)) {
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 6);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html.push('<hr>');
      i++;
      continue;
    }
    if (line.includes('|') && isTableRule(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      html.push('<div class="table-wrap"><table><thead><tr>'
        + head.map((c) => `<th>${inline(c)}</th>`).join('')
        + '</tr></thead><tbody>'
        + rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')
        + '</tbody></table></div>');
      continue;
    }
    const listKind = Object.keys(LIST).find((k) => LIST[k].test(line));
    if (listKind) {
      const items = [];
      while (i < lines.length && LIST[listKind].test(lines[i])) {
        let text = LIST[listKind].exec(lines[i++])[1];
        // Indented continuation lines belong to the item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !LIST.ul.test(lines[i]) && !LIST.ol.test(lines[i])) {
          text += ` ${lines[i++].trim()}`;
        }
        items.push(`<li>${inline(text)}</li>`);
      }
      html.push(`<${listKind}>${items.join('')}</${listKind}>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      html.push(`<blockquote>${renderMarkdown(quote.join('\n'))}</blockquote>`);
      continue;
    }
    const para = [];
    while (
      i < lines.length && lines[i].trim()
      && !/^(#{1,6}\s|\s*```|\s*>)/.test(lines[i])
      && !LIST.ul.test(lines[i]) && !LIST.ol.test(lines[i])
      && !(lines[i].includes('|') && isTableRule(lines[i + 1]))
    ) para.push(lines[i++].trim());
    html.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return html.join('\n');
}

// ---------- pieces shared with the session ----------

function lessonSheet(lesson, ...footer) {
  return el('article', { class: 'sheet lesson' },
    el('header', { class: 'card-head' },
      el('span', { class: 'eyebrow' }, 'Lesson'),
      el('span', { class: 'tag' }, [lesson.level, lesson.unit ? `unit ${lesson.unit}` : null].filter(Boolean).join(' · '))),
    el('div', { class: 'prose', html: renderMarkdown(lesson.bodyMd) }),
    footer.length ? el('div', { class: 'card-actions' }, footer) : null);
}

async function markSeen(slug) {
  try {
    await api.post(`/lessons/${encodeURIComponent(slug)}/seen`);
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

// Session step: the unit's lesson, marked read when the learner moves on.
export function lessonStep(root, lesson, { signal }) {
  return new Promise((resolve) => {
    const keys = childSignal(signal);
    let busy = false;
    const next = el('button', { type: 'button', class: 'btn btn-primary', onclick: () => done() }, 'Got it — start the words ', kbd('Enter'));
    root.replaceChildren(lessonSheet(lesson, next));
    next.focus({ preventScroll: true });
    onKeys(keys.signal, (e) => {
      if (e.key === 'Enter' && shouldHandleKey(e, { owned: [next] })) {
        e.preventDefault();
        if (!e.repeat) done();
      }
    });
    async function done() {
      if (busy) return;
      busy = true;
      next.disabled = true;
      await markSeen(lesson.slug);
      keys.abort();
      resolve();
    }
  });
}

// ---------- #/lessons ----------

export async function lessonListView(root) {
  const lessons = await api.get('/lessons');
  const byLevel = Map.groupBy(lessons, (l) => l.level);
  root.replaceChildren(el('section', { class: 'page' },
    el('h1', { class: 'page-title' }, 'Lessons'),
    lessons.length === 0
      ? el('p', { class: 'muted' }, 'No lessons yet. Lessons come with the seed content; run `npm run seed` to load it.')
      : [...byLevel].map(([level, list]) => el('section', { class: 'lesson-group' },
        el('h2', { class: 'section-title' }, level),
        el('ol', { class: 'lesson-list' }, list.map((l) => el('li', {},
          el('a', { href: `#/lesson/${encodeURIComponent(l.slug)}` },
            el('span', { class: 'lesson-unit' }, l.unit ? `Unit ${l.unit}` : '—'),
            el('span', { class: 'lesson-title' }, l.title),
            el('span', { class: l.seen ? 'badge badge-done' : 'badge' }, l.seen ? 'Read' : 'New')))))))));
}

// ---------- #/lesson/:slug ----------

function drillList(drills) {
  if (drills.length === 0) return null;
  return el('section', { class: 'drills' },
    el('h2', { class: 'section-title' }, 'Practice'),
    el('p', { class: 'muted small' }, 'These drills also come up in your reviews. Try each one in your head, then reveal.'),
    el('ol', { class: 'drill-list' }, drills.map((d) => {
      const answer = el('span', { class: 'drill-answer', hidden: true },
        el('strong', { lang: 'fr' }, d.answers.join(' / ')), d.en ? ` — ${d.en}` : '');
      const reveal = el('button', {
        type: 'button', class: 'btn-inline',
        onclick: () => { answer.hidden = false; reveal.remove(); },
      }, 'Reveal');
      return el('li', {}, el('span', { lang: 'fr' }, d.prompt), ' ', reveal, answer);
    })));
}

export async function lessonView(root, { params: [slug] }) {
  const lesson = await api.get(`/lessons/${encodeURIComponent(slug)}`);
  setFeedbackContext({ screen: 'lesson', lessonSlug: lesson.slug });
  const mark = el('button', {
    type: 'button', class: 'btn btn-quiet',
    onclick: async () => {
      mark.disabled = true;
      if (await markSeen(lesson.slug)) mark.textContent = 'Marked as read';
      else mark.disabled = false;
    },
  }, 'Mark as read');
  root.replaceChildren(el('section', { class: 'page' },
    el('p', { class: 'crumbs' }, el('a', { href: '#/lessons' }, '← All lessons')),
    lessonSheet(lesson, mark),
    drillList(lesson.drills)));
}
