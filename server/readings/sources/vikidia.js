import { htmlToText, removeElements } from '../html-text.js';

// The opening section of a Vikidia article from the Kiwix ZIM: its lead paragraphs, at most 400 words.

const MAX_WORDS = 400;
const MIN_WORDS = 40;
const DISAMBIGUATION = /page d(?:'|’|&#39;)homonymie/i;
// mwoffliner writes redirects as stubs that refresh to the target.
const REDIRECT = /<meta\s+http-equiv\s*=\s*["']?refresh/i;
const SENTENCE_END = /[.!?…][»”’"')\]]*$/;

const isWord = (token) => /[\p{L}\p{N}]/u.test(token);

// Up to the last sentence end within the first MAX_WORDS words (or the MAX_WORDS-th word when none).
function capWords(text) {
  let words = 0;
  let wordEnd = 0;
  let sentenceEnd = 0;
  for (const m of text.matchAll(/\S+/g)) {
    if (isWord(m[0])) words++;
    if (words > MAX_WORDS) return text.slice(0, sentenceEnd || wordEnd);
    wordEnd = m.index + m[0].length;
    if (SENTENCE_END.test(m[0])) sentenceEnd = wordEnd;
  }
  return text;
}

export function vikidiaArticle({ title, html }) {
  if (title.includes(':') || /\(homonymie\)/i.test(title)) return null;
  if (REDIRECT.test(html) || DISAMBIGUATION.test(html)) return null;

  const start = html.search(/<div\b[^>]*\bmw-parser-output\b[^>]*>/);
  const content = start === -1 ? html : html.slice(start);
  const h2 = content.search(/<h2\b/i);
  const lead = removeElements(h2 === -1 ? content : content.slice(0, h2), ['table']);
  const paragraphs = [...lead.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => `<p>${m[1]}</p>`);

  const text = capWords(htmlToText(paragraphs.join('')));
  if (text.split(/\s+/).filter(isWord).length < MIN_WORDS) return null;
  return { title, text };
}
