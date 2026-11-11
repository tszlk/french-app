import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openZim } from '../server/readings/zim.js';
import { buildZim } from './helpers/zim-builder.js';

const ENTRIES = [
  { ns: 'C', url: 'Chat', title: 'Chat', mime: 'text/html', content: '<p>Le chat dort sur le tapis.</p>' },
  { ns: 'C', url: 'Abeille', title: 'Abeille', mime: 'text/html', content: '<p>L’abeille fait du miel.</p>' },
  { ns: 'C', url: 'Minou', title: 'Minou', redirectTo: 0 },
  { ns: 'C', url: 'style.css', mime: 'text/css', content: 'p { color: red; }' },
];

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'zim-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeZim(name, buffer) {
  const file = path.join(dir, name);
  await writeFile(file, buffer);
  return file;
}

async function readAll(file) {
  const zim = await openZim(file);
  try {
    const out = [];
    for await (const a of zim.articles()) out.push([a.url, a.title, a.html]);
    return out;
  } finally {
    await zim.close();
  }
}

const EXPECTED = [
  ['Abeille', 'Abeille', '<p>L’abeille fait du miel.</p>'],
  ['Chat', 'Chat', '<p>Le chat dort sur le tapis.</p>'],
];

test('lists html articles in URL order with titles, skipping redirects and other mime types', async () => {
  const file = await writeZim('plain.zim', buildZim(ENTRIES));
  const zim = await openZim(file);
  const out = [];
  for await (const a of zim.articles()) out.push([a.title, a.html]);
  await zim.close();
  assert.deepEqual(out.map((a) => a[0]), ['Abeille', 'Chat']);
  assert.deepEqual(await readAll(file), EXPECTED);
});

test('an empty title means the title is the url', async () => {
  const file = await writeZim('untitled.zim', buildZim([{ ns: 'C', url: 'Lune', mime: 'text/html', content: '<p>La lune.</p>' }]));
  assert.deepEqual(await readAll(file), [['Lune', 'Lune', '<p>La lune.</p>']]);
});

test('reads articles in the old A namespace', async () => {
  const file = await writeZim('old.zim', buildZim([
    { ns: 'A', url: 'Lune', title: 'Lune', mime: 'text/html', content: '<p>La lune.</p>' },
    { ns: 'M', url: 'Title', mime: 'text/plain', content: 'Vikidia' },
  ]));
  assert.deepEqual(await readAll(file), [['Lune', 'Lune', '<p>La lune.</p>']]);
});

test('reads zstd clusters', async () => {
  const file = await writeZim('zstd.zim', buildZim(ENTRIES, { compression: 5 }));
  assert.deepEqual(await readAll(file), EXPECTED);
});

test('xz clusters fail with a clear message', async () => {
  const buffer = buildZim(ENTRIES);
  const clusterPtrPos = Number(buffer.readBigUInt64LE(48));
  buffer[Number(buffer.readBigUInt64LE(clusterPtrPos))] = 4;
  const zim = await openZim(await writeZim('xz.zim', buffer));
  try {
    await assert.rejects(async () => { for await (const _ of zim.articles()); }, /xz-compressed ZIM files are not supported/);
  } finally {
    await zim.close();
  }
});

test('articleCount is the header entry count', async () => {
  const zim = await openZim(await writeZim('count.zim', buildZim(ENTRIES)));
  assert.equal(zim.articleCount, 4);
  await zim.close();
});

test('rejects a file that is not ZIM', async () => {
  const textFile = await writeZim('notes.txt', 'Bonjour, ceci est un fichier texte.\n');
  await assert.rejects(openZim(textFile), /not a ZIM file/);
  const tiny = await writeZim('tiny.zim', 'ZIM');
  await assert.rejects(openZim(tiny), /not a ZIM file/);
});
