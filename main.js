// IBRA PHONE — برمجة وتطوير ابراهيم الخزرجي
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { Android } = require('./lib/android');
const { TouchHLE } = require('./lib/touchhle');
const { inspectIpa } = require('./lib/ipa');

app.setAppUserModelId('com.ibraprogram.ibraphone');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const DATA = app.getPath('userData');
const SETTINGS = path.join(DATA, 'settings.json');
const HISTORY = path.join(DATA, 'ipa-history.json');
let win;
const logLines = [];

function log(l) {
  const line = `[${new Date().toLocaleTimeString('en-GB')}] ${l}`;
  logLines.push(line);
  if (logLines.length > 800) logLines.shift();
  win && win.webContents.send('log', line);
}

const android = new Android(path.join(DATA, 'android'), log);
const touch = new TouchHLE(DATA);

function readJson(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return def; } }
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); }
const settings = () => ({ deviceIOS: '17.0', ram: 4096, storageGB: 16, cores: 4, preset: 'phone', notify: true, ...readJson(SETTINGS, {}) });

function notify(title, body) {
  if (settings().notify && Notification.isSupported()) new Notification({ title, body, icon: path.join(__dirname, 'src', 'icon.png') }).show();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 980, minHeight: 640,
    backgroundColor: '#07070a',
    title: 'IBRA PHONE',
    icon: path.join(__dirname, 'src', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07070a', symbolColor: '#d4af37', height: 38 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('did-finish-load', () => handleArgs(process.argv));
}

function handleArgs(argv) {
  const f = argv.slice(1).find(a => /\.(apk|xapk|apks|apkm|ipa)$/i.test(a) && fs.existsSync(a));
  if (f && win) win.webContents.send('open-file', f);
}

app.on('second-instance', (_e, argv) => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); handleArgs(argv); }
});
app.whenReady().then(createWindow);
app.on('window-all-closed', async () => { app.quit(); });

// ===== IPC =====
const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => {
  try { return { ok: true, data: await fn(...a) }; } catch (e) { log('خطأ: ' + e.message); return { ok: false, error: e.message }; }
});
const send = (ch, v) => win && win.webContents.send(ch, v);

h('app:info', () => ({ version: app.getVersion(), data: DATA, logs: logLines }));
h('settings:get', () => settings());
h('settings:set', v => { const s = { ...settings(), ...v }; writeJson(SETTINGS, s); return s; });
h('open:external', url => shell.openExternal(url));
h('open:path', p => shell.openPath(p));
h('show:item', p => shell.showItemInFolder(p));
h('pick:file', async (filters) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  return r.canceled ? null : r.filePaths[0];
});
h('pick:files', async (filters) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters });
  return r.canceled ? [] : r.filePaths;
});

// --- أندرويد ---
h('android:status', () => android.status());
h('android:accel', () => android.accelCheck());
h('android:installSdk', async () => {
  const r = await android.installSdk(p => send('android:progress', p));
  const s = settings();
  await android.createAvd({ preset: s.preset, ram: s.ram, storageGB: s.storageGB, cores: s.cores });
  notify('IBRA PHONE', 'محرك الأندرويد جاهز ✓');
  return r;
});
h('android:createAvd', async opts => {
  const s = { ...settings(), ...(opts || {}) };
  writeJson(SETTINGS, s);
  if (android.emuProc) throw new Error('طفّي الجهاز أولاً حتى تغيّر إعداداته');
  return android.createAvd({ preset: s.preset, ram: s.ram, storageGB: s.storageGB, cores: s.cores });
});
h('android:start', async (opts = {}) => {
  send('android:state', { phase: 'booting' });
  await android.startEmulator({
    cold: opts.cold,
    onLine: l => {
      if (l.startsWith('__EXIT__')) { send('android:state', { phase: 'off' }); log('المحاكي انطفى'); return; }
      log(l);
    }
  });
  const serial = await android.waitBoot();
  send('android:state', { phase: 'on', serial });
  notify('IBRA PHONE', 'جهاز الأندرويد اشتغل ✓');
  return { serial, info: await android.deviceInfo() };
});
h('android:stop', async () => { await android.stopEmulator(); send('android:state', { phase: 'off' }); });
h('android:wipe', () => android.wipeData());
h('android:devices', () => android.devices());
h('android:select', s => android.select(s));
h('android:connect', addr => android.connect(addr));
h('android:deviceInfo', () => android.deviceInfo());
h('android:apkInfo', f => android.apkInfo(f));
h('android:install', async f => {
  const info = await android.install(f, p => send('android:progress', p));
  notify('تم التنصيب', info.name || path.basename(f));
  return info;
});
h('android:apps', () => android.listApps());
h('android:launch', pkg => android.launch(pkg));
h('android:stopApp', pkg => android.forceStop(pkg));
h('android:clear', pkg => android.clearData(pkg));
h('android:uninstall', pkg => android.uninstall(pkg));
h('android:key', code => android.key(code));
h('android:screenshot', async () => {
  const f = await android.screenshot(path.join(app.getPath('pictures'), 'IBRA PHONE'));
  shell.showItemInFolder(f);
  return f;
});
h('android:push', f => android.pushFile(f));
h('android:playstore', () => android.openPlayStore());

// --- آيفون ---
h('ios:inspect', async f => {
  const s = settings();
  const r = await inspectIpa(f, { deviceIOS: s.deviceIOS });
  const hist = readJson(HISTORY, []).filter(x => x.file !== f);
  hist.unshift({ file: f, name: r.name, bundleId: r.bundleId, version: r.version, icon: r.icon, score: r.score, at: new Date().toISOString() });
  writeJson(HISTORY, hist.slice(0, 40));
  return r;
});
h('ios:history', () => readJson(HISTORY, []).filter(x => fs.existsSync(x.file)));
h('ios:clearHistory', () => writeJson(HISTORY, []));
h('ios:saveReport', async (text, name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: `${name || 'IPA'} - تقرير IBRA PHONE.txt`, filters: [{ name: 'Text', extensions: ['txt'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, '﻿' + text, 'utf8');
  return r.filePath;
});
h('ios:saveIcon', async (dataUrl, name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: `${name || 'icon'}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return r.filePath;
});
h('touch:status', () => touch.status());
h('touch:install', () => touch.install(p => send('touch:progress', p)));
h('touch:run', (f, opts) => touch.run(f, { ...opts, onLine: l => l.startsWith('__EXIT__') ? log('touchHLE انغلق') : log('[touchHLE] ' + l) }));
h('touch:add', f => touch.addToLibrary(f));
h('touch:picker', () => touch.openPicker());
