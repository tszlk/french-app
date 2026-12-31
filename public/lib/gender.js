const GENDERS = { m: 'Masculine', f: 'Feminine', mf: 'Masculine or feminine' };
const KINDS = { noun: 'noun', adj: 'adjective' };

// "Feminine noun" for a word's gender ('m' | 'f' | 'mf') and part of speech ('noun' | 'adj'); null
// without a gender.
export function genderLabel(gender, pos) {
  const label = GENDERS[gender];
  if (!label) return null;
  return KINDS[pos] ? `${label} ${KINDS[pos]}` : label;
}
