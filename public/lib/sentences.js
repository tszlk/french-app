const TERMINATOR = /[.!?…]/;
// Closing quotes and brackets (French puts a space before ») stay with the sentence they end.
const CLOSER = /^[\s\u00a0\u202f]*[»"”’)\]]/;

const startsLowercase = (word) => word !== undefined && word[0] !== word[0].toUpperCase();

function sentenceEnd(text) {
  let end = text.length;
  while (end > 0 && !TERMINATOR.test(text[end - 1])) end--;
  for (let m = CLOSER.exec(text.slice(end)); m; m = CLOSER.exec(text.slice(end))) end += m[0].length;
  return end;
}

// Groups a reading's runs (GET /api/readings/:id `words`) into sentences. A punctuation run
// holding . ! ? or … ends a sentence unless the next word is lowercase (« Salut ! » dit-il);
// the run is cut after the terminator, so the space that follows starts the next sentence.
// Every run lands in exactly one sentence, in order: joining them gives the text back.
export function splitSentences(runs) {
  const groups = [];
  let current = [];
  // nextWords[i]: the text of the first word run after run i.
  const nextWords = new Array(runs.length);
  for (let i = runs.length - 1, next; i >= 0; i--) {
    nextWords[i] = next;
    if (runs[i].isWord) next = runs[i].text;
  }
  runs.forEach((run, i) => {
    const nextWord = nextWords[i];
    if (run.isWord || !TERMINATOR.test(run.text) || startsLowercase(nextWord)) {
      current.push(run);
      return;
    }
    const cut = sentenceEnd(run.text);
    current.push({ ...run, text: run.text.slice(0, cut) });
    groups.push(current);
    current = cut < run.text.length ? [{ ...run, text: run.text.slice(cut) }] : [];
  });
  if (current.length) {
    // Trailing space with no words belongs to the last sentence.
    if (groups.length && !current.some((r) => r.isWord)) groups.at(-1).push(...current);
    else groups.push(current);
  }
  return groups.map((group) => ({ runs: group, text: group.map((r) => r.text).join('').trim() }));
}
