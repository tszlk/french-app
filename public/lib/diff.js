import { escapeHtml } from './dom.js';

// Segments come from POST /api/answer. 'same' + 'wrong' spell the learner's answer,
// 'same' + 'missing' spell the target; the missing text is only shown once the answer is final.
export function diffHtml(segments, { final = false } = {}) {
  return (segments ?? [])
    .map(({ text, kind }) => {
      const t = escapeHtml(text);
      if (kind === 'wrong') return `<del class="d-wrong">${t}</del>`;
      if (kind === 'missing') return final ? `<ins class="d-missing">${t}</ins>` : '';
      return `<span class="d-same">${t}</span>`;
    })
    .join('');
}

export function hasMistakes(segments) {
  return (segments ?? []).some((s) => s.kind !== 'same');
}
