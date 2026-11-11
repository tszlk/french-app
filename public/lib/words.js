const WORD = /[\p{L}\p{M}\p{N}]+(?:['’ʼ][\p{L}\p{M}\p{N}]+)*/gu;
// L'école → L' + école; aujourd'hui stays whole.
const ELISION = /^(jusqu|lorsqu|puisqu|quoiqu|qu|[cdjlmnst])['’ʼ](.+)$/iu;

// The form a word is matched on: lowercase, with a plain apostrophe.
export const wordKey = (text) => text.toLowerCase().replace(/[’ʼ]/g, "'");

function splitElision(word) {
  const m = word.match(ELISION);
  return m ? [word.slice(0, m[1].length + 1), ...splitElision(m[2])] : [word];
}

// The whole text, in order, as surface runs: words (elisions split off) and the
// spaces/punctuation between them, so joining every run's text gives the text back.
export function segment(text) {
  const runs = [];
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index), isWord: false });
    for (const word of splitElision(m[0])) runs.push({ text: word, isWord: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at), isWord: false });
  return runs;
}
