// فاحص ملفات IPA — يقرأ كل شي عن تطبيق الآيفون بدون ما يحتاج ماك ولا آيفون
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const plist = require('plist');
const bplist = require('bplist-parser');
const { normalizePng, isPng, pngSize } = require('./cgbi');
const { parseMachO } = require('./macho');

const USAGE_AR = {
  NSCameraUsageDescription: 'الكاميرا',
  NSMicrophoneUsageDescription: 'المايكروفون',
  NSPhotoLibraryUsageDescription: 'الصور (قراءة)',
  NSPhotoLibraryAddUsageDescription: 'الصور (حفظ)',
  NSLocationWhenInUseUsageDescription: 'الموقع أثناء الاستخدام',
  NSLocationAlwaysUsageDescription: 'الموقع دائماً',
  NSLocationAlwaysAndWhenInUseUsageDescription: 'الموقع دائماً وأثناء الاستخدام',
  NSLocationUsageDescription: 'الموقع',
  NSContactsUsageDescription: 'جهات الاتصال',
  NSCalendarsUsageDescription: 'التقويم',
  NSCalendarsFullAccessUsageDescription: 'التقويم (كامل)',
  NSRemindersUsageDescription: 'التذكيرات',
  NSBluetoothAlwaysUsageDescription: 'البلوتوث',
  NSBluetoothPeripheralUsageDescription: 'أجهزة البلوتوث',
  NSFaceIDUsageDescription: 'بصمة الوجه Face ID',
  NSMotionUsageDescription: 'الحركة والنشاط',
  NSHealthShareUsageDescription: 'بيانات الصحة (قراءة)',
  NSHealthUpdateUsageDescription: 'بيانات الصحة (كتابة)',
  NSSpeechRecognitionUsageDescription: 'التعرف على الكلام',
  NSAppleMusicUsageDescription: 'مكتبة الموسيقى',
  NSUserTrackingUsageDescription: 'التتبع الإعلاني',
  NSLocalNetworkUsageDescription: 'الشبكة المحلية',
  NSHomeKitUsageDescription: 'المنزل HomeKit',
  NSSiriUsageDescription: 'سيري',
  NFCReaderUsageDescription: 'قارئ NFC'
};

const BG_AR = {
  audio: 'تشغيل صوت بالخلفية',
  location: 'الموقع بالخلفية',
  voip: 'مكالمات انترنت',
  fetch: 'تحديث بالخلفية',
  'remote-notification': 'إشعارات',
  processing: 'معالجة بالخلفية',
  'bluetooth-central': 'بلوتوث بالخلفية',
  'bluetooth-peripheral': 'بلوتوث كجهاز طرفي'
};

function parsePlistBuf(buf) {
  if (!buf) return null;
  if (buf.subarray(0, 6).toString() === 'bplist') {
    return bplist.parseBuffer(buf)[0];
  }
  return plist.parse(buf.toString('utf8'));
}

function parseProvision(buf) {
  if (!buf) return null;
  const s = buf.toString('latin1');
  const a = s.indexOf('<?xml');
  const b = s.indexOf('</plist>');
  if (a < 0 || b < 0) return null;
  const xml = Buffer.from(s.slice(a, b + 8), 'latin1').toString('utf8');
  const p = plist.parse(xml);
  const ent = p.Entitlements || {};
  let type;
  if (p.ProvisionsAllDevices) type = 'Enterprise (In-House)';
  else if (ent['get-task-allow']) type = 'Development';
  else if (p.ProvisionedDevices && p.ProvisionedDevices.length) type = 'Ad Hoc';
  else type = 'App Store';
  const certs = (p.DeveloperCertificates || []).map(der => {
    try {
      const c = new crypto.X509Certificate(Buffer.isBuffer(der) ? der : Buffer.from(der));
      const cn = (c.subject.match(/CN=([^\n]+)/) || [])[1] || c.subject;
      return { name: cn, validTo: new Date(c.validTo).toISOString(), expired: new Date(c.validTo) < new Date() };
    } catch (_) { return null; }
  }).filter(Boolean);
  const exp = p.ExpirationDate ? new Date(p.ExpirationDate) : null;
  return {
    name: p.Name,
    appIdName: p.AppIDName,
    teamName: p.TeamName,
    teamId: (p.TeamIdentifier || [])[0],
    created: p.CreationDate ? new Date(p.CreationDate).toISOString() : null,
    expires: exp ? exp.toISOString() : null,
    expired: exp ? exp < new Date() : false,
    daysLeft: exp ? Math.floor((exp - new Date()) / 86400000) : null,
    type,
    devices: (p.ProvisionedDevices || []).length,
    allDevices: !!p.ProvisionsAllDevices,
    entitlements: Object.keys(ent).filter(k => !['application-identifier', 'com.apple.developer.team-identifier', 'keychain-access-groups', 'get-task-allow'].includes(k)),
    pushEnv: ent['aps-environment'] || null,
    certs
  };
}

function cmpVer(a, b) {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function iconCandidates(info) {
  const names = new Set();
  const add = arr => (arr || []).forEach(n => names.add(String(n)));
  const prim = k => info[k] && info[k].CFBundlePrimaryIcon;
  for (const k of ['CFBundleIcons', 'CFBundleIcons~ipad']) {
    const p = prim(k);
    if (p) { add(p.CFBundleIconFiles); if (p.CFBundleIconName) names.add(p.CFBundleIconName); }
  }
  add(info.CFBundleIconFiles);
  if (info.CFBundleIconFile) names.add(info.CFBundleIconFile);
  ['Icon', 'icon', 'AppIcon', 'Icon-60', 'Icon@2x'].forEach(n => names.add(n));
  return [...names].map(n => n.replace(/\.png$/i, '').toLowerCase());
}

function fmtSize(n) {
  if (n > 1 << 30) return (n / (1 << 30)).toFixed(2) + ' GB';
  if (n > 1 << 20) return (n / (1 << 20)).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

/**
 * @param {string} file مسار ملف ipa
 * @param {{deviceIOS?: string, maxImages?: number}} opts
 */
function inspectIpa(file, opts = {}) {
  const deviceIOS = opts.deviceIOS || '17.0';
  const maxImages = opts.maxImages ?? 48;
  const stat = fs.statSync(file);
  const zip = new AdmZip(file);
  const entries = zip.getEntries();

  const appRoot = entries
    .map(e => e.entryName.match(/^Payload\/([^/]+\.app)\//))
    .find(Boolean);
  if (!appRoot) throw new Error('هذا الملف مو IPA صالح (ما بيه مجلد Payload/*.app)');
  const root = `Payload/${appRoot[1]}/`;
  const get = name => {
    const e = zip.getEntry(root + name);
    return e ? e.getData() : null;
  };

  const info = parsePlistBuf(get('Info.plist'));
  if (!info) throw new Error('ما لكيت Info.plist داخل التطبيق');

  const exeName = info.CFBundleExecutable || appRoot[1].replace(/\.app$/, '');
  const macho = parseMachO(get(exeName));
  const prov = parseProvision(get('embedded.mobileprovision'));
  const signed = !!zip.getEntry(root + '_CodeSignature/CodeResources');

  // كل ملفات الجذر (بدون Frameworks و PlugIns)
  const own = entries.filter(e => e.entryName.startsWith(root) && !e.isDirectory);
  const rootLevel = own.filter(e => !e.entryName.slice(root.length).includes('/'));

  // الأيقونة: أكبر صورة تطابق الأسماء
  const cands = iconCandidates(info);
  let icon = null, iconArea = 0;
  for (const e of rootLevel) {
    const base = path.basename(e.entryName).toLowerCase();
    if (!base.endsWith('.png')) continue;
    if (!cands.some(c => base.startsWith(c))) continue;
    const d = e.getData();
    const sz = pngSize(d);
    if (sz && sz.w * sz.h > iconArea) { iconArea = sz.w * sz.h; icon = d; }
  }
  if (!icon) {
    const art = zip.getEntry('iTunesArtwork');
    if (art) { const d = art.getData(); if (isPng(d)) icon = d; else if (d[0] === 0xff && d[1] === 0xd8) icon = d; }
  }
  let iconData = null;
  if (icon) {
    const isJpg = icon[0] === 0xff;
    iconData = `data:image/${isJpg ? 'jpeg' : 'png'};base64,` + (isJpg ? icon : normalizePng(icon)).toString('base64');
  }

  // معرض صور التطبيق
  const images = [];
  for (const e of own) {
    if (images.length >= maxImages) break;
    const rel = e.entryName.slice(root.length);
    if (/^(Frameworks|PlugIns|Watch|_CodeSignature|SC_Info)\//.test(rel)) continue;
    if (!/\.png$/i.test(rel) || e.header.size > 3 * 1024 * 1024 || e.header.size < 600) continue;
    try {
      const d = e.getData();
      const sz = pngSize(d);
      if (!sz || sz.w < 40 || sz.h < 40) continue;
      images.push({ name: rel, w: sz.w, h: sz.h, src: 'data:image/png;base64,' + normalizePng(d).toString('base64') });
    } catch (_) { /* skip */ }
  }

  const frameworksDir = [...new Set(own
    .map(e => (e.entryName.slice(root.length).match(/^Frameworks\/([^/]+)\//) || [])[1])
    .filter(Boolean))];
  const plugins = [...new Set(own
    .map(e => (e.entryName.slice(root.length).match(/^PlugIns\/([^/]+)\.appex\//) || [])[1])
    .filter(Boolean))];
  const hasWatch = own.some(e => e.entryName.slice(root.length).startsWith('Watch/'));

  const permissions = Object.keys(info)
    .filter(k => /UsageDescription$/.test(k))
    .map(k => ({ key: k, name: USAGE_AR[k] || k.replace(/^NS|UsageDescription$/g, ''), reason: String(info[k]) }));

  const family = (info.UIDeviceFamily || [1]).map(Number);
  const urlSchemes = (info.CFBundleURLTypes || []).flatMap(t => t.CFBundleURLSchemes || []);
  const bgModes = (info.UIBackgroundModes || []).map(m => BG_AR[m] || m);
  const minOS = info.MinimumOSVersion || (macho && macho.minOS) || null;
  const uncompressed = own.reduce((s, e) => s + e.header.size, 0);

  // ===== الحكم =====
  const checks = [];
  if (macho && macho.encrypted) {
    checks.push({ level: 'bad', title: 'الملف مشفّر من App Store', text: 'هذا الملف مسحوب من آيفون بدون فك تشفير. ما راح يشتغل بعد التوقيع ولا بـ touchHLE. لازم تجيب نسخة مفكوكة التشفير (decrypted).' });
  } else if (macho) {
    checks.push({ level: 'ok', title: 'غير مشفّر', text: 'الملف مفكوك التشفير وجاهز للتوقيع.' });
  } else {
    checks.push({ level: 'warn', title: 'ما كدرت أقرأ الملف التنفيذي', text: 'يمكن الملف ناقص أو تالف.' });
  }
  if (macho && macho.only32) {
    checks.push({ level: 'bad', title: 'تطبيق 32-bit فقط', text: 'ما يشتغل على أي آيفون بـ iOS 11 أو أحدث. ممكن يشتغل بقسم "الآيفون الكلاسيك" (touchHLE) إذا كان قديم.' });
  }
  if (minOS) {
    if (cmpVer(minOS, deviceIOS) > 0) {
      checks.push({ level: 'bad', title: `يحتاج iOS ${minOS} أو أحدث`, text: `جهازك محدد على iOS ${deviceIOS}. حدّث الآيفون أو جيب نسخة أقدم من التطبيق.` });
    } else {
      checks.push({ level: 'ok', title: `يدعم iOS ${minOS} فما فوق`, text: `متوافق مع iOS ${deviceIOS} المحدد بالإعدادات.` });
    }
  }
  if (!family.includes(1)) {
    checks.push({ level: 'bad', title: 'للآيباد فقط', text: 'هذا التطبيق مخصص للآيباد وما ينصب على الآيفون.' });
  }
  if (prov) {
    if (prov.expired) checks.push({ level: 'warn', title: 'شهادة التوقيع الحالية منتهية', text: 'عادي إذا راح توقّعه من جديد بشهادتك (iOS God). بس إذا تنصبه مثل ما هو راح ينهار.' });
    else checks.push({ level: 'ok', title: `موقّع ببروفايل ${prov.type}`, text: `باقي ${prov.daysLeft} يوم على انتهاء البروفايل.` });
  } else {
    checks.push({ level: 'warn', title: 'ماكو بروفايل توقيع', text: 'لازم توقّعه بشهادتك قبل التنصيب.' });
  }
  if (plugins.length) {
    checks.push({ level: 'warn', title: `فيه ${plugins.length} إضافة (Extensions)`, text: 'بعض الشهادات المجانية ما تقبل الإضافات. إذا التوقيع فشل جرّب تحذفها من خيارات iOS God.' });
  }

  const touchhleCandidate = !!(macho && macho.only32 && !macho.encrypted && (!minOS || cmpVer(minOS, '4.1') < 0));
  const score = checks.filter(c => c.level === 'bad').length ? 'bad' : checks.filter(c => c.level === 'warn').length ? 'warn' : 'ok';

  return {
    file,
    fileName: path.basename(file),
    fileSize: fmtSize(stat.size),
    installedSize: fmtSize(uncompressed),
    name: info.CFBundleDisplayName || info.CFBundleName || exeName,
    bundleId: info.CFBundleIdentifier,
    version: info.CFBundleShortVersionString || '',
    build: info.CFBundleVersion || '',
    minOS,
    sdk: info.DTPlatformVersion || null,
    xcode: info.DTXcode || null,
    family: family.map(f => ({ 1: 'آيفون', 2: 'آيباد', 3: 'تلفزيون', 4: 'ساعة' }[f] || f)),
    orientations: (info.UISupportedInterfaceOrientations || []).map(o => o.includes('Landscape') ? 'عرضي' : 'عمودي').filter((v, i, a) => a.indexOf(v) === i),
    icon: iconData,
    macho,
    provision: prov,
    signed,
    permissions,
    urlSchemes,
    bgModes,
    queriesSchemes: (info.LSApplicationQueriesSchemes || []).slice(0, 40),
    frameworks: frameworksDir,
    plugins,
    hasWatch,
    images,
    checks,
    score,
    touchhleCandidate,
    deviceIOS
  };
}

module.exports = { inspectIpa, cmpVer, parseProvision };
