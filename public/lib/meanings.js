// "frog, little frog" → ['frog', 'little frog']: trimmed, blanks and repeats dropped.
export function parseMeanings(text) {
  const seen = new Set();
  const meanings = [];
  for (const piece of String(text ?? '').split(',')) {
    const meaning = piece.trim().replace(/\s+/g, ' ');
    const key = meaning.toLowerCase();
    if (!meaning || seen.has(key)) continue;
    seen.add(key);
    meanings.push(meaning);
  }
  return meanings;
}
