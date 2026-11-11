import { htmlToText, removeElements } from '../html-text.js';

// The text of a Wikisource page from the Action API's parse output, without page numbers, the header
// template, headings or notes. Paragraphs without a lowercase letter are running titles ("LES CONTES
// DE PERRAULT", "CONTE.") or section numbers ("II."), not text.

const NOT_TEXT = ['.ws-pagenum', '.pagenum', '.ws-noexport', '.reference', '.references', '.mw-headline', '.mw-heading', '.mw-html-heading'];

export function wikisourceText(html) {
  return htmlToText(removeElements(html, NOT_TEXT))
    .split('\n\n')
    .filter((p) => /\p{Ll}/u.test(p))
    .join('\n\n');
}
