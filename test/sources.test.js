import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readZip } from '../server/readings/zip.js';
import { htmlToText } from '../server/readings/html-text.js';
import { parseStorybook } from '../server/readings/sources/storybooks.js';
import { parseEpub } from '../server/readings/sources/storyweaver.js';
import { vikidiaArticle } from '../server/readings/sources/vikidia.js';
import { wikisourceText } from '../server/readings/sources/wikisource.js';
import { buildZip } from './helpers/zip-builder.js';

const read = (name) => readFileSync(new URL(`./fixtures/readings/${name}`, import.meta.url), 'utf8');
const asText = (zip) => Object.fromEntries([...zip].map(([name, data]) => [name, data.toString('utf8')]));

test('readZip reads stored and deflated entries', () => {
  const files = { 'a.txt': 'x', 'dossier/été.xhtml': '<p>Il fait très chaud.</p>'.repeat(20) };
  assert.deepEqual(asText(readZip(buildZip(files, { deflate: false }))), files);
  assert.deepEqual(asText(readZip(buildZip(files, { deflate: true }))), files);
});

test('readZip skips directory entries and rejects a file that is not a zip', () => {
  assert.deepEqual([...readZip(buildZip({ 'OEBPS/': '', 'OEBPS/a.txt': 'x' })).keys()], ['OEBPS/a.txt']);
  assert.throws(() => readZip(Buffer.from('Bonjour, ceci est un fichier texte.')), /not a zip file/);
});

test('htmlToText keeps paragraphs, drops scripts, tables, references, and decodes entities', () => {
  assert.equal(htmlToText('<p>L&#8217;eau&nbsp;!</p><table><tr><td>x</td></tr></table><p>Il <b>pleut</b><sup class="reference">[1]</sup>.</p><script>x</script>'),
    'L’eau\u00a0!\n\nIl pleut.');
});

test('htmlToText: block tags break paragraphs, source line breaks do not, removed elements may nest', () => {
  const html = '<!-- note --><div class="noprint"><div>caché</div> aussi caché</div>'
    + '<h3>Titre<span class="mw-editsection">[modifier]</span></h3>'
    + '<p>Une phrase\n  sur deux lignes.<br>Après&#x20;le&#32;saut &laquo;&#160;oui&#160;&raquo;&hellip;</p>'
    + '<figure><figcaption>Légende</figcaption></figure><ul><li>un</li><li>deux &amp; trois</li></ul>'
    + '<style>p { color: red; }</style>';
  assert.equal(htmlToText(html),
    'Titre\n\nUne phrase sur deux lignes.\n\nAprès le saut «\u00a0oui\u00a0»…\n\nun\n\ndeux & trois');
});

test('htmlToText strips byte-order marks and zero-width characters everywhere', () => {
  assert.equal(htmlToText('<p>\uFEFFLe\u200b cha\u200dt\u2060 dort\u200c.\uFEFF</p><p>\u200b</p><p>Il &#xFEFF;pleut&#8203;.</p>'),
    'Le chat dort.\n\nIl pleut.');
});

test('parseStorybook: title, pages as paragraphs, credits without the licence block', () => {
  const s = parseStorybook(read('storybooks-fr.md'));
  assert.equal(s.title, 'Un homme très grand');
  assert.ok(s.text.startsWith('Sa houe était trop courte.\n\nSa porte'));
  assert.ok(s.text.endsWith('Il vécut pendant de longues années.'));
  assert.equal(s.text.split('\n\n').length, 11);
  assert.ok(!s.text.includes('License'));
  assert.equal(s.credits, 'Texte : Cornelius Gulere · Illustrations : Catherine Groenewald · Traduction : Isabelle Duston, Véronique Biddau');
  assert.equal(s.licence, 'CC BY 4.0');
});

test('parseStorybook reads the English original too', () => {
  const s = parseStorybook(read('storybooks-en.md'));
  assert.equal(s.title, 'A very tall man');
  assert.ok(s.text.startsWith('His hoe was too short.\n\n'));
  assert.equal(s.credits, 'Texte : Cornelius Gulere · Illustrations : Catherine Groenewald');
  assert.equal(s.licence, 'CC BY 4.0');
});

const page = (body) => `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Page</title></head><body>${body}</body></html>`;

test('parseEpub follows the spine and drops attribution pages', () => {
  const buf = buildZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf': `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Le gros roi</dc:title><dc:creator opf:role="aut">A</dc:creator><dc:creator>B</dc:creator></metadata>
      <manifest>
        <item id="attrib" href="attrib.xhtml" media-type="application/xhtml+xml"/>
        <item href="Text/p2.xhtml" id="p2" media-type="application/xhtml+xml"/>
        <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
        <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine toc="ncx"><itemref idref="p1"/><itemref idref="p2"/><itemref idref="attrib"/></spine>
    </package>`,
    'OEBPS/p1.xhtml': page('<p>Le roi court.</p>'),
    'OEBPS/Text/p2.xhtml': page('<div><img src="chien.jpg"/></div><p>Le chien aussi.</p>'),
    'OEBPS/attrib.xhtml': page('<p>This book was made possible by Pratham Books. It is licensed under a Creative Commons license. Read more stories on StoryWeaver.</p>'),
    'OEBPS/cover.xhtml': page('<p>Couverture</p>'),
  });
  assert.deepEqual(parseEpub(buf), { title: 'Le gros roi', text: 'Le roi court.\n\nLe chien aussi.', credits: 'A, B' });
});

const sentence = 'Le petit chat noir dort sur le tapis rouge.';
const doc = (body) => `<!DOCTYPE html><html><head><title>Titre</title></head><body><h1>Titre</h1><div id="mw-content-text"><div class="mw-content-ltr mw-parser-output">${body}</div></div></body></html>`;

test('vikidiaArticle keeps the lead section, caps 400 words at a sentence end, null when under 40 words', () => {
  const chat = vikidiaArticle({ title: 'Chat', html: read('vikidia-chat.html') });
  assert.equal(chat.title, 'Chat');
  assert.ok(chat.text.startsWith('Le chat domestique (nom scientifique\u00a0: Felis catus) est un mammifère carnivore de la famille des félidés (félins).'), chat.text.slice(0, 120));
  assert.ok(chat.text.endsWith("grâce à leur pupille qui se dilate bien plus que celle de l'humain."));
  for (const junk of ['Chat\n', 'Tu lis', 'homonym', 'Felidae', 'Modifier', 'Description', 'pèse environ']) {
    assert.ok(!chat.text.includes(junk), junk);
  }

  const long = vikidiaArticle({ title: 'Long', html: doc(`<p>${Array(50).fill(sentence).join(' ')}</p><h2>Suite</h2><p>Plus loin.</p>`) });
  assert.equal(long.text, Array(44).fill(sentence).join(' '));

  const forty = `${Array(4).fill(sentence).join(' ')} Il dort bien aujourd’hui.`;
  assert.equal(vikidiaArticle({ title: 'Quarante', html: doc(`<p>${forty}</p><h2>Suite</h2>${`<p>${sentence}</p>`.repeat(10)}`) }).text, forty);
  const thirtyNine = `${Array(4).fill(sentence).join(' ')} Il dort bien.`;
  assert.equal(vikidiaArticle({ title: 'Court', html: doc(`<p>${thirtyNine}</p><h2>Suite</h2>${`<p>${sentence}</p>`.repeat(10)}`) }), null);
});

test('vikidiaArticle keeps lead paragraphs only and works without the page wrapper', () => {
  const lead = `<p>${Array(3).fill(sentence).join(' ')}</p><p>${Array(3).fill(sentence).join(' ')}</p>`;
  const a = vikidiaArticle({ title: 'Sans cadre', html: `<div style="text-indent: 30px;"><i>Pour en savoir plus, lire l’article.</i></div>${lead}<h2>Suite</h2>` });
  assert.equal(a.text, `${Array(3).fill(sentence).join(' ')}\n\n${Array(3).fill(sentence).join(' ')}`);
});

test('vikidiaArticle skips titles containing ":" and disambiguation pages', () => {
  const body = doc(`<p>${Array(10).fill(sentence).join(' ')}</p>`);
  assert.ok(vikidiaArticle({ title: 'Chat', html: body }));
  assert.equal(vikidiaArticle({ title: 'Portail:Chats', html: body }), null);
  assert.equal(vikidiaArticle({ title: 'Abeille (homonymie)', html: body }), null);
  const banner = doc(`<div style="text-indent: 30px;"><span typeof="mw:File"><span title="Homonymie"></span></span> <i>Sur cette page d'homonymie, tu trouveras différents sujets qui ont le même nom&nbsp;!</i></div><p>${Array(10).fill(sentence).join(' ')}</p>`);
  assert.equal(vikidiaArticle({ title: 'Accord', html: banner }), null);
  assert.equal(vikidiaArticle({ title: 'Accord', html: banner.replace("page d'homonymie", 'page d&#39;homonymie') }), null);
  assert.equal(vikidiaArticle({ title: 'Accord', html: banner.replace("page d'homonymie", 'page d’homonymie') }), null);
  // A normal article whose hatnote links to its disambiguation page is kept.
  assert.ok(read('vikidia-chat.html').includes('Chat_(homonymie)'));
  assert.ok(vikidiaArticle({ title: 'Chat', html: read('vikidia-chat.html') }));
});

test('vikidiaArticle skips mwoffliner redirect stubs', () => {
  const stub = `<html><head><meta charset="UTF-8"><meta http-equiv="refresh" content="0;URL='./Chat'"><title>Minou</title></head><body>${`<p>${sentence}</p>`.repeat(10)}</body></html>`;
  assert.equal(vikidiaArticle({ title: 'Minou', html: stub }), null);
});

test('wikisourceText drops page numbers, headers and notes', () => {
  const text = wikisourceText(read('wikisource-fable.html'));
  assert.ok(text.startsWith('MAiſtre Corbeau ſur un arbre perché,\n\nTenoit en ſon bec un fromage.\n\n'), text.slice(0, 120));
  assert.ok(text.endsWith('Jura, mais un peu tard, qu’on ne l’y prendroit plus.'));
  assert.equal(text.split('\n\n').length, 18);
  for (const junk of ['Jean de La Fontaine', 'autres éditions', 'Barbin', 'aistre:aître', 'Le Corbeau & le Renard', 'II.', '\uFEFF']) {
    assert.ok(!text.includes(junk), junk);
  }

  const notes = '<div class="mw-heading mw-heading2"><h2 id="Chapitre">Chapitre premier</h2></div>'
    + '<p>Il était une fois<sup class="reference"><a href="#cite_note-1">[1]</a></sup> un roi.<span class="pagenum ws-pagenum" id="12"></span></p>'
    + '<h2><span class="mw-headline" id="Notes">Notes</span></h2>'
    + '<div class="mw-references-wrap"><ol class="references"><li id="cite_note-1">Une note.</li></ol></div>';
  assert.equal(wikisourceText(notes), 'Il était une fois un roi.');
});

test('wikisourceText drops paragraphs written in capitals only (running titles, section numbers)', () => {
  const text = wikisourceText(read('wikisource-perrault.html'));
  assert.ok(text.startsWith('Il était une fois une petite fille de village, la plus éveillée qu’on eût su voir'), text.slice(0, 120));
  assert.ok(text.endsWith('ce méchant Loup se jeta sur le petit Chaperon rouge, et la mangea.'));
  for (const junk of ['LES CONTES DE PERRAULT', 'CONTE.', 'Casterman']) assert.ok(!text.includes(junk), junk);

  assert.equal(wikisourceText('<p>I</p><p>— Deux dindes truffées, Garrigou ?</p><p>II.</p><p>POUR M. LE DUC</p><p>Un homme.</p>'),
    '— Deux dindes truffées, Garrigou ?\n\nUn homme.');
});
