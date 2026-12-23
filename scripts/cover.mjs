// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a sailing boat at dusk, the
// rings of what its instruments send. Plain Node (zlib), no dependency. The
// official logo (assets/logo.png) is added on top, unmodified.
// Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));
const smooth = (edge, distance) => Math.min(1, Math.max(0, edge - distance + 0.5));

const NIGHT = [12, 28, 58];
const DUSK = [236, 140, 92];
const SEA = [16, 66, 104];
const DEEP = [8, 30, 56];
const WHITE = [244, 247, 250];
const SAIL = [214, 226, 238];
const HULL = [150, 44, 48];
const MAST = [70, 60, 60];
const SIGNAL = [120, 220, 235];

const HORIZON = 372;
const MAST_X = 500;
const TOP = 110;

/** Coverage of a triangle (0 or 1, softened on its edges). */
function triangle(x, y, a, b, c) {
  const edge = ([x0, y0], [x1, y1]) =>
    ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / Math.hypot(x1 - x0, y1 - y0);
  const sides = [edge(a, b), edge(b, c), edge(c, a)];
  const inside = Math.max(Math.min(...sides), Math.min(...sides.map((v) => -v)));
  return Math.min(1, Math.max(0, inside + 0.5));
}

function pixel(x, y) {
  let color = mix(NIGHT, DUSK, (y / HORIZON) ** 2.4);
  // What the masthead sends.
  const ring = Math.hypot(x - MAST_X, y - TOP);
  for (const radius of [40, 72, 104, 136]) {
    color = mix(color, SIGNAL, smooth(1.8, Math.abs(ring - radius)) * (0.8 - radius / 220));
  }
  if (y > HORIZON) color = mix(SEA, DEEP, (y - HORIZON) / (HEIGHT - HORIZON));
  // The sails, the mast, its light.
  const main = triangle(x, y, [MAST_X + 6, 130], [MAST_X + 6, 356], [MAST_X + 128, 356]);
  const jib = triangle(x, y, [MAST_X - 6, 146], [MAST_X - 6, 356], [MAST_X - 112, 356]);
  color = mix(color, WHITE, main);
  color = mix(color, SAIL, jib);
  if (y > TOP && y < 372) color = mix(color, MAST, smooth(3, Math.abs(x - MAST_X)));
  color = mix(color, SIGNAL, smooth(7, ring));
  // The hull, then the waves over it.
  const depth = (y - 368) / 46;
  if (depth > 0 && depth < 1) {
    const left = MAST_X - 142 + 50 * depth ** 1.5;
    const right = MAST_X + 150 - 34 * depth;
    color = mix(color, HULL, Math.min(smooth(right, x), smooth(-left, -x)));
    if (depth < 0.16) color = mix(color, WHITE, Math.min(smooth(right, x), smooth(-left, -x)));
  }
  for (const [level, height, length, light] of [
    [404, 5, 90, 0.25],
    [440, 6, 130, 0.18],
    [482, 7, 170, 0.12],
  ]) {
    const wave = level + height * Math.sin((x / length) * 2 * Math.PI + level);
    if (y > wave) color = mix(color, level === 404 ? SEA : DEEP, level === 404 ? 0.85 : 0.25);
    color = mix(color, WHITE, smooth(1.4, Math.abs(y - wave)) * light);
  }
  return color;
}

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
