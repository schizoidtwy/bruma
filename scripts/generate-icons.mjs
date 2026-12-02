#!/usr/bin/env node
/**
 * Generates crisp anti-aliased RGBA PNG icons (180, 192, 512 px) from scratch using
 * Node.js built-in zlib (zero external dependencies) matching public/icons/icon.svg.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const outDir = path.resolve(process.cwd(), "public/icons");
fs.mkdirSync(outDir, { recursive: true });

// Precompute CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function blendOver(dst, idx, r, g, b, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  const inv = 1 - a;
  dst[idx] = clampByte(r * a + dst[idx] * inv);
  dst[idx + 1] = clampByte(g * a + dst[idx + 1] * inv);
  dst[idx + 2] = clampByte(b * a + dst[idx + 2] * inv);
  dst[idx + 3] = 255;
}

function renderBrumaIcon(size, maskable = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const gcy = size * 0.45;
  const gradRadius = size * 0.55;
  const scale = maskable ? 0.78 : 1.0;

  const rings = [
    { r: (142 / 512) * size * scale, w: (10 / 512) * size * scale, col: [157, 180, 208], a: 0.24 },
    { r: (98 / 512) * size * scale, w: (10 / 512) * size * scale, col: [199, 214, 234], a: 0.48 },
    { r: (54 / 512) * size * scale, w: (12 / 512) * size * scale, col: [238, 244, 252], a: 0.9 },
  ];
  const dotR = (15 / 512) * size * scale;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const gdx = x + 0.5 - cx;
      const gdy = y + 0.5 - gcy;
      const gd = Math.min(1, Math.hypot(gdx, gdy) / gradRadius);
      // Radial background gradient (#2a3548 -> #0b0e13)
      rgba[idx] = clampByte(42 * (1 - gd) + 11 * gd);
      rgba[idx + 1] = clampByte(53 * (1 - gd) + 14 * gd);
      rgba[idx + 2] = clampByte(72 * (1 - gd) + 19 * gd);
      rgba[idx + 3] = 255;

      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      for (const ring of rings) {
        const distToStroke = Math.abs(d - ring.r) - ring.w * 0.5;
        if (distToStroke < 1.0) {
          const cov = Math.max(0, Math.min(1, 0.5 - distToStroke));
          blendOver(rgba, idx, ring.col[0], ring.col[1], ring.col[2], cov * ring.a);
        }
      }

      const distDot = d - dotR;
      if (distDot < 1.0) {
        const cov = Math.max(0, Math.min(1, 0.5 - distDot));
        blendOver(rgba, idx, 238, 244, 252, cov);
      }
    }
  }

  return encodePng(size, size, rgba);
}

const specs = [
  { name: "apple-touch-icon-180.png", size: 180, maskable: false },
  { name: "icon-192.png", size: 192, maskable: false },
  { name: "icon-512.png", size: 512, maskable: false },
  { name: "icon-maskable-512.png", size: 512, maskable: true },
];

for (const s of specs) {
  const png = renderBrumaIcon(s.size, s.maskable);
  const target = path.join(outDir, s.name);
  fs.writeFileSync(target, png);
  console.log(`Generated ${s.name} (${(png.length / 1024).toFixed(2)} KB)`);
}
