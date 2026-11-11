// Storybooks Canada markdown (github.com/global-asp/sbc-source): `# Title`, pages separated by lines
// that are just `##`, and a last block of `* Key: value` lines.

const CREDITS = [['Text', 'Texte'], ['Illustration', 'Illustrations'], ['Translation', 'Traduction']];
const LICENCES = { 'CC-BY': 'CC BY 4.0' };

const isMeta = (block) => block.length > 0 && block.every((line) => /^\* [^:]+:/.test(line));

export function parseStorybook(md) {
  const lines = md.replace(/^\uFEFF/, '').split(/\r?\n/);
  const blocks = [[]];
  for (const line of lines) {
    if (line.trim() === '##') blocks.push([]);
    else if (line.trim()) blocks.at(-1).push(line.trim());
  }

  const head = blocks.shift();
  const title = (head.find((line) => line.startsWith('# ')) ?? '').slice(2).trim();
  const meta = {};
  const pages = [];
  for (const block of blocks) {
    if (isMeta(block)) {
      for (const line of block) {
        const [, key, value] = line.match(/^\* ([^:]+):\s*(.*)$/);
        meta[key.trim()] = value.trim();
      }
    } else if (block.length) {
      pages.push(...block);
    }
  }

  const credits = CREDITS.filter(([key]) => meta[key]).map(([key, label]) => `${label} : ${meta[key]}`).join(' · ');
  const licenceKey = (meta.License ?? '').replace(/^\[|\]$/g, '');
  return { title, text: pages.join('\n\n'), credits, licence: LICENCES[licenceKey] ?? licenceKey };
}
