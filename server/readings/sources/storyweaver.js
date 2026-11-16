import { htmlToText } from '../html-text.js';

// A StoryWeaver `/api/v1/stories/<slug>/read` reply: the story pages in order, without their `2/10`
// page counters. The front cover has the title and `Author: …` style credit lines.

const CREDITS = [['Author', 'Texte'], ['Illustrator', 'Illustrations'], ['Translator', 'Traduction']];
const PAGE_COUNTER = /^\d+\s*\/\s*\d+$/;
const FALLBACK_CREDITS = 'StoryWeaver (Pratham Books)';

const lines = (page) => (page ? htmlToText(page.html ?? '').split('\n\n') : []);

export function parseStoryweaverRead(json) {
  const pages = [...(json?.data?.pages ?? [])].sort((a, b) => a.pagePostion - b.pagePostion);
  const text = pages
    .filter((p) => p.pageType === 'StoryPage')
    .map((p) => lines(p).filter((line) => !PAGE_COUNTER.test(line)).join('\n\n'))
    .filter(Boolean)
    .join('\n\n');

  const front = lines(pages.find((p) => p.pageType === 'FrontCoverPage'));
  const names = new Map();
  for (const line of front) {
    const [, key, value] = line.match(/^(\w+)\s*:\s*(.+)$/) ?? [];
    if (CREDITS.some(([k]) => k === key)) names.set(key, [...(names.get(key) ?? []), value.trim()]);
  }
  const authors = (json?.data?.authors ?? []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean);
  const credits = CREDITS.filter(([key]) => names.has(key)).map(([key, label]) => `${label} : ${names.get(key).join(', ')}`).join(' · ')
    || authors.join(', ') || FALLBACK_CREDITS;

  return { title: front[0] || null, text, credits };
}
