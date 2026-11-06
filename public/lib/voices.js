const GOOD_VOICE = /Natural|Google|Online/i;

const isFrench = (voice) => /^fr([-_]|$)/i.test(voice.lang ?? '');

// French voices only: preferred names first (in the given order), then the
// natural/online voices, then the rest; ties keep their original order.
export function pickFrenchVoices(voices, preferred = []) {
  const rank = (voice) => {
    const i = preferred.indexOf(voice.name);
    if (i !== -1) return i;
    return preferred.length + (GOOD_VOICE.test(voice.name) ? 0 : 1);
  };
  return voices
    .filter(isFrench)
    .map((voice, index) => ({ voice, index, rank: rank(voice) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.voice);
}
