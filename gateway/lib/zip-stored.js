// Stored (method 0) zip with a fixed timestamp, so the same files always hash the same.
// Names are UTF-8 (general-purpose bit 11). Rejects traversal and absolute names at build time.
// The DOS date 0 is 1980-00-00, which readers reject. 2026-11-04 00:00:00 is a real day and does not move.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

/** Fixed DOS timestamp: 2026-11-04 00:00:00. */
export const ZIP_DATE = [2026, 11, 4, 0, 0, 0];
const ZIP_TIME = 0;
const ZIP_DAY = ((2026 - 1980) << 9) | (11 << 5) | 4;

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/** @param {{ name: string, data: Uint8Array | string }[]} files */
export function zipStored(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    if (typeof file.name !== "string" || file.name === "" || file.name.includes("..") || file.name.startsWith("/") || file.name.includes("\\")) {
      throw new Error("zip name");
    }
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const crc = crc32(data);
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(ZIP_TIME), u16(ZIP_DAY),
      u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0),
      name, data,
    ]);
    const central = Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(ZIP_TIME), u16(ZIP_DAY),
      u32(crc), u32(data.length), u32(data.length),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset),
      name,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(cd.length), u32(offset), u16(0),
  ]);
  return Buffer.concat([...locals, cd, eocd]);
}
