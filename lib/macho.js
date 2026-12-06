// قراءة الملف التنفيذي للتطبيق (Mach-O): المعماريات، التشفير، المكتبات المربوطة
'use strict';

const CPU = {
  7: 'x86', 0x01000007: 'x86_64', 12: 'arm', 0x0100000c: 'arm64', 0x0200000c: 'arm64_32'
};
const ARM_SUB = { 6: 'armv6', 9: 'armv7', 11: 'armv7s', 12: 'armv7k' };

const LC_ENCRYPTION_INFO = 0x21;
const LC_ENCRYPTION_INFO_64 = 0x2c;
const LC_LOAD_DYLIB = 0xc;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_VERSION_MIN_IPHONEOS = 0x25;
const LC_BUILD_VERSION = 0x32;

function ver(v) {
  return `${v >>> 16}.${(v >> 8) & 0xff}${(v & 0xff) ? '.' + (v & 0xff) : ''}`;
}

function archName(cputype, subtype) {
  if (cputype === 12) return ARM_SUB[subtype & 0xffffff] || 'arm';
  if (cputype === 0x0100000c && (subtype & 0xffffff) === 2) return 'arm64e';
  return CPU[cputype] || `cpu_${cputype}`;
}

function parseThin(buf, off) {
  const magic = buf.readUInt32LE(off);
  let is64;
  if (magic === 0xfeedface) is64 = false;
  else if (magic === 0xfeedfacf) is64 = true;
  else return null;
  const cputype = buf.readInt32LE(off + 4) >>> 0;
  const subtype = buf.readInt32LE(off + 8) >>> 0;
  const ncmds = buf.readUInt32LE(off + 16);
  let p = off + (is64 ? 32 : 28);
  const res = { arch: archName(cputype, subtype), is64, encrypted: false, cryptid: null, dylibs: [], minOS: null };
  for (let i = 0; i < ncmds && p + 8 <= buf.length; i++) {
    const cmd = buf.readUInt32LE(p);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8) break;
    if (cmd === LC_ENCRYPTION_INFO || cmd === LC_ENCRYPTION_INFO_64) {
      res.cryptid = buf.readUInt32LE(p + 16);
      res.encrypted = res.cryptid !== 0;
    } else if (cmd === LC_LOAD_DYLIB || cmd === LC_LOAD_WEAK_DYLIB) {
      const nameOff = buf.readUInt32LE(p + 8);
      const end = buf.indexOf(0, p + nameOff);
      res.dylibs.push(buf.toString('utf8', p + nameOff, end > 0 && end < p + size ? end : p + size));
    } else if (cmd === LC_VERSION_MIN_IPHONEOS) {
      res.minOS = ver(buf.readUInt32LE(p + 8));
    } else if (cmd === LC_BUILD_VERSION) {
      res.minOS = ver(buf.readUInt32LE(p + 12));
    }
    p += size;
  }
  return res;
}

function parseMachO(buf) {
  if (!buf || buf.length < 32) return null;
  const be = buf.readUInt32BE(0);
  const slices = [];
  if (be === 0xcafebabe || be === 0xcafebabf) {
    const n = buf.readUInt32BE(4);
    const is64fat = be === 0xcafebabf;
    for (let i = 0; i < n && i < 16; i++) {
      const e = 8 + i * (is64fat ? 32 : 20);
      const off = is64fat ? Number(buf.readBigUInt64BE(e + 8)) : buf.readUInt32BE(e + 8);
      try {
        const s = parseThin(buf, off);
        if (s) slices.push(s);
      } catch (_) { /* شريحة تالفة */ }
    }
  } else {
    const s = parseThin(buf, 0);
    if (s) slices.push(s);
  }
  if (!slices.length) return null;
  const dylibs = [...new Set(slices.flatMap(s => s.dylibs))];
  const frameworks = dylibs
    .map(d => (d.match(/\/([^/]+)\.framework\//) || [])[1])
    .filter(Boolean);
  return {
    archs: slices.map(s => s.arch),
    has64: slices.some(s => s.is64),
    only32: slices.every(s => !s.is64),
    encrypted: slices.some(s => s.encrypted),
    hasEncryptionInfo: slices.some(s => s.cryptid !== null),
    minOS: slices.map(s => s.minOS).filter(Boolean)[0] || null,
    frameworks: [...new Set(frameworks)].sort(),
    dylibCount: dylibs.length
  };
}

module.exports = { parseMachO };
