// Plain text out of MediaWiki and StoryWeaver HTML: paragraphs separated by a blank line.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
  hellip: '…', ndash: '–', mdash: '—', oelig: 'œ',
  eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê',
};

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const BLOCK = /<\/?(?:p|div|li|h[1-6]|br|blockquote)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const REMOVED = ['script', 'style', 'table', 'figure', 'sup.reference', '.mw-editsection', '.noprint'];

export function decodeEntities(text) {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (whole, dec, hex, name) => {
    if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function classesOf(attrs) {
  const m = attrs.match(/(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
  return m ? (m[1] ?? m[2] ?? m[3]).split(/\s+/) : [];
}

// Selectors are `tag`, `.class` or `tag.class`.
function parseSelector(selector) {
  const [tag, cls] = selector.split('.');
  return { tag: tag.toLowerCase() || null, cls: cls ?? null };
}

// Removes the matching elements with their content, and comments. An element left unclosed takes the
// rest of the page.
export function removeElements(source, selectors) {
  const html = source.replace(/<!--[\s\S]*?-->/g, '');
  const rules = selectors.map(parseSelector);
  const matches = (name, attrs) => rules.some((r) => (!r.tag || r.tag === name) && (!r.cls || classesOf(attrs).includes(r.cls)));
  let out = '';
  let last = 0;
  let skip = null;
  for (const m of html.matchAll(TAG)) {
    const [whole, closing, rawName, attrs] = m;
    const name = rawName.toLowerCase();
    const selfClosing = VOID.has(name) || attrs.endsWith('/');
    if (skip) {
      if (name !== skip.name || selfClosing) continue;
      if (!closing) skip.depth++;
      else if (--skip.depth === 0) {
        skip = null;
        last = m.index + whole.length;
      }
      continue;
    }
    if (closing || !matches(name, attrs)) continue;
    out += html.slice(last, m.index);
    last = m.index + whole.length;
    if (!selfClosing) skip = { name, depth: 1 };
  }
  return skip ? out : out + html.slice(last);
}

export function htmlToText(html) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/[ \t\r\n\f]+/g, ' ');
  s = removeElements(s, REMOVED)
    .replace(BLOCK, '\n\n')
    .replace(/<[!?/]?[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>/g, '');
  return decodeEntities(s)
    .replace(/[\uFEFF\u200B-\u200D\u2060]/g, '')
    .split('\n')
    .map((p) => p.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}
