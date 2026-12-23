// Generates the ClaimCove toolbar icons (gradient glass tile + white check).
// No dependencies: writes RGBA PNGs with zlib.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/icon');
mkdirSync(outDir, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}
/** Distance from point p to segment ab. */
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const radius = size * 0.24;
  // Check mark in a 0..1 box, padded inside the tile.
  const p1 = [0.28, 0.52];
  const p2 = [0.44, 0.68];
  const p3 = [0.73, 0.34];
  const stroke = 0.085;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      // Rounded square mask (supersampled by 2x2).
      let cover = 0;
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const sx = Math.abs(u - 0.5 + (ox - 0.5) / size) * 2;
        const sy = Math.abs(v - 0.5 + (oy - 0.5) / size) * 2;
        const qx = Math.max(sx - (1 - radius * 2 / size), 0);
        const qy = Math.max(sy - (1 - radius * 2 / size), 0);
        const d = Math.hypot(qx, qy) * (size / 2);
        if (d <= radius) cover += 0.25;
      }
      if (cover === 0) continue;
      // Diagonal gradient #7C5CFF -> #4CC9F0
      const t = Math.max(0, Math.min(1, (u + v) / 2));
      let r = lerp(0x7c, 0x4c, t);
      let g = lerp(0x5c, 0xc9, t);
      let b = lerp(0xff, 0xf0, t);
      // Top glass highlight.
      const hl = Math.max(0, 1 - v * 3) * 0.22;
      r = lerp(r, 255, hl);
      g = lerp(g, 255, hl);
      b = lerp(b, 255, hl);
      // White check mark with soft edge.
      const d = Math.min(
        segDist(u, v, p1[0], p1[1], p2[0], p2[1]),
        segDist(u, v, p2[0], p2[1], p3[0], p3[1]),
      );
      const m = Math.max(0, Math.min(1, (stroke - d) / (1.4 / size)));
      r = lerp(r, 255, m);
      g = lerp(g, 255, m);
      b = lerp(b, 255, m);
      const i = (y * size + x) * 4;
      px[i] = Math.round(r);
      px[i + 1] = Math.round(g);
      px[i + 2] = Math.round(b);
      px[i + 3] = Math.round(cover * 255);
    }
  }
  // Raw scanlines (filter byte 0).
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 96, 128]) {
  const file = path.join(outDir, `${size}.png`);
  writeFileSync(file, render(size));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
