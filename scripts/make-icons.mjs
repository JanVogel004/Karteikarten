import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, '..', 'app', 'icons');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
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

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, rx, ry, rw, rh, radius) {
  if (x < rx || x >= rx + rw || y < ry || y >= ry + rh) return false;
  const cx = x < rx + radius ? rx + radius : x >= rx + rw - radius ? rx + rw - radius - 1 : x;
  const cy = y < ry + radius ? ry + radius : y >= ry + rh - radius ? ry + rh - radius - 1 : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);

  // Hintergrund Indigo #6366f1
  const bg = [99, 102, 241];
  // Hintere Karte: Weiß mit 60% Deckkraft über Indigo gemischt
  const backCard = [
    Math.round(bg[0] * 0.4 + 255 * 0.6),
    Math.round(bg[1] * 0.4 + 255 * 0.6),
    Math.round(bg[2] * 0.4 + 255 * 0.6),
  ];
  // Vordere Karte: reines Weiß
  const frontCard = [255, 255, 255];

  const r = Math.max(4, Math.round(size * 0.08));
  const cw = Math.round(size * 0.56);
  const ch = Math.round(size * 0.42);

  const bx = Math.round(size * 0.16);
  const by = Math.round(size * 0.21);

  const fx = Math.round(size * 0.28);
  const fy = Math.round(size * 0.37);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let color = bg;
      if (insideRoundedRect(x, y, bx, by, cw, ch, r)) {
        color = backCard;
      }
      if (insideRoundedRect(x, y, fx, fy, cw, ch, r)) {
        color = frontCard;
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = 255;
    }
  }

  return encodePng(size, size, rgba);
}

await fs.mkdir(ICONS_DIR, { recursive: true });
await fs.writeFile(path.join(ICONS_DIR, 'icon-192.png'), drawIcon(192));
await fs.writeFile(path.join(ICONS_DIR, 'icon-512.png'), drawIcon(512));
await fs.writeFile(path.join(ICONS_DIR, 'apple-touch-icon.png'), drawIcon(180));
console.log('Icons generiert: icon-192.png, icon-512.png, apple-touch-icon.png');
