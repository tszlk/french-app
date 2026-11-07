import { escapeHtml } from './dom.js';
import { speechText } from './speakable.js';

// A small, safe markdown renderer for lessons.
// Headings, paragraphs, bold/italic, inline and fenced code, lists, tables, quotes, rules.
// Every piece of text is HTML-escaped before any markup is added.
// Italics are the lessons' French examples: each one can be tapped to hear it (see speakable.js).

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

function plainText(html) {
  return html.replace(/<[^>]*>|\u0000\d+\u0000/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);
}

function italic(before, html) {
  const attrs = speechText(plainText(html)) ? ' class="speakable" lang="fr" tabindex="0" role="button"' : '';
  return `${before}<em${attrs}>${html}</em>`;
}

function inline(text) {
  const codes = [];
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(.+?)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*(?=\S)(.+?)\*(?!\*)/g, (_, before, html) => italic(before, html))
    .replace(/(^|[^\w])_(?=\S)(.+?)_(?!\w)/g, (_, before, html) => italic(before, html));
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
