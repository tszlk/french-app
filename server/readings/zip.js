import zlib from 'node:zlib';

// Reads a ZIP archive through its central directory. Stored and deflated entries only, no ZIP64.

const END_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;

function findEnd(buffer) {
  const stop = Math.max(0, buffer.length - END_SIZE - MAX_COMMENT);
  for (let i = buffer.length - END_SIZE; i >= stop; i--) {
    if (buffer.readUInt32LE(i) === END_SIG) return i;
  }
  throw new Error('not a zip file');
}

export function readZip(buffer) {
  const end = findEnd(buffer);
  const count = buffer.readUInt16LE(end + 10);
  let pos = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || pos === 0xffffffff) throw new Error('ZIP64 archives are not supported');

  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CENTRAL_SIG) throw new Error('zip central directory is malformed');
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const size = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localPos = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLength);
    pos += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;

    if (buffer.readUInt32LE(localPos) !== LOCAL_SIG) throw new Error(`zip entry ${name} is malformed`);
    const dataPos = localPos + 30 + buffer.readUInt16LE(localPos + 26) + buffer.readUInt16LE(localPos + 28);
    const raw = buffer.subarray(dataPos, dataPos + compressedSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`zip compression method ${method} is not supported (${name})`);
    if (data.length !== size || zlib.crc32(data) !== crc) throw new Error(`zip entry ${name} is corrupt`);
    files.set(name, data);
  }
  return files;
}
