import { BANDS, bandIndex } from './bands.js';
import { wordKey } from './words.js';

const SPACE = /[\s\u00a0\u202f]/u;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

const SOURCE_NAMES = {
  storybooks: 'Storybooks Canada', storyweaver: 'StoryWeaver', vikidia: 'Vikidia', wikisource: 'Wikisource',
};

// `text` as it is matched (lowercase, plain apostrophes, every whitespace run one space), with
// at[k] = the offset in `text` of the character that gave out[k]; at[out.length] = text.length.
function matchForm(text) {
  let out = '';
  const at = [];
  let offset = 0;
  let inSpace = false;
  for (const ch of text) {
    if (SPACE.test(ch)) {
      if (!inSpace) {
        out += ' ';
        at.push(offset);
      }
      inSpace = true;
    } else {
      const key = wordKey(ch);
      out += key;
      for (let k = 0; k < key.length; k++) at.push(offset);
      inSpace = false;
    }
    offset += ch.length;
  }
  at.push(offset);
  return { out, at };
}

// Whether out[start, end) stands as whole words: an edge that is a letter is not stuck to another.
function isWhole(out, start, end) {
  const before = WORD_CHAR.test(out[start]) && start > 0 && WORD_CHAR.test(out[start - 1]);
  const after = WORD_CHAR.test(out[end - 1]) && end < out.length && WORD_CHAR.test(out[end]);
  return !before && !after;
}

function find(text, wanted, { wholeOnly = false } = {}) {
  const needle = matchForm(wanted).out.trim();
  if (!needle) return null;
  const { out, at } = matchForm(text);
  let first = null;
  for (let i = out.indexOf(needle); i !== -1; i = out.indexOf(needle, i + 1)) {
    const span = { start: at[i], end: at[i + needle.length] };
    if (isWhole(out, i, i + needle.length)) return span;
    first ??= span;
  }
  return wholeOnly ? null : first;
}

// Where `wanted` is in `text` ({ start, end } offsets in `text`), ignoring case, ’ vs ' and kinds of
// space: the first whole-word match, else the first match inside a word; null when absent.
export function findSpan(text, wanted) {
  return find(text, wanted);
}

// `sentence` cut into parts, the part `text` matches (see findSpan) marked bold.
export function boldParts(sentence, text) {
  const span = find(sentence, text);
  if (!span) return [{ text: sentence, bold: false }];
  return [
    { text: sentence.slice(0, span.start), bold: false },
    { text: sentence.slice(span.start, span.end), bold: true },
    { text: sentence.slice(span.end), bold: false },
  ].filter((part) => part.text !== '');
}

// The index of the sentence holding `text` as whole words, trying `preferred` first; -1 if none.
export function sentenceWith(sentences, text, preferred) {
  const order = [preferred, ...sentences.keys()].filter((i) => i >= 0 && i < sentences.length);
  return order.find((i) => find(sentences[i], text, { wholeOnly: true }) !== null) ?? -1;
}

// POST /attempt's score: `choices[i]` is the option picked for `questions[i]`.
export function scoreAnswers(questions, choices) {
  const score = { correctEn: 0, totalEn: 0, correctFr: 0, totalFr: 0 };
  questions.forEach((q, i) => {
    const lang = q.lang === 'fr' ? 'Fr' : 'En';
    score[`total${lang}`]++;
    if (choices[i] === q.answer) score[`correct${lang}`]++;
  });
  return score;
}

export function scoreLine({ correctEn, totalEn, correctFr, totalFr }) {
  return [
    totalEn ? `English ${correctEn}/${totalEn}` : null,
    totalFr ? `French ${correctFr}/${totalFr}` : null,
  ].filter(Boolean).join(' · ');
}

// Whether to offer an adapted version: the text is more than one band harder than `selected`.
export function offersAdaptation(band, selected) {
  const at = bandIndex(band);
  const chosen = bandIndex(selected);
  return at !== -1 && chosen !== -1 && at > chosen + 1;
}

export function bandChip({ band, pct }) {
  const found = BANDS[bandIndex(band)];
  return found ? `${found.label} · ${Math.round(pct * 100)}% known` : null;
}

function hostName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Source';
  }
}

// The credit line (spec §3): who wrote it, the source linked to the original, the licence.
export function creditParts({ source, credits, sourceUrl, licence, licenceUrl }) {
  return [
    credits ? { text: credits, lang: 'fr' } : null,
    sourceUrl ? { text: SOURCE_NAMES[source] ?? hostName(sourceUrl), href: sourceUrl } : null,
    licence ? (licenceUrl ? { text: licence, href: licenceUrl } : { text: licence }) : null,
  ].filter(Boolean);
}
