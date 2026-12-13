// A ZIP writer, STORE method only (row 6.29).
//
// An Office document is a ZIP of XML parts, and the project takes no runtime
// dependencies, so this is the forty lines instead of a package. STORE (no
// compression) is deliberate: it is the one method every reader supports,
// there is no deflate implementation here to get subtly wrong, and diagram
// XML is small enough that the size difference does not matter.
//
// Timestamps are fixed at the DOS epoch (1980-01-01 00:00). A clock in the
// archive would make the same document export to different bytes every run,
// which turns "did anything change?" into a question a diff cannot answer.

import { TextEncoder } from 'node:util';

const encoder = new TextEncoder();

/** CRC-32 (IEEE 802.3, reflected, polynomial 0xEDB88320) lookup table. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes @returns {number} unsigned CRC-32 */
export function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
// Bit 11: names are UTF-8. Set unconditionally so a non-ASCII name is never
// read back in the reader's legacy code page.
const FLAGS = 0x0800;
const MAX_ENTRIES = 0xFFFF;
const MAX_BYTES = 0xFFFFFFFF;

/**
 * Pack entries into a ZIP archive, in the order given.
 *
 * @param {{name: string, data: Uint8Array|string}[]} entries
 * @returns {Uint8Array}
 */
export function zipStore(entries) {
  // Classic ZIP stores counts in 16 bits and sizes and offsets in 32. Past
  // either limit the fields wrap silently and the archive is corrupt; ZIP64
  // would lift them, but no diagram comes near, so refuse plainly instead.
  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(`zipStore: ${entries.length} entries is more than the ${MAX_ENTRIES} a ZIP without ZIP64 can hold`);
  }
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    if (offset + 30 + name.length + data.length > MAX_BYTES) {
      throw new RangeError(`zipStore: the archive would pass 4 GiB at ${entry.name}; a ZIP without ZIP64 cannot hold it`);
    }
    const crc = crc32(data);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, FLAGS, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, FLAGS, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    // extra, comment, disk start, internal and external attributes: all zero.
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  if (offset + centralSize + 22 > MAX_BYTES) {
    throw new RangeError('zipStore: the archive would pass 4 GiB; a ZIP without ZIP64 cannot hold it');
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + end.length);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
