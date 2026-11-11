import path from 'node:path';
import { readZip } from '../zip.js';
import { decodeEntities, htmlToText } from '../html-text.js';

// A StoryWeaver ePub: the story pages in spine order, without the attribution pages at the end.

const ATTRIBUTION = /Creative Commons|storyweaver\.org/i;

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined);
const textOf = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))]
  .map((m) => decodeEntities(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim())
  .filter(Boolean);

function decodeHref(href) {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

function entry(files, name) {
  const data = files.get(name);
  if (!data) throw new Error(`ePub is missing ${name}`);
  return data.toString('utf8');
}

export function parseEpub(buffer) {
  const files = readZip(buffer);
  const rootfile = entry(files, 'META-INF/container.xml').match(/<rootfile\b[^>]*>/)?.[0];
  const opfPath = rootfile && attr(rootfile, 'full-path');
  if (!opfPath) throw new Error('ePub container.xml names no package file');
  const opf = entry(files, opfPath);

  const hrefs = new Map();
  for (const [item] of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = attr(item, 'id');
    const href = attr(item, 'href');
    if (id && href) hrefs.set(id, path.posix.join(path.posix.dirname(opfPath), decodeHref(decodeEntities(href).split('#')[0])));
  }

  const pages = [];
  for (const [ref] of opf.matchAll(/<itemref\b[^>]*>/g)) {
    const href = hrefs.get(attr(ref, 'idref'));
    if (!href || !files.has(href)) continue;
    const xhtml = files.get(href).toString('utf8');
    const body = xhtml.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? xhtml;
    if (ATTRIBUTION.test(body)) continue;
    const text = htmlToText(body);
    if (text) pages.push(text);
  }

  return { title: textOf(opf, 'dc:title')[0] ?? '', text: pages.join('\n\n'), credits: textOf(opf, 'dc:creator').join(', ') };
}
