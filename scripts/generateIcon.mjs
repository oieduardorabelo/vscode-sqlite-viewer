import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 256;

// Simple pure-Node PNG writer (RGBA, 8-bit)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function writePng(filePath, width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter: None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, png);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function ellipseSdf(px, py, cx, cy, rx, ry) {
  const x = px - cx;
  const y = py - cy;
  const k0 = Math.hypot(x / rx, y / ry);
  const k1 = Math.hypot(x / (rx * rx), y / (ry * ry));
  return k1 === 0 ? -Math.min(rx, ry) : (k0 * (k0 - 1)) / k1;
}

function blendPixel(buf, idx, r, g, b, a) {
  const sa = clamp(a, 0, 1);
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * sa + buf[idx] * da * (1 - sa)) / outA);
  buf[idx + 1] = Math.round((g * sa + buf[idx + 1] * da * (1 - sa)) / outA);
  buf[idx + 2] = Math.round((b * sa + buf[idx + 2] * da * (1 - sa)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

const buf = Buffer.alloc(SIZE * SIZE * 4);
const cx = SIZE / 2;
const cy = SIZE / 2;

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const idx = (y * SIZE + x) * 4;
    const px = x + 0.5;
    const py = y + 0.5;

    // Outer rounded square badge (subtle deep navy-indigo gradient)
    const cardDist = roundedRectSdf(px, py, cx, cy, 114, 114, 46);
    if (cardDist > 1.5) continue;

    const cardAlpha = 1 - smoothstep(-0.8, 1.2, cardDist);
    const tGrad = clamp((px * 0.35 + py * 0.85) / (SIZE * 1.1), 0, 1);
    const bgR = Math.round(18 + tGrad * 14);
    const bgG = Math.round(28 + tGrad * 24);
    const bgB = Math.round(52 + tGrad * 44);
    blendPixel(buf, idx, bgR, bgG, bgB, cardAlpha);

    // Subtle radial glow behind cylinder
    const glow = Math.exp(-((px - cx) ** 2 + (py - (cy - 10)) ** 2) / (2 * 72 * 72));
    blendPixel(buf, idx, 56, 189, 248, glow * 0.22 * cardAlpha);

    // Inner crisp border
    const borderRing = 1 - smoothstep(0.5, 2.2, Math.abs(cardDist + 2.5));
    blendPixel(buf, idx, 96, 165, 250, borderRing * 0.32 * cardAlpha);

    // Database cylinder geometry
    const dbRx = 62;
    const dbRy = 20;
    const topY = 78;
    const botY = 178;
    const mid1Y = 112;
    const mid2Y = 146;

    // Soft cylinder body shadow
    const shDist = ellipseSdf(px, py, cx, botY + 14, dbRx * 0.96, dbRy * 0.72);
    if (shDist < 12) {
      blendPixel(buf, idx, 4, 8, 18, (1 - smoothstep(-4, 12, shDist)) * 0.45);
    }

    // Cylinder sides (fill)
    const inBodyX = Math.abs(px - cx) <= dbRx;
    const inBodyY = py >= topY && py <= botY;
    const botCap = ellipseSdf(px, py, cx, botY, dbRx, dbRy);

    if ((inBodyX && inBodyY) || botCap < 1) {
      const horiz = clamp((px - (cx - dbRx)) / (dbRx * 2), 0, 1);
      // Cylindrical lighting shading
      const shade = 0.62 + 0.38 * Math.sin(horiz * Math.PI);
      const sideR = Math.round(32 * shade + 12);
      const sideG = Math.round(138 * shade + 24);
      const sideB = Math.round(230 * shade + 20);
      const bodyMask =
        inBodyX && inBodyY
          ? 1 - smoothstep(dbRx - 1.2, dbRx + 0.6, Math.abs(px - cx))
          : 1 - smoothstep(-0.8, 1.0, botCap);
      blendPixel(buf, idx, sideR, sideG, sideB, bodyMask * 0.96);

      // Subtle dark band dividers for 3 stacked tiers
      for (const bandY of [mid1Y, mid2Y]) {
        const arcY = bandY + Math.sqrt(Math.max(0, 1 - ((px - cx) / dbRx) ** 2)) * dbRy;
        const dLine = Math.abs(py - arcY);
        const lineA = 1 - smoothstep(1.2, 3.6, dLine);
        blendPixel(buf, idx, 14, 34, 68, lineA * 0.85);
        // Specular lip right beneath divider
        const lipA = 1 - smoothstep(0.6, 2.2, Math.abs(py - (arcY + 3.4)));
        blendPixel(buf, idx, 186, 230, 253, lipA * 0.52);
      }

      // Vertical left/right edge crisp highlights
      const edgeA = 1 - smoothstep(0.4, 2.4, Math.abs(Math.abs(px - cx) - (dbRx - 1)));
      if (inBodyY) {
        blendPixel(buf, idx, 186, 230, 253, edgeA * 0.35);
      }
    }

    // Bottom cap outline arc
    if (py >= botY) {
      const botArc = 1 - smoothstep(0.8, 2.6, Math.abs(botCap));
      blendPixel(buf, idx, 147, 197, 253, botArc * 0.48);
    }

    // Top bright cap ellipse
    const topCap = ellipseSdf(px, py, cx, topY, dbRx, dbRy);
    if (topCap < 1.5) {
      const topA = 1 - smoothstep(-0.8, 1.0, topCap);
      const tTop = clamp((px - (cx - dbRx)) / (dbRx * 2), 0, 1);
      blendPixel(buf, idx, 96 + tTop * 46, 196 + tTop * 28, 252, topA);
      // Inner subtle ring
      const ringA = 1 - smoothstep(0.5, 2.0, Math.abs(topCap + 2));
      blendPixel(buf, idx, 224, 242, 254, ringA * 0.65);
    }

    // Small glowing accent dot badge (bottom-right "SQLite lightning/data" touch)
    const dotCx = 186;
    const dotCy = 184;
    const dotDist = Math.hypot(px - dotCx, py - dotCy) - 24;
    if (dotDist < 1.5) {
      const dotA = 1 - smoothstep(-0.8, 1.2, dotDist);
      blendPixel(buf, idx, 16, 185, 129, dotA);
      const dotBorder = 1 - smoothstep(0.8, 2.4, Math.abs(dotDist));
      blendPixel(buf, idx, 18, 28, 52, dotBorder * 0.9);
      // Mini bar-chart glyph inside green badge
      const bars = [
        [dotCx - 9, dotCy + 8, 4, 8],
        [dotCx - 2, dotCy + 8, 4, 14],
        [dotCx + 5, dotCy + 8, 4, 10]
      ];
      for (const [bx, byBottom, bw, bh] of bars) {
        if (px >= bx && px <= bx + bw && py >= byBottom - bh && py <= byBottom) {
          blendPixel(buf, idx, 255, 255, 255, 0.96);
        }
      }
    }
  }
}

const outPath = path.resolve('media/icon.png');
writePng(outPath, SIZE, SIZE, buf);
console.log(`Generated ${path.relative(process.cwd(), outPath)} (${fs.statSync(outPath).size} bytes)`);
