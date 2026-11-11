// The reading library's difficulty bands, easiest first. A text is in the first band whose `min`
// (inclusive) its known-word coverage reaches.
export const BANDS = [
  { id: 'easy', label: 'Easy', min: 0.98, range: '98%+' },
  { id: 'comfortable', label: 'Comfortable', min: 0.95, range: '95–98%' },
  { id: 'stretch', label: 'Stretch', min: 0.90, range: '90–95%' },
  { id: 'hard', label: 'Hard', min: 0.85, range: '85–90%' },
  { id: 'deep', label: 'Deep end', min: 0, range: 'under 85%' },
];

export function bandOf(pct) {
  return (BANDS.find((band) => pct >= band.min) ?? BANDS.at(-1)).id;
}

// The band's position in BANDS (0 = easy); -1 for an unknown id.
export function bandIndex(id) {
  return BANDS.findIndex((band) => band.id === id);
}
