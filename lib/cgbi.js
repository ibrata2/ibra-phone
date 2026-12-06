// تحويل صور Apple المضغوطة (CgBI) داخل ملفات IPA إلى PNG عادي يقدر الويندوز يعرضه
'use strict';
const zlib = require('zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function readChunks(buf) {
  const chunks = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    chunks.push({ type, data });
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

function isPng(buf) {
  return buf && buf.length > 8 && buf.subarray(0, 8).equals(SIG);
}

function isCgBI(buf) {
  return isPng(buf) && buf.toString('ascii', 12, 16) === 'CgBI';
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// يرجع PNG عادي. إذا الصورة أصلاً عادية يرجعها مثل ما هي.
function normalizePng(buf) {
  if (!isCgBI(buf)) return buf;
  const chunks = readChunks(buf);
  const ihdr = chunks.find(c => c.type === 'IHDR');
  if (!ihdr) return buf;
  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];
  // صور CgBI بالعادة 8-bit RGBA بدون interlace
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) return buf;

  const idat = Buffer.concat(chunks.filter(c => c.type === 'IDAT').map(c => c.data));
  let raw;
  try { raw = zlib.inflateRawSync(idat); } catch (e) { return buf; }

  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      switch (ft) {
        case 1: v += a; break;
        case 2: v += b; break;
        case 3: v += (a + b) >> 1; break;
        case 4: v += paeth(a, b, c); break;
      }
      cur[x] = v & 0xff;
    }
    prev = cur;
  }

  // BGRA مع ألفا مضروبة → RGBA عادي
  const filtered = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    filtered[y * (stride + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const i = y * stride + x * 4;
      const o = y * (stride + 1) + 1 + x * 4;
      const B = out[i], G = out[i + 1], R = out[i + 2], A = out[i + 3];
      if (A > 0 && A < 255) {
        filtered[o] = Math.min(255, Math.round((R * 255) / A));
        filtered[o + 1] = Math.min(255, Math.round((G * 255) / A));
        filtered[o + 2] = Math.min(255, Math.round((B * 255) / A));
      } else {
        filtered[o] = R; filtered[o + 1] = G; filtered[o + 2] = B;
      }
      filtered[o + 3] = A;
    }
  }

  const parts = [SIG, chunk('IHDR', ihdr.data), chunk('IDAT', zlib.deflateSync(filtered)), chunk('IEND', Buffer.alloc(0))];
  return Buffer.concat(parts);
}

function pngSize(buf) {
  if (!isPng(buf)) return null;
  const off = isCgBI(buf) ? 8 + 16 : 8;
  try {
    return { w: buf.readUInt32BE(off + 8), h: buf.readUInt32BE(off + 12) };
  } catch (e) { return null; }
}

module.exports = { normalizePng, isCgBI, isPng, pngSize };
