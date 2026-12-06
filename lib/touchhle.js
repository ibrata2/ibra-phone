// تشغيل ألعاب الآيفون القديمة (iPhone OS 2 إلى iOS 4، تطبيقات 32-bit) عبر المحاكي المفتوح المصدر touchHLE
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFile } = require('child_process');
const AdmZip = require('adm-zip');
const { download, fetchJson } = require('./net');

const API = 'https://api.github.com/repos/touchHLE/touchHLE/releases/latest';
const PAGE = 'https://github.com/touchHLE/touchHLE/releases';

class TouchHLE {
  constructor(baseDir) {
    this.dir = path.join(baseDir, 'touchhle');
    this.verFile = path.join(this.dir, 'version.txt');
  }

  async findExe(dir = this.dir) {
    if (!fs.existsSync(dir)) return null;
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isFile() && /^touchHLE(\.exe)?$/i.test(e.name)) return p;
      if (e.isDirectory()) { const r = await this.findExe(p); if (r) return r; }
    }
    return null;
  }

  async status() {
    const exe = await this.findExe();
    let version = null;
    try { version = (await fsp.readFile(this.verFile, 'utf8')).trim(); } catch (_) { }
    return { installed: !!exe, exe, version, appsDir: exe ? path.join(path.dirname(exe), 'touchHLE_apps') : null, page: PAGE };
  }

  async install(progress = () => {}) {
    progress({ text: 'جاي أدور على آخر إصدار من touchHLE…' });
    const rel = await fetchJson(API);
    const assets = rel.assets || [];
    const a = assets.find(x => /windows/i.test(x.name) && /\.zip$/i.test(x.name))
      || assets.find(x => /win/i.test(x.name) && /\.zip$/i.test(x.name));
    if (!a) throw new Error('ما لكيت نسخة ويندوز بآخر إصدار. افتح صفحة الإصدارات ونزّلها يدوي.');
    await fsp.mkdir(this.dir, { recursive: true });
    const zip = path.join(this.dir, a.name);
    await download(a.browser_download_url, zip, (got, total) => progress({ text: `تنزيل touchHLE ${rel.tag_name}`, pct: total ? (got / total) * 100 : 0 }));
    progress({ text: 'فك الملفات…' });
    const dest = path.join(this.dir, rel.tag_name);
    await fsp.rm(dest, { recursive: true, force: true });
    new AdmZip(zip).extractAllTo(dest, true);
    await fsp.rm(zip, { force: true });
    await fsp.writeFile(this.verFile, rel.tag_name);
    return this.status();
  }

  async run(ipa, { iPad = false, onLine } = {}) {
    const st = await this.status();
    if (!st.installed) throw new Error('touchHLE غير منصّب');
    const args = [ipa];
    if (iPad) args.push('--device-family=ipad');
    const p = spawn(st.exe, args, { cwd: path.dirname(st.exe), windowsHide: false });
    const on = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => onLine && onLine(l));
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('exit', c => onLine && onLine(`__EXIT__${c}`));
    return { pid: p.pid };
  }

  async addToLibrary(ipa) {
    const st = await this.status();
    if (!st.installed) throw new Error('touchHLE غير منصّب');
    await fsp.mkdir(st.appsDir, { recursive: true });
    const dest = path.join(st.appsDir, path.basename(ipa));
    await fsp.copyFile(ipa, dest);
    return dest;
  }

  async openPicker() {
    const st = await this.status();
    if (!st.installed) throw new Error('touchHLE غير منصّب');
    spawn(st.exe, [], { cwd: path.dirname(st.exe), detached: true, stdio: 'ignore' }).unref();
  }
}

module.exports = { TouchHLE };
