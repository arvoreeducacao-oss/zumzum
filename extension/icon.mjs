import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BOX = 100;
const CORNER = 30;
const PLATE = [0x1f, 0x1d, 0x18];
const LINE = [0xfe, 0xfe, 0xfc];
const DOT = [0xff, 0xc2, 0x1a];
const BLACK = [0, 0, 0];
const FIT = 0.733;
const SUB = 8;
const SMALL_SIDE = 32;
const REGULAR = { bars: [[11, 43, 57], [28.5, 28, 72], [46, 13, 87], [63.5, 32, 68]], width: 9, dot: [83, 50, 10] };
const SMALL = { bars: [[9, 40, 60], [32, 14, 86], [55, 32, 68]], width: 13, dot: [84, 50, 14] };

const onBar = ({ bars, width }, x, y) => bars.some(([at, top, bottom]) => Math.hypot(x - at, y - Math.min(Math.max(y, top), bottom)) <= width / 2);
const onDot = ({ dot: [cx, cy, r] }, x, y) => Math.hypot(x - cx, y - cy) <= r;

function inPlate(x, y, corner) {
  const dx = Math.max(corner - x, x - (BOX - corner), 0);
  const dy = Math.max(corner - y, y - (BOX - corner), 0);
  return x >= 0 && x <= BOX && y >= 0 && y <= BOX && dx * dx + dy * dy <= corner * corner;
}

const tile = ({ corner = CORNER, scale = 1, mark = REGULAR } = {}) => (x, y) => {
  if (!inPlate(x, y, corner)) return null;
  const at = [50 + (x - 50) / (FIT * scale), 50 + (y - 50) / (FIT * scale)];
  if (onDot(mark, ...at)) return DOT;
  return onBar(mark, ...at) ? LINE : PLATE;
};

const MAC_MARGIN = 100 / 1024;
const MAC_CORNER = 22.5;

const macTile = (side) => {
  const margin = (Math.round(side * MAC_MARGIN) * BOX) / side;
  const fit = (BOX - margin * 2) / BOX;
  const plate = tile({ corner: MAC_CORNER, mark: markFor(side) });
  return (x, y) => plate((x - margin) / fit, (y - margin) / fit);
};

const template = (margin) => {
  const fit = (BOX - margin * 2) / BOX;
  return (x, y) => {
    const at = [50 + (x - 50) / fit, 50 + (y - 50) / fit];
    return onBar(REGULAR, ...at) || onDot(REGULAR, ...at) ? BLACK : null;
  };
};

const hex = (color) => `#${color.map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

function svg({ bars, width, dot: [cx, cy, r] }) {
  const path = bars.map(([at, top, bottom]) => `M${at} ${top}V${bottom}`).join("");
  const inset = (BOX * (1 - FIT)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 100 100"><rect width="100" height="100" rx="${CORNER}" fill="${hex(PLATE)}"/><g transform="translate(${inset.toFixed(2)} ${inset.toFixed(2)}) scale(${FIT})"><path d="${path}" fill="none" stroke="${hex(LINE)}" stroke-width="${width}" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${hex(DOT)}"/></g></svg>\n`;
}

function tabSvg({ bars, width, dot: [cx, cy, r] }) {
  const path = bars.map(([at, top, bottom]) => `M${at} ${top}V${bottom}`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 100 100"><style>path{stroke:${hex(PLATE)}}@media (prefers-color-scheme:dark){path{stroke:${hex(LINE)}}}</style><path d="${path}" fill="none" stroke-width="${width}" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${hex(DOT)}"/></svg>\n`;
}

const SOLID_SIDE = 128;

function draw(side, colorAt) {
  const pixels = Buffer.alloc(side * side * 4);
  const at = (x, y) => colorAt((x * BOX) / side, (y * BOX) / side);
  const corners = (y) => Array.from({ length: side + 1 }, (_, x) => at(x, y));
  let above = corners(0);
  for (let py = 0; py < side; py++) {
    const below = corners(py + 1);
    for (let px = 0; px < side; px++) {
      const same = side >= SOLID_SIDE && above[px] === above[px + 1] && above[px] === below[px] && above[px] === below[px + 1];
      const steps = same ? 1 : SUB;
      const sum = [0, 0, 0];
      let hits = 0;
      for (let sy = 0; sy < steps; sy++) for (let sx = 0; sx < steps; sx++) {
        const color = at(px + (sx + 0.5) / steps, py + (sy + 0.5) / steps);
        if (!color) continue;
        hits += 1;
        for (let channel = 0; channel < 3; channel++) sum[channel] += color[channel];
      }
      const start = (py * side + px) * 4;
      for (let channel = 0; channel < 3; channel++) pixels[start + channel] = hits ? Math.round(sum[channel] / hits) : 0;
      pixels[start + 3] = Math.round((hits * 255) / (steps * steps));
    }
    above = below;
  }
  return pixels;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes) => { let c = 0xffffffff; for (const byte of bytes) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

function png(side, pixels, { opaque = false } = {}) {
  const channels = opaque ? 3 : 4;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(side * (side * channels + 1));
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) for (let channel = 0; channel < channels; channel++) {
    rows[row * (side * channels + 1) + 1 + col * channels + channel] = pixels[(row * side + col) * 4 + channel];
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const markFor = (side) => (side <= SMALL_SIDE ? SMALL : REGULAR);
const art = (side, colorAt = tile({ mark: markFor(side) }), options) => png(side, draw(side, colorAt), options);

function ico(sides) {
  const images = sides.map((side) => art(side));
  const head = Buffer.alloc(6 + 16 * sides.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sides.length, 4);
  let offset = head.length;
  sides.forEach((side, at) => {
    const entry = 6 + 16 * at;
    head[entry] = side >= 256 ? 0 : side;
    head[entry + 1] = side >= 256 ? 0 : side;
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(images[at].length, entry + 8);
    head.writeUInt32LE(offset, entry + 12);
    offset += images[at].length;
  });
  return Buffer.concat([head, ...images]);
}

function icns(entries) {
  const blocks = entries.map(([type, side]) => {
    const image = art(side, macTile(side));
    const head = Buffer.alloc(8);
    head.write(type, 0, "ascii");
    head.writeUInt32BE(image.length + 8, 4);
    return Buffer.concat([head, image]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(8 + blocks.reduce((total, block) => total + block.length, 0), 4);
  return Buffer.concat([head, ...blocks]);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function save(path, bytes) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
}

for (const side of [16, 32, 48, 128]) save(`extension/src/icons/icon-${side}.png`, art(side));
save("public/pwa/icon-192.png", art(192));
save("public/pwa/icon-512.png", art(512));
save("public/pwa/maskable-512.png", art(512, tile({ corner: 0, scale: 0.8 })));
save("src/app/apple-icon.png", art(180, tile({ corner: 0 }), { opaque: true }));
save("desktop/app/packaging/icons/32x32.png", art(32));
save("desktop/app/packaging/icons/64x64.png", art(64));
save("desktop/app/packaging/icons/128x128.png", art(128));
save("desktop/app/packaging/icons/128x128@2x.png", art(256));
save("desktop/app/packaging/icons/icon.png", art(512));
save("desktop/app/packaging/icons/icon.ico", ico([16, 24, 32, 48, 64, 256]));
save("desktop/app/packaging/icons/icon.icns", icns([["ic11", 32], ["ic12", 64], ["ic07", 128], ["ic08", 256], ["ic13", 256], ["ic09", 512], ["ic14", 512], ["ic10", 1024]]));
save("desktop/app/assets/tray-template.png", art(36, template(1)));
save("desktop/app/assets/logo.png", art(96));
save("desktop/app/assets/logo-small.png", art(64));
save("public/logo.svg", svg(REGULAR));
save("extension/src/icons/icon.svg", svg(REGULAR));
save("src/app/icon.svg", tabSvg(SMALL));
