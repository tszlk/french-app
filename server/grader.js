const TYPO_MIN_LENGTH = 5;

export function stripAccents(s) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/æ/g, 'ae').replace(/Æ/g, 'AE');
}

export function normalize(s, { stripArticles = false, lang } = {}) {
  let out = s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘ʼ]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?…]+$/u, '')
    .trim();
  if (lang === 'fr') out = out.replace(/œ/g, 'oe').replace(/æ/g, 'ae');
  if (stripArticles && lang === 'en') out = out.replace(/^(the|a|an|to) /, '');
  return out;
}

function distanceMatrix(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return d;
}

export function levenshtein(a, b) {
  const x = Array.from(a);
  const y = Array.from(b);
  return distanceMatrix(x, y)[x.length][y.length];
}

// Character diff of answer against target. Concatenating 'same'+'wrong' texts
// gives the answer; concatenating 'same'+'missing' texts gives the target.
function charDiff(answer, target) {
  const a = Array.from(answer);
  const b = Array.from(target);
  const d = distanceMatrix(a, b);
  const ops = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && d[i][j] === d[i - 1][j - 1]) {
      ops.push({ same: a[--i] }); j--;
    } else if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + 1) {
      ops.push({ wrong: a[--i], missing: b[--j] });
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      ops.push({ wrong: a[--i] });
    } else {
      ops.push({ missing: b[--j] });
    }
  }
  ops.reverse();

  const segments = [];
  const push = (text, kind) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last && last.kind === kind) last.text += text;
    else segments.push({ text, kind });
  };
  let wrong = '';
  let missing = '';
  const flush = () => { push(wrong, 'wrong'); push(missing, 'missing'); wrong = ''; missing = ''; };
  for (const op of ops) {
    if (op.same !== undefined) {
      flush();
      push(op.same, 'same');
    } else {
      wrong += op.wrong ?? '';
      missing += op.missing ?? '';
    }
  }
  flush();
  return segments;
}

// A typo is a single edit inside one target word of 5+ characters; every other
// word must match, so short words (articles, verb forms) never get leniency.
function isWordTypo(answer, target) {
  const answerWords = answer.split(' ');
  const targetWords = target.split(' ');
  if (answerWords.length !== targetWords.length) return false;
  const differing = targetWords
    .map((word, i) => ({ word, given: answerWords[i] }))
    .filter(({ word, given }) => word !== given);
  if (differing.length !== 1) return false;
  const { word, given } = differing[0];
  return Array.from(word).length >= TYPO_MIN_LENGTH && levenshtein(given, word) === 1;
}

export function checkAnswer(answer, accepted, { lang }) {
  const opts = { stripArticles: lang === 'en', lang };
  const given = normalize(answer ?? '', opts);
  if (!given) return { verdict: 'empty', matched: null, diff: null };

  const targets = accepted.map((original) => {
    const norm = normalize(original, opts);
    return { original, norm, bare: stripAccents(norm) };
  });
  const givenBare = stripAccents(given);

  const exact = targets.find((t) => t.norm === given);
  if (exact) return { verdict: 'correct', matched: exact.original, diff: null };

  const accent = targets.find((t) => t.bare === givenBare);
  if (accent) return { verdict: 'accent', matched: accent.original, diff: charDiff(given, accent.norm) };

  const ranked = targets
    .map((t) => ({ ...t, dist: levenshtein(givenBare, t.bare) }))
    .sort((x, y) => x.dist - y.dist);
  const typo = ranked.find((t) => t.dist === 1 && isWordTypo(givenBare, t.bare));
  if (typo) return { verdict: 'typo', matched: typo.original, diff: charDiff(given, typo.norm) };

  const closest = ranked[0];
  return { verdict: 'wrong', matched: null, diff: closest ? charDiff(given, closest.norm) : null };
}
