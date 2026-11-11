import { Router } from 'express';
import { BANDS, bandIndex, bandOf, coverage, loadKnown, usefulness } from '../readings/coverage.js';
import { loadLemmatizer, sentencesOf } from '../readings/lemmas.js';
import { getSettings } from '../settings.js';

const WORDS_PER_MINUTE = 100;

// An adaptation is grouped with its original's source.
const groupSource = (r) => (r.adapted_from !== null ? r.original_source : r.source);

// Which readings each source filter shows.
const SOURCE_GROUPS = {
  all: () => true,
  stories: (r) => ['storybooks', 'storyweaver', 'curated'].includes(groupSource(r)),
  articles: (r) => groupSource(r) === 'vikidia',
  classics: (r) => groupSource(r) === 'wikisource',
  tutor: (r) => r.source === 'llm' && r.adapted_from === null,
};

const BAND_ERROR = `band must be one of ${BANDS.map((b) => b.id).join(', ')}`;
const SOURCE_ERROR = `source must be one of ${Object.keys(SOURCE_GROUPS).join(', ')}`;

// The reading's sentences as the reader groups them (index = sentence index), with where each starts.
export function readingSentences(row) {
  return sentencesOf(row.body_fr);
}

function libraryRow(r, cov, band) {
  const words = r.word_count ?? r.lemmas.length;
  return {
    id: r.id, title: r.title, source: r.source, sourceLevel: r.source_level, words,
    minutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)), pct: cov.pct, band, newWords: cov.unknown.size,
    read: r.read_at !== null, hasAudio: Boolean(r.audio_url), adaptedFrom: r.adapted_from,
  };
}

// The band with texts closest to `band`; a tie goes to the easier one.
function nearestBand(counts, band) {
  const at = bandIndex(band);
  let best = null;
  BANDS.forEach(({ id }, i) => {
    const count = counts.get(id);
    if (count > 0 && (best === null || Math.abs(i - at) < best.distance)) best = { distance: Math.abs(i - at), band: id, count };
  });
  return best && { band: best.band, count: best.count };
}

export function libraryRoutes({ pool }) {
  const router = Router();

  router.get('/library', async (req, res) => {
    const band = req.query.band ?? (await getSettings(pool)).reading_band;
    const source = req.query.source ?? 'all';
    if (typeof band !== 'string' || bandIndex(band) === -1) return res.status(400).json({ error: BAND_ERROR });
    if (typeof source !== 'string' || !Object.hasOwn(SOURCE_GROUPS, source)) {
      return res.status(400).json({ error: SOURCE_ERROR });
    }

    const lz = await loadLemmatizer(pool);
    const known = await loadKnown(pool, lz);
    const { rows } = await pool.query(
      `select r.id, r.title, r.source, r.source_level, r.word_count, r.read_at, r.audio_url, r.adapted_from, r.lemmas,
              o.source as original_source
         from readings r left join readings o on o.id = r.adapted_from
        where r.lemmas is not null`,
    );

    const counts = new Map();
    const listed = [];
    for (const r of rows) {
      if (!SOURCE_GROUPS[source](r)) continue;
      const cov = coverage(r.lemmas, known);
      const rowBand = bandOf(cov.pct);
      counts.set(rowBand, (counts.get(rowBand) ?? 0) + 1);
      if (rowBand === band) listed.push({ row: libraryRow(r, cov, rowBand), score: usefulness(cov.unknown, lz) });
    }
    listed.sort((a, b) => b.score - a.score || Number(a.row.read) - Number(b.row.read)
      || a.row.words - b.row.words || a.row.id - b.row.id);

    res.json({ band, readings: listed.map((x) => x.row), nearest: listed.length ? null : nearestBand(counts, band) });
  });

  return router;
}
