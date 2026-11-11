import { open } from 'node:fs/promises';
import zlib from 'node:zlib';

// A reader for just what the library needs from a ZIM file (https://wiki.openzim.org/wiki/ZIM_file_format):
// the HTML articles, in URL order. No search index, no checksum check.

const ZIM_MAGIC = 72173914;
const HEADER_SIZE = 80;
const REDIRECT = 0xffff;
const LINKTARGET = 0xfffe;
const DELETED = 0xfffd;
const WINDOW = 64 * 1024;

const isHtml = (mime) => mime === 'text/html' || mime?.startsWith('text/html;');

export async function openZim(file) {
  const fh = await open(file, 'r');
  try {
    return await readArchive(file, fh);
  } catch (err) {
    await fh.close();
    throw err;
  }
}

async function readAt(fh, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function readArchive(file, fh) {
  const { size } = await fh.stat();
  const header = await readAt(fh, 0, HEADER_SIZE);
  if (header.length < HEADER_SIZE || header.readUInt32LE(0) !== ZIM_MAGIC) {
    throw new Error(`${file} is not a ZIM file`);
  }
  const major = header.readUInt16LE(4);
  if (major !== 5 && major !== 6) throw new Error(`ZIM version ${major} is not supported`);
  const entryCount = header.readUInt32LE(24);
  const clusterCount = header.readUInt32LE(28);
  const urlPtrPos = Number(header.readBigUInt64LE(32));
  const clusterPtrPos = Number(header.readBigUInt64LE(48));
  const mimeListPos = Number(header.readBigUInt64LE(56));
  const checksumPos = Number(header.readBigUInt64LE(72));

  const mimes = await readMimeList(fh, mimeListPos, size);
  const urlPtrs = new BigUint64Array(entryCount);
  await fh.read(new Uint8Array(urlPtrs.buffer), 0, 8 * entryCount, urlPtrPos);
  const clusterPtrs = new BigUint64Array(clusterCount);
  await fh.read(new Uint8Array(clusterPtrs.buffer), 0, 8 * clusterCount, clusterPtrPos);

  // A cluster runs to the next cluster in the file, the last one to the checksum.
  const dataEnd = checksumPos > 0 && checksumPos <= size ? checksumPos : size;
  const starts = [...clusterPtrs].map(Number).sort((a, b) => a - b);
  const clusterEnd = (start) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= start) lo = mid + 1;
      else hi = mid;
    }
    return lo < starts.length ? starts[lo] : dataEnd;
  };

  // Dirents are read through a window, since neighbouring entries usually sit side by side.
  let window = { pos: 0, data: Buffer.alloc(0) };
  async function bytesAt(pos, length) {
    if (pos < window.pos || pos + length > window.pos + window.data.length) {
      window = { pos, data: await readAt(fh, pos, Math.max(length, WINDOW)) };
    }
    return window.data.subarray(pos - window.pos);
  }

  async function readDirent(index) {
    const pos = Number(urlPtrs[index]);
    let data = await bytesAt(pos, 16);
    const mime = data.readUInt16LE(0);
    if (mime === REDIRECT || mime === LINKTARGET || mime === DELETED) return null;
    const ns = String.fromCharCode(data[3]);
    if ((ns !== 'C' && ns !== 'A') || !isHtml(mimes[mime])) return null;
    const cluster = data.readUInt32LE(8);
    const blob = data.readUInt32LE(12);
    let urlEnd = data.indexOf(0, 16);
    let titleEnd = urlEnd === -1 ? -1 : data.indexOf(0, urlEnd + 1);
    if (titleEnd === -1) {
      data = await bytesAt(pos, WINDOW);
      urlEnd = data.indexOf(0, 16);
      titleEnd = urlEnd === -1 ? -1 : data.indexOf(0, urlEnd + 1);
      if (titleEnd === -1) throw new Error(`ZIM entry ${index} is malformed`);
    }
    const url = data.toString('utf8', 16, urlEnd);
    const title = data.toString('utf8', urlEnd + 1, titleEnd) || url;
    return { url, title, cluster, blob };
  }

  let cached = { number: -1, data: null, offsetSize: 4 };
  async function clusterData(number) {
    if (number === cached.number) return cached;
    if (number >= clusterCount) throw new Error(`ZIM cluster ${number} is out of range`);
    const start = Number(clusterPtrs[number]);
    const raw = await readAt(fh, start, clusterEnd(start) - start);
    const info = raw[0];
    const compression = info & 0x0f;
    let data;
    if (compression === 0 || compression === 1) data = raw.subarray(1);
    else if (compression === 5) data = zlib.zstdDecompressSync(raw.subarray(1));
    else if (compression === 4) throw new Error('xz-compressed ZIM files are not supported');
    else throw new Error(`ZIM cluster compression ${compression} is not supported`);
    cached = { number, data, offsetSize: info & 0x10 ? 8 : 4 };
    return cached;
  }

  async function blobText(cluster, blob) {
    const { data, offsetSize } = await clusterData(cluster);
    const offsetAt = (i) => (offsetSize === 8 ? Number(data.readBigUInt64LE(8 * i)) : data.readUInt32LE(4 * i));
    if ((blob + 1) * offsetSize >= offsetAt(0)) throw new Error(`ZIM blob ${blob} is out of range`);
    return data.toString('utf8', offsetAt(blob), offsetAt(blob + 1));
  }

  return {
    articleCount: entryCount,
    async* articles() {
      for (let i = 0; i < entryCount; i++) {
        const entry = await readDirent(i);
        if (!entry) continue;
        yield { url: entry.url, title: entry.title, html: await blobText(entry.cluster, entry.blob) };
      }
    },
    close: () => fh.close(),
  };
}

async function readMimeList(fh, pos, size) {
  let data = Buffer.alloc(0);
  for (;;) {
    if (data[0] === 0) return [];
    const end = data.indexOf('\0\0');
    if (end !== -1) return data.toString('utf8', 0, end).split('\0');
    if (pos + data.length >= size) throw new Error('ZIM mime list is malformed');
    data = Buffer.concat([data, await readAt(fh, pos + data.length, 4096)]);
  }
}
