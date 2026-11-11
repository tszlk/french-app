import zlib from 'node:zlib';

const HEADER_SIZE = 80;
const NO_PAGE = 0xffffffff;

const cstr = (s) => Buffer.from(`${s}\0`, 'utf8');

// A minimal ZIM v6.1 file: header, mime list, URL and title pointers, dirents, and one cluster
// holding every blob. redirectTo is the index of the target in entries. The checksum is zeroed.
export function buildZim(entries, { compression = 1 } = {}) {
  const sorted = entries.map((e, i) => ({ ...e, input: i }))
    .sort((a, b) => (a.ns + a.url < b.ns + b.url ? -1 : a.ns + a.url > b.ns + b.url ? 1 : 0));
  const indexOfInput = new Map(sorted.map((e, i) => [e.input, i]));

  const mimes = [...new Set(sorted.filter((e) => e.redirectTo === undefined).map((e) => e.mime))];
  const mimeList = Buffer.concat([...mimes.map(cstr), Buffer.from([0])]);

  const blobs = [];
  const dirents = sorted.map((e) => {
    const head = Buffer.alloc(e.redirectTo === undefined ? 16 : 12);
    head.writeUInt8(0, 2);
    head.write(e.ns, 3, 'latin1');
    head.writeUInt32LE(0, 4);
    if (e.redirectTo === undefined) {
      head.writeUInt16LE(mimes.indexOf(e.mime), 0);
      head.writeUInt32LE(0, 8);
      head.writeUInt32LE(blobs.length, 12);
      blobs.push(Buffer.from(e.content ?? '', 'utf8'));
    } else {
      head.writeUInt16LE(0xffff, 0);
      head.writeUInt32LE(indexOfInput.get(e.redirectTo), 8);
    }
    return Buffer.concat([head, cstr(e.url), cstr(e.title ?? '')]);
  });

  const offsets = Buffer.alloc(4 * (blobs.length + 1));
  let at = offsets.length;
  blobs.forEach((blob, i) => {
    offsets.writeUInt32LE(at, 4 * i);
    at += blob.length;
  });
  offsets.writeUInt32LE(at, 4 * blobs.length);
  const raw = Buffer.concat([offsets, ...blobs]);
  const body = compression === 5 ? zlib.zstdCompressSync(raw) : raw;
  const cluster = Buffer.concat([Buffer.from([compression]), body]);

  const mimeListPos = HEADER_SIZE;
  const urlPtrPos = mimeListPos + mimeList.length;
  const titlePtrPos = urlPtrPos + 8 * sorted.length;
  let direntPos = titlePtrPos + 4 * sorted.length;
  const urlPtrs = Buffer.alloc(8 * sorted.length);
  dirents.forEach((d, i) => {
    urlPtrs.writeBigUInt64LE(BigInt(direntPos), 8 * i);
    direntPos += d.length;
  });
  const titleKey = (e) => e.ns + (e.title || e.url);
  const byTitle = sorted.map((_, i) => i)
    .sort((a, b) => (titleKey(sorted[a]) < titleKey(sorted[b]) ? -1 : titleKey(sorted[a]) > titleKey(sorted[b]) ? 1 : 0));
  const titlePtrs = Buffer.alloc(4 * sorted.length);
  byTitle.forEach((idx, i) => titlePtrs.writeUInt32LE(idx, 4 * i));

  const clusterPtrPos = direntPos;
  const clusterPos = clusterPtrPos + 8;
  const clusterPtrs = Buffer.alloc(8);
  clusterPtrs.writeBigUInt64LE(BigInt(clusterPos));
  const checksumPos = clusterPos + cluster.length;

  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32LE(72173914, 0);
  header.writeUInt16LE(6, 4);
  header.writeUInt16LE(1, 6);
  header.writeUInt32LE(sorted.length, 24);
  header.writeUInt32LE(1, 28);
  header.writeBigUInt64LE(BigInt(urlPtrPos), 32);
  header.writeBigUInt64LE(BigInt(titlePtrPos), 40);
  header.writeBigUInt64LE(BigInt(clusterPtrPos), 48);
  header.writeBigUInt64LE(BigInt(mimeListPos), 56);
  header.writeUInt32LE(NO_PAGE, 64);
  header.writeUInt32LE(NO_PAGE, 68);
  header.writeBigUInt64LE(BigInt(checksumPos), 72);

  return Buffer.concat([header, mimeList, urlPtrs, titlePtrs, ...dirents, clusterPtrs, cluster, Buffer.alloc(16)]);
}
