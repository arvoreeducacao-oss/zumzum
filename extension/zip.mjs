import { deflateRawSync } from "node:zlib";

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

export function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const UTF8_NAMES = 0x0800;

function header(signature, size, fill) {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32LE(signature, 0);
  fill(bytes);
  return bytes;
}

export function zipFiles(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data);
    const deflated = deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const method = stored ? 0 : 8;
    const crc = crc32(data);
    const local = header(0x04034b50, 30, (bytes) => {
      bytes.writeUInt16LE(20, 4);
      bytes.writeUInt16LE(UTF8_NAMES, 6);
      bytes.writeUInt16LE(method, 8);
      bytes.writeUInt16LE(DOS_TIME, 10);
      bytes.writeUInt16LE(DOS_DATE, 12);
      bytes.writeUInt32LE(crc, 14);
      bytes.writeUInt32LE(body.length, 18);
      bytes.writeUInt32LE(data.length, 22);
      bytes.writeUInt16LE(name.length, 26);
      bytes.writeUInt16LE(0, 28);
    });
    parts.push(local, name, body);
    central.push(
      header(0x02014b50, 46, (bytes) => {
        bytes.writeUInt16LE(20, 4);
        bytes.writeUInt16LE(20, 6);
        bytes.writeUInt16LE(UTF8_NAMES, 8);
        bytes.writeUInt16LE(method, 10);
        bytes.writeUInt16LE(DOS_TIME, 12);
        bytes.writeUInt16LE(DOS_DATE, 14);
        bytes.writeUInt32LE(crc, 16);
        bytes.writeUInt32LE(body.length, 20);
        bytes.writeUInt32LE(data.length, 24);
        bytes.writeUInt16LE(name.length, 28);
        bytes.writeUInt16LE(0, 30);
        bytes.writeUInt16LE(0, 32);
        bytes.writeUInt16LE(0, 34);
        bytes.writeUInt16LE(0, 36);
        bytes.writeUInt32LE(0, 38);
        bytes.writeUInt32LE(offset, 42);
      }),
      name,
    );
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = header(0x06054b50, 22, (bytes) => {
    bytes.writeUInt16LE(0, 4);
    bytes.writeUInt16LE(0, 6);
    bytes.writeUInt16LE(entries.length, 8);
    bytes.writeUInt16LE(entries.length, 10);
    bytes.writeUInt32LE(directory.length, 12);
    bytes.writeUInt32LE(offset, 16);
    bytes.writeUInt16LE(0, 20);
  });
  return Buffer.concat([...parts, directory, end]);
}
