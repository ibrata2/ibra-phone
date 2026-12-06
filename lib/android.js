// محرك الأندرويد: تنزيل المحاكي الرسمي من Google بدون Java، إنشاء الجهاز، تنصيب وتشغيل التطبيقات
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const AdmZip = require('adm-zip');
const { download, fetchText } = require('./net');

const REPO = 'https://dl.google.com/android/repository/';
const SYSIMG_REPO = REPO + 'sys-img/google_apis_playstore/';
const API = 34;
const AVD_NAME = 'IBRA_PHONE';
const SYSIMG_PATH = `system-images;android-${API};google_apis_playstore;x86_64`;

const PRESETS = {
  phone: { w: 1080, h: 2400, dpi: 420, label: 'موبايل (1080×2400)' },
  small: { w: 720, h: 1600, dpi: 320, label: 'موبايل خفيف (720×1600)' },
  tablet: { w: 1600, h: 2560, dpi: 320, label: 'تابلت (1600×2560)' },
  landscape: { w: 2400, h: 1080, dpi: 420, label: 'عرضي للألعاب (2400×1080)' }
};

class Android {
  constructor(baseDir, log = () => {}) {
    this.base = baseDir;
    this.sdk = path.join(baseDir, 'sdk');
    this.avdHome = path.join(baseDir, 'avd');
    this.libFile = path.join(baseDir, 'library.json');
    this.log = log;
    this.emuProc = null;
    this.serial = null;
  }

  get exe() {
    const w = process.platform === 'win32';
    return {
      adb: path.join(this.sdk, 'platform-tools', w ? 'adb.exe' : 'adb'),
      emulator: path.join(this.sdk, 'emulator', w ? 'emulator.exe' : 'emulator')
    };
  }

  env() {
    return {
      ...process.env,
      ANDROID_SDK_ROOT: this.sdk,
      ANDROID_HOME: this.sdk,
      ANDROID_AVD_HOME: this.avdHome,
      ANDROID_EMULATOR_HOME: path.join(this.base, 'emu-home')
    };
  }

  run(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { env: this.env(), maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: opts.timeout || 0, encoding: opts.encoding || 'utf8' },
        (err, stdout, stderr) => {
          if (err && !opts.allowFail) return reject(new Error((stderr || stdout || err.message).toString().trim()));
          resolve(opts.encoding === 'buffer' ? stdout : String(stdout || '') + String(stderr || ''));
        });
    });
  }

  adb(args, opts) {
    const a = this.serial && !['devices', 'connect', 'disconnect', 'kill-server', 'start-server'].includes(args[0]) ? ['-s', this.serial, ...args] : args;
    return this.run(this.exe.adb, a, opts);
  }

  // ====== الحالة ======
  async status() {
    const s = {
      platformTools: fs.existsSync(this.exe.adb),
      emulator: fs.existsSync(this.exe.emulator),
      systemImage: fs.existsSync(path.join(this.sysImgDir(), 'system.img')),
      avd: fs.existsSync(path.join(this.avdHome, AVD_NAME + '.ini')),
      running: !!this.emuProc,
      serial: this.serial,
      presets: PRESETS
    };
    s.ready = s.platformTools && s.emulator && s.systemImage;
    try { s.avdConfig = s.avd ? this.readAvdConfig() : null; } catch (_) { s.avdConfig = null; }
    return s;
  }

  sysImgDir() {
    return path.join(this.sdk, 'system-images', `android-${API}`, 'google_apis_playstore', 'x86_64');
  }

  async accelCheck() {
    if (!fs.existsSync(this.exe.emulator)) return { ok: false, text: 'المحاكي غير منصّب بعد' };
    const out = await this.run(this.exe.emulator, ['-accel-check'], { allowFail: true, timeout: 30000 });
    const ok = /is installed and usable|accel:\s*\n?0/i.test(out) || /usable/i.test(out);
    let hint = '';
    if (!ok) {
      hint = 'فعّل "Windows Hypervisor Platform" من: لوحة التحكم ← البرامج ← تشغيل ميزات Windows أو إيقافها، وفعّل Virtualization (VT-x / SVM) من البايوس، وبعدين أعد تشغيل الحاسبة.';
    }
    return { ok, text: out.trim(), hint };
  }

  // ====== التنصيب من Google ======
  async resolvePackages() {
    const host = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macosx' : 'linux';
    const repoXml = await fetchText(REPO + 'repository2-3.xml');
    const pick = (xml, pkgPath, baseUrl) => {
      const re = new RegExp(`<remotePackage path="${pkgPath.replace(/[;.]/g, m => '\\' + m)}">([\\s\\S]*?)</remotePackage>`, 'g');
      let m, best = null;
      while ((m = re.exec(xml))) {
        const body = m[1];
        const stable = /<channelRef ref="channel-0"\s*\/>/.test(body);
        const archives = [...body.matchAll(/<archive>([\s\S]*?)<\/archive>/g)].map(a => a[1]);
        for (const a of archives) {
          const hostOs = (a.match(/<host-os>([^<]+)<\/host-os>/) || [])[1];
          const hostArch = (a.match(/<host-arch>([^<]+)<\/host-arch>/) || [])[1];
          if (hostOs && hostOs !== host) continue;
          if (hostArch && !/x64|x86_64/.test(hostArch)) continue;
          const c = a.match(/<complete>([\s\S]*?)<\/complete>/);
          if (!c) continue;
          const rev = body.match(/<revision>([\s\S]*?)<\/revision>/);
          const r = rev ? ['major', 'minor', 'micro'].map(k => (rev[1].match(new RegExp(`<${k}>(\\d+)`)) || [])[1]).filter(Boolean).join('.') : '';
          const cand = {
            path: pkgPath,
            version: r,
            url: baseUrl + c[1].match(/<url>([^<]+)<\/url>/)[1],
            size: parseInt((c[1].match(/<size>(\d+)/) || [])[1] || '0', 10),
            checksum: (c[1].match(/<checksum[^>]*>([^<]+)<\/checksum>/) || [])[1],
            algo: (c[1].match(/<checksum[^>]*type="([^"]+)"/) || [])[1] || 'sha1'
          };
          if (stable && (!best || !best.stable)) best = { ...cand, stable };
          else if (!best) best = { ...cand, stable };
        }
      }
      return best;
    };
    const sysXml = await fetchText(SYSIMG_REPO + 'sys-img2-3.xml');
    const pkgs = [
      pick(repoXml, 'platform-tools', REPO),
      pick(repoXml, 'emulator', REPO),
      pick(sysXml, SYSIMG_PATH, SYSIMG_REPO)
    ];
    if (pkgs.some(p => !p)) throw new Error('ما كدرت أقرأ قائمة حزم Google. تأكد من الانترنت وجرّب مرة ثانية.');
    return pkgs;
  }

  async extractZip(zipFile, dest) {
    await fsp.mkdir(dest, { recursive: true });
    if (process.platform === 'win32') {
      // tar مدمج بويندوز 10/11 ويفك zip بدون ما يحمّل الملف كله بالرام
      try {
        await this.run('tar', ['-xf', zipFile, '-C', dest]);
        return;
      } catch (e) { this.log('tar فشل، أجرب الطريقة الثانية…'); }
    }
    new AdmZip(zipFile).extractAllTo(dest, true);
  }

  async installSdk(progress) {
    await fsp.mkdir(this.sdk, { recursive: true });
    const tmp = path.join(this.base, 'downloads');
    await fsp.mkdir(tmp, { recursive: true });
    progress({ stage: 'resolve', text: 'جاي أجيب قائمة الحزم من Google…' });
    const pkgs = await this.resolvePackages();
    const total = pkgs.reduce((s, p) => s + p.size, 0);
    let doneBytes = 0;
    const names = { 'platform-tools': 'أدوات ADB', emulator: 'محرك المحاكي', [SYSIMG_PATH]: `نظام أندرويد ${API - 20} مع متجر Google Play` };

    for (const p of pkgs) {
      const already =
        (p.path === 'platform-tools' && fs.existsSync(this.exe.adb)) ||
        (p.path === 'emulator' && fs.existsSync(this.exe.emulator)) ||
        (p.path === SYSIMG_PATH && fs.existsSync(path.join(this.sysImgDir(), 'system.img')));
      if (already) { doneBytes += p.size; continue; }
      const zipFile = path.join(tmp, path.basename(p.url));
      await download(p.url, zipFile, (got) => {
        progress({ stage: 'download', text: `تنزيل ${names[p.path]}`, pct: total ? ((doneBytes + got) / total) * 100 : 0, got: doneBytes + got, total });
      });
      if (p.checksum) {
        progress({ stage: 'verify', text: `التحقق من ${names[p.path]}…` });
        const h = await hashFile(zipFile, p.algo);
        if (h && h.toLowerCase() !== p.checksum.toLowerCase()) {
          await fsp.rm(zipFile, { force: true });
          throw new Error(`الملف ${names[p.path]} نزل خربان (checksum). جرّب مرة ثانية.`);
        }
      }
      progress({ stage: 'extract', text: `فك ${names[p.path]}… (ممكن ياخذ دقايق)` });
      if (p.path === SYSIMG_PATH) {
        const parent = path.dirname(this.sysImgDir());
        await fsp.rm(this.sysImgDir(), { recursive: true, force: true });
        await this.extractZip(zipFile, parent); // الملف يفك مجلد x86_64
      } else {
        await fsp.rm(path.join(this.sdk, p.path), { recursive: true, force: true });
        await this.extractZip(zipFile, this.sdk);
      }
      doneBytes += p.size;
      await fsp.rm(zipFile, { force: true });
    }
    // المحاكي يتأكد من وجود هذني المجلدات حتى يعتبر SDK صالح
    await fsp.mkdir(path.join(this.sdk, 'platforms'), { recursive: true });
    await fsp.mkdir(path.join(this.base, 'emu-home'), { recursive: true });
    progress({ stage: 'done', text: 'تم تنصيب محرك الأندرويد', pct: 100 });
    return this.status();
  }

  // ====== الجهاز الافتراضي ======
  readAvdConfig() {
    const f = path.join(this.avdHome, AVD_NAME + '.avd', 'config.ini');
    const o = {};
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const i = l.indexOf('=');
      if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim();
    }
    return o;
  }

  async createAvd({ preset = 'phone', ram = 4096, storageGB = 16, cores = 4, keyboard = true } = {}) {
    const P = PRESETS[preset] || PRESETS.phone;
    const dir = path.join(this.avdHome, AVD_NAME + '.avd');
    await fsp.mkdir(dir, { recursive: true });
    const cfg = {
      'AvdId': AVD_NAME,
      'avd.ini.displayname': 'IBRA PHONE',
      'avd.ini.encoding': 'UTF-8',
      'PlayStore.enabled': 'true',
      'abi.type': 'x86_64',
      'hw.cpu.arch': 'x86_64',
      'hw.cpu.ncore': String(cores),
      'hw.ramSize': String(ram),
      'vm.heapSize': '512',
      'disk.dataPartition.size': `${storageGB}G`,
      'image.sysdir.1': `system-images${path.sep}android-${API}${path.sep}google_apis_playstore${path.sep}x86_64${path.sep}`,
      'tag.id': 'google_apis_playstore',
      'tag.display': 'Google Play',
      'target': `android-${API}`,
      'hw.lcd.width': String(P.w),
      'hw.lcd.height': String(P.h),
      'hw.lcd.density': String(P.dpi),
      'hw.initialOrientation': P.w > P.h ? 'landscape' : 'portrait',
      'skin.dynamic': 'yes',
      'skin.name': `${P.w}x${P.h}`,
      'showDeviceFrame': 'no',
      'hw.keyboard': keyboard ? 'yes' : 'no',
      'hw.gpu.enabled': 'yes',
      'hw.gpu.mode': 'auto',
      'hw.audioInput': 'yes',
      'hw.audioOutput': 'yes',
      'hw.camera.back': 'virtualscene',
      'hw.camera.front': 'emulated',
      'hw.gps': 'yes',
      'hw.sdCard': 'yes',
      'sdcard.size': '2048M',
      'fastboot.forceColdBoot': 'no',
      'hw.mainKeys': 'no',
      'hw.dPad': 'no',
      'hw.trackBall': 'no'
    };
    await fsp.writeFile(path.join(dir, 'config.ini'), Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', 'utf8');
    await fsp.writeFile(path.join(this.avdHome, AVD_NAME + '.ini'),
      `avd.ini.encoding=UTF-8\npath=${dir}\npath.rel=avd${path.sep}${AVD_NAME}.avd\ntarget=android-${API}\n`, 'utf8');
    return this.status();
  }

  async wipeData() {
    await this.stopEmulator();
    const dir = path.join(this.avdHome, AVD_NAME + '.avd');
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (/^(userdata-qemu\.img|cache\.img|snapshots|sdcard\.img\.qcow2)/.test(f)) {
        await fsp.rm(path.join(dir, f), { recursive: true, force: true });
      }
    }
  }

  async startEmulator({ cold = false, onLine } = {}) {
    if (this.emuProc) return { already: true };
    const s = await this.status();
    if (!s.ready) throw new Error('محرك الأندرويد غير منصّب. اضغط "تنصيب المحرك" أولاً.');
    if (!s.avd) await this.createAvd();
    const args = ['-avd', AVD_NAME, '-gpu', 'auto', '-no-boot-anim', '-netdelay', 'none', '-netspeed', 'full'];
    if (cold) args.push('-no-snapshot-load');
    const p = spawn(this.exe.emulator, args, { env: this.env(), windowsHide: false, detached: false });
    this.emuProc = p;
    const onData = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => onLine && onLine(l));
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('exit', code => { this.emuProc = null; onLine && onLine(`__EXIT__${code}`); });
    return { started: true };
  }

  async waitBoot(timeoutMs = 240000) {
    await this.run(this.exe.adb, ['start-server'], { allowFail: true });
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const devs = await this.devices();
      const emu = devs.find(d => d.serial.startsWith('emulator-') && d.state === 'device');
      if (emu) {
        this.serial = emu.serial;
        const v = (await this.adb(['shell', 'getprop', 'sys.boot_completed'], { allowFail: true })).trim();
        if (v === '1') return emu.serial;
      }
      if (!this.emuProc) throw new Error('المحاكي انغلق قبل ما يكمل التشغيل');
      await sleep(2000);
    }
    throw new Error('المحاكي طوّل هواية بالتشغيل');
  }

  async stopEmulator() {
    if (this.serial && this.serial.startsWith('emulator-')) {
      await this.adb(['emu', 'kill'], { allowFail: true, timeout: 10000 });
    }
    if (this.emuProc) {
      const p = this.emuProc;
      await sleep(3000);
      try { p.kill(); } catch (_) { }
    }
    this.emuProc = null;
  }

  // ====== الأجهزة ======
  async devices() {
    if (!fs.existsSync(this.exe.adb)) return [];
    const out = await this.run(this.exe.adb, ['devices', '-l'], { allowFail: true, timeout: 15000 });
    return out.split(/\r?\n/).slice(1).map(l => l.trim()).filter(l => l && !l.startsWith('*')).map(l => {
      const [serial, state, ...rest] = l.split(/\s+/);
      const model = (rest.find(x => x.startsWith('model:')) || '').slice(6).replace(/_/g, ' ');
      return { serial, state, model: model || serial };
    });
  }

  async connect(addr) {
    const out = await this.run(this.exe.adb, ['connect', addr], { allowFail: true, timeout: 15000 });
    if (/connected/i.test(out) && !/cannot|failed/i.test(out)) { this.serial = addr; return { ok: true, text: out.trim() }; }
    return { ok: false, text: out.trim() };
  }

  select(serial) { this.serial = serial || null; }

  // ====== التطبيقات ======
  async apkInfo(file) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.apk') {
      const ApkParser = require('app-info-parser/src/apk');
      const r = await new ApkParser(file).parse();
      let label = r.application && r.application.label;
      if (Array.isArray(label)) label = label.find(x => /[؀-ۿ]/.test(x)) || label[0];
      return {
        package: r.package,
        name: label || r.package,
        version: r.versionName,
        minSdk: r.usesSdk && r.usesSdk.minSdkVersion,
        icon: typeof r.icon === 'string' && r.icon.startsWith('data:') ? r.icon : null,
        permissions: (r.usesPermissions || []).map(p => (p.name || '').replace('android.permission.', '')).filter(Boolean)
      };
    }
    // xapk / apks / apkm
    const z = new AdmZip(file);
    const man = z.getEntry('manifest.json') || z.getEntry('info.json');
    let m = {};
    try { m = man ? JSON.parse(man.getData().toString('utf8')) : {}; } catch (_) { }
    const ic = z.getEntry('icon.png');
    return {
      package: m.package_name || m.pname || null,
      name: m.name || m.app_name || path.basename(file, ext),
      version: m.version_name || m.release_version || '',
      minSdk: m.min_sdk_version,
      icon: ic ? 'data:image/png;base64,' + ic.getData().toString('base64') : null,
      permissions: m.permissions || []
    };
  }

  async install(file, progress = () => {}) {
    const ext = path.extname(file).toLowerCase();
    let info = {};
    try { info = await this.apkInfo(file); } catch (e) { this.log('ما كدرت أقرأ معلومات التطبيق: ' + e.message); }
    progress({ text: `جاي أنصّب ${info.name || path.basename(file)}…` });

    if (ext === '.apk') {
      const out = await this.adb(['install', '-r', '-g', '-d', file], { allowFail: true, timeout: 600000 });
      if (!/Success/i.test(out)) throw new Error(explainInstallError(out));
    } else {
      const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'ibra-xapk-'));
      try {
        await this.extractZip(file, tmp);
        const apks = (await walk(tmp)).filter(f => f.toLowerCase().endsWith('.apk'));
        if (!apks.length) throw new Error('ما لكيت أي ملف APK داخل الحزمة');
        progress({ text: `تنصيب ${apks.length} جزء…` });
        const out = await this.adb(['install-multiple', '-r', '-g', '-d', ...apks], { allowFail: true, timeout: 900000 });
        if (!/Success/i.test(out)) throw new Error(explainInstallError(out));
        if (!info.package) {
          try { info = { ...(await this.apkInfo(apks.find(a => /base|^[^/\\]*\.apk$/i.test(path.basename(a))) || apks[0])), icon: info.icon || null }; } catch (_) { }
        }
        // ملفات OBB للألعاب الكبيرة
        const obbs = (await walk(tmp)).filter(f => f.toLowerCase().endsWith('.obb'));
        for (const o of obbs) {
          const rel = path.relative(tmp, o).split(path.sep).join('/');
          const m = rel.match(/Android\/obb\/([^/]+)\/(.+)$/i);
          const pkg = m ? m[1] : info.package;
          const dest = `/sdcard/Android/obb/${pkg}/${m ? m[2] : path.basename(o)}`;
          progress({ text: `نقل ملفات اللعبة (OBB) ${path.basename(o)}…` });
          await this.adb(['shell', 'mkdir', '-p', path.posix.dirname(dest)], { allowFail: true });
          await this.adb(['push', o, dest], { timeout: 1800000 });
        }
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    }
    if (info.package) await this.saveToLibrary(info);
    return info;
  }

  async loadLibrary() {
    try { return JSON.parse(await fsp.readFile(this.libFile, 'utf8')); } catch (_) { return {}; }
  }

  async saveToLibrary(info) {
    const lib = await this.loadLibrary();
    lib[info.package] = { name: info.name, icon: info.icon, version: info.version, added: new Date().toISOString() };
    await fsp.mkdir(path.dirname(this.libFile), { recursive: true });
    await fsp.writeFile(this.libFile, JSON.stringify(lib), 'utf8');
  }

  async listApps() {
    const lib = await this.loadLibrary();
    const out = await this.adb(['shell', 'pm', 'list', 'packages', '-3'], { allowFail: true, timeout: 20000 });
    const pkgs = out.split(/\r?\n/).map(l => l.replace(/^package:/, '').trim()).filter(Boolean);
    return pkgs.map(p => ({ package: p, name: (lib[p] && lib[p].name) || prettyPkg(p), icon: lib[p] && lib[p].icon, version: lib[p] && lib[p].version }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }

  async launch(pkg) {
    const out = await this.adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'], { allowFail: true, timeout: 20000 });
    if (/No activities found|aborted/i.test(out)) throw new Error('هذا التطبيق ما عنده شاشة تشغيل');
  }

  forceStop(pkg) { return this.adb(['shell', 'am', 'force-stop', pkg], { allowFail: true }); }
  clearData(pkg) { return this.adb(['shell', 'pm', 'clear', pkg], { allowFail: true }); }

  async uninstall(pkg) {
    const out = await this.adb(['uninstall', pkg], { allowFail: true, timeout: 60000 });
    if (!/Success/i.test(out)) throw new Error(out.trim() || 'فشل الحذف');
    const lib = await this.loadLibrary();
    delete lib[pkg];
    await fsp.writeFile(this.libFile, JSON.stringify(lib), 'utf8');
  }

  key(code) { return this.adb(['shell', 'input', 'keyevent', String(code)], { allowFail: true }); }

  async screenshot(destDir) {
    const png = await this.adb(['exec-out', 'screencap', '-p'], { encoding: 'buffer', timeout: 20000 });
    await fsp.mkdir(destDir, { recursive: true });
    const f = path.join(destDir, `IBRA-PHONE-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    await fsp.writeFile(f, png);
    return f;
  }

  async pushFile(file) {
    const dest = '/sdcard/Download/' + path.basename(file);
    await this.adb(['push', file, dest], { timeout: 1800000 });
    await this.adb(['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + dest], { allowFail: true });
    return dest;
  }

  openPlayStore() { return this.launch('com.android.vending'); }

  async deviceInfo() {
    const g = k => this.adb(['shell', 'getprop', k], { allowFail: true, timeout: 10000 }).then(s => s.trim());
    const [model, ver, abi] = await Promise.all([g('ro.product.model'), g('ro.build.version.release'), g('ro.product.cpu.abilist')]);
    return { model, android: ver, abi };
  }
}

function prettyPkg(p) {
  const last = p.split('.').filter(x => !['com', 'org', 'net', 'android', 'app', 'apps', 'mobile'].includes(x)).pop() || p;
  return last.charAt(0).toUpperCase() + last.slice(1);
}

function explainInstallError(out) {
  const s = String(out);
  if (/INSUFFICIENT_STORAGE/.test(s)) return 'المساحة داخل المحاكي ما تكفي. كبّر التخزين من الإعدادات.';
  if (/NO_MATCHING_ABIS/.test(s)) return 'هذا التطبيق مبني لمعالج ما يدعمه المحاكي (ARM فقط بنسخة قديمة).';
  if (/OLDER_SDK|INSTALL_FAILED_OLDER_SDK/.test(s)) return 'التطبيق يحتاج نسخة أندرويد أحدث.';
  if (/UPDATE_INCOMPATIBLE|SIGNATURES/.test(s)) return 'نسخة ثانية من التطبيق منصّبة بتوقيع مختلف. احذفها وجرّب.';
  if (/INVALID_APK|PARSE_FAILED/.test(s)) return 'ملف APK تالف أو ناقص.';
  if (/no devices|device offline|not found/i.test(s)) return 'ماكو جهاز متصل. شغّل المحاكي أولاً.';
  if (/MISSING_SPLIT/.test(s)) return 'هذا التطبيق مقسّم لأجزاء. استخدم ملف XAPK أو APKS الكامل.';
  return 'فشل التنصيب: ' + s.trim().split(/\r?\n/).pop();
}

async function walk(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

function hashFile(f, algo = 'sha1') {
  const a = String(algo).toLowerCase().replace('-', '');
  if (!['sha1', 'sha256', 'md5'].includes(a)) return Promise.resolve(null);
  return new Promise((res, rej) => {
    const h = crypto.createHash(a);
    fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = { Android, PRESETS, explainInstallError };
