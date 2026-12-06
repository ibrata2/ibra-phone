'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = window.ibra;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtBytes = n => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : (n / 1e6).toFixed(0) + ' MB';
const fmtDate = s => s ? new Date(s).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'long', day: 'numeric' }) : '—';

const state = { droid: 'off', apps: [], status: null, report: null, settings: {} };

// ===== أدوات عامة =====
function toast(msg, type = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), type === 'err' ? 8000 : 4000);
}
async function run(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { toast(e.message, 'err'); } finally { if (btn) btn.disabled = false; }
}
function go(page) {
  $$('.nav').forEach(n => n.classList.toggle('on', n.dataset.page === page));
  $$('.page').forEach(p => p.classList.toggle('on', p.id === 'page-' + page));
  if (page === 'android') refreshAndroid();
  if (page === 'classic') refreshTouch();
  if (page === 'ios' && !state.report) loadHistory();
}
$$('.nav').forEach(n => n.onclick = () => go(n.dataset.page));
$$('[data-go]').forEach(n => n.onclick = () => go(n.dataset.go));
$$('[data-url]').forEach(b => b.onclick = () => api.call('open:external', b.dataset.url));

function modal(html) {
  $('#modalBody').innerHTML = html;
  $('#modal').classList.add('on');
}
function closeModal() { $('#modal').classList.remove('on'); }
$('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };

// ===== السحب والإفلات =====
let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#dropall').classList.add('on'); });
window.addEventListener('dragleave', e => { dragDepth--; if (dragDepth <= 0) { dragDepth = 0; $('#dropall').classList.remove('on'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('#dropall').classList.remove('on');
  const files = [...e.dataTransfer.files].map(f => api.filePath(f)).filter(Boolean);
  files.forEach(openFile);
});
function openFile(f) {
  if (/\.ipa$/i.test(f)) { go('ios'); inspect(f); }
  else if (/\.(apk|xapk|apks|apkm)$/i.test(f)) { go('android'); previewApk(f); }
  else if (state.droid === 'on') { api.call('android:push', f).then(d => toast('انرسل للجهاز: ' + d, 'ok')).catch(e => toast(e.message, 'err')); }
  else toast('هذا النوع من الملفات ما ينفتح هنا', 'err');
}
api.on('open-file', openFile);
$('#homeDrop').onclick = async () => {
  const f = await api.call('pick:file', [{ name: 'تطبيقات', extensions: ['apk', 'xapk', 'apks', 'apkm', 'ipa'] }]);
  if (f) openFile(f);
};

// ===== السجل =====
const logbox = $('#logbox');
function addLog(l) {
  logbox.textContent += l + '\n';
  if (logbox.textContent.length > 200000) logbox.textContent = logbox.textContent.slice(-150000);
  logbox.scrollTop = logbox.scrollHeight;
}
api.on('log', addLog);
$('#btnCopyLog').onclick = () => { navigator.clipboard.writeText(logbox.textContent); toast('انسخ السجل', 'ok'); };

// =====================================================
// أندرويد
// =====================================================
function setDroidState(phase, serial) {
  state.droid = phase;
  const dot = $('#devdot');
  dot.className = 'dot' + (phase === 'on' ? ' on' : phase === 'booting' ? ' boot' : '');
  $('#devtxt').textContent = phase === 'on' ? 'الأندرويد شغّال' : phase === 'booting' ? 'جاي يشتغل…' : 'الأندرويد مطفّي';
  $('#homeDroidState').textContent = phase === 'on' ? '● شغّال' : phase === 'booting' ? 'جاي يشتغل…' : (state.status && state.status.ready ? 'جاهز للتشغيل' : 'يحتاج تنصيب المحرك');
  $('#homeDroidState').className = 'badge' + (phase === 'on' ? ' ok' : '');
  $('#btnStart').style.display = phase === 'off' ? '' : 'none';
  $('#btnStop').style.display = phase === 'off' ? 'none' : '';
  $('#bootProg').style.display = phase === 'booting' ? '' : 'none';
  if (phase === 'on') { refreshDevices(); loadApps(); }
}
api.on('android:state', s => setDroidState(s.phase, s.serial));

async function refreshAndroid() {
  try {
    const s = await api.call('android:status');
    state.status = s;
    $('#droidSetup').style.display = s.ready ? 'none' : '';
    $('#droidMain').style.display = s.ready ? '' : 'none';
    if (s.ready) { await refreshDevices(); if (state.droid === 'on' || (await api.call('android:devices')).some(d => d.state === 'device')) loadApps(); }
    setDroidState(s.running && state.droid === 'off' ? 'booting' : state.droid);
  } catch (e) { toast(e.message, 'err'); }
}

async function refreshDevices() {
  const devs = await api.call('android:devices').catch(() => []);
  const sel = $('#devSel');
  const cur = sel.value;
  sel.innerHTML = devs.length ? devs.map(d => `<option value="${esc(d.serial)}">${esc(d.model)} — ${esc(d.serial)}${d.state !== 'device' ? ' (' + esc(d.state) + ')' : ''}</option>`).join('') : '<option value="">ماكو جهاز متصل</option>';
  if (cur && devs.some(d => d.serial === cur)) sel.value = cur;
  if (sel.value) await api.call('android:select', sel.value);
  if (devs.some(d => d.state === 'device') && state.droid === 'off') setDroidState('on');
  return devs;
}
$('#devSel').onchange = async () => { await api.call('android:select', $('#devSel').value); loadApps(); };
$('#btnRefreshDev').onclick = () => run($('#btnRefreshDev'), refreshDevices);

api.on('android:progress', p => {
  $('#sdkProg').style.display = '';
  $('#sdkProgTxt').textContent = p.text || '';
  if (p.pct != null) {
    $('#sdkProgBar').style.width = p.pct.toFixed(1) + '%';
    $('#sdkProgPct').textContent = p.total ? `${fmtBytes(p.got)} / ${fmtBytes(p.total)} — ${p.pct.toFixed(0)}%` : p.pct.toFixed(0) + '%';
  }
  if (!p.stage && p.text) toast(p.text);
});

$('#btnInstallSdk').onclick = () => run($('#btnInstallSdk'), async () => {
  $('#sdkProg').style.display = '';
  await api.call('android:installSdk');
  toast('محرك الأندرويد جاهز ✓', 'ok');
  refreshAndroid();
});
$('#btnAccel').onclick = () => run($('#btnAccel'), async () => {
  const r = await api.call('android:accel');
  $('#accelOut').innerHTML = (r.ok ? '<span class="badge ok">الحاسبة تدعم التسريع ✓</span>' : '<span class="badge warn">التسريع غير مفعّل</span>') +
    (r.hint ? `<div style="margin-top:8px">${esc(r.hint)}</div>` : '') + `<div class="mono" style="margin-top:8px;opacity:.7">${esc(r.text)}</div>`;
});

$('#btnStart').onclick = () => run($('#btnStart'), async () => {
  setDroidState('booting');
  const r = await api.call('android:start', {});
  setDroidState('on', r.serial);
  toast(`اشتغل ✓ أندرويد ${r.info.android}`, 'ok');
}).finally(() => { if (state.droid === 'booting') setDroidState('off'); });
$('#btnStop').onclick = () => run($('#btnStop'), async () => { await api.call('android:stop'); setDroidState('off'); $('#appsGrid').innerHTML = ''; });
$('#btnConnect').onclick = () => run($('#btnConnect'), async () => {
  const a = $('#connAddr').value.trim() || '127.0.0.1:5555';
  const r = await api.call('android:connect', a);
  toast(r.ok ? 'انربط ✓' : 'ما انربط: ' + r.text, r.ok ? 'ok' : 'err');
  if (r.ok) { await refreshDevices(); $('#devSel').value = a; await api.call('android:select', a); setDroidState('on'); }
});
$$('[data-key]').forEach(b => b.onclick = () => api.call('android:key', b.dataset.key).catch(e => toast(e.message, 'err')));
$('#btnShot').onclick = () => run($('#btnShot'), async () => toast('انحفظت اللقطة: ' + (await api.call('android:screenshot')), 'ok'));
$('#btnPlay').onclick = () => run($('#btnPlay'), () => api.call('android:playstore'));
$('#btnPush').onclick = () => run($('#btnPush'), async () => {
  const fs = await api.call('pick:files', [{ name: 'كل الملفات', extensions: ['*'] }]);
  for (const f of fs) toast('انرسل إلى ' + (await api.call('android:push', f)), 'ok');
});

$('#btnInstallApk').onclick = async () => {
  const fs = await api.call('pick:files', [{ name: 'تطبيقات أندرويد', extensions: ['apk', 'xapk', 'apks', 'apkm'] }]);
  if (fs.length === 1) previewApk(fs[0]); else for (const f of fs) await installApk(f);
};
$('#droidDrop').onclick = () => $('#btnInstallApk').click();

async function previewApk(f) {
  if (!state.status || !state.status.ready) { toast('نصّب محرك الأندرويد أولاً', 'err'); return; }
  let info = {};
  try { info = await api.call('android:apkInfo', f); } catch (e) { info = { name: f.split(/[\\/]/).pop() }; }
  modal(`
    <div class="preview">${info.icon ? `<img src="${esc(info.icon)}">` : '<div class="app"><div class="ph">A</div></div>'}
      <div><h2 style="margin:0">${esc(info.name)}</h2><div class="small muted ltr">${esc(info.package || '')}</div><div class="small muted">الإصدار ${esc(info.version || '—')}</div></div></div>
    ${info.permissions && info.permissions.length ? `<div class="gap"></div><div class="small muted">الصلاحيات (${info.permissions.length}):</div><div class="perms">${info.permissions.slice(0, 30).map(p => `<span class="chip ltr">${esc(p)}</span>`).join('')}</div>` : ''}
    <div class="gap"></div>
    <div class="row"><button class="btn gold" id="mInstall">تنصيب${state.droid === 'on' ? '' : ' (راح أشغّل الجهاز)'}</button><button class="btn" id="mCancel">إلغاء</button></div>`);
  $('#mCancel').onclick = closeModal;
  $('#mInstall').onclick = async () => { closeModal(); await installApk(f, true); };
}

async function installApk(f, launchAfter) {
  if (state.droid !== 'on') {
    toast('جاي أشغّل جهاز الأندرويد…');
    setDroidState('booting');
    try { await api.call('android:start', {}); setDroidState('on'); } catch (e) { setDroidState('off'); toast(e.message, 'err'); return; }
  }
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = 'جاي أنصّب…'; $('#toasts').appendChild(t);
  try {
    const info = await api.call('android:install', f);
    t.remove();
    toast(`تنصّب ✓ ${info.name || ''}`, 'ok');
    await loadApps();
    if (launchAfter && info.package) api.call('android:launch', info.package).catch(() => {});
  } catch (e) { t.remove(); toast(e.message, 'err'); }
}

async function loadApps() {
  try { state.apps = await api.call('android:apps'); } catch (e) { state.apps = []; }
  renderApps();
}
function renderApps() {
  const q = $('#appSearch').value.trim().toLowerCase();
  const list = state.apps.filter(a => !q || a.name.toLowerCase().includes(q) || a.package.includes(q));
  $('#appsGrid').innerHTML = list.length ? list.map(a => `
    <div class="app" data-pkg="${esc(a.package)}">
      ${a.icon ? `<img src="${esc(a.icon)}">` : `<div class="ph">${esc(a.name[0] || '?')}</div>`}
      <div class="nm">${esc(a.name)}</div><div class="pk">${esc(a.package)}</div>
      <div class="acts"><button data-a="stop">إيقاف</button><button data-a="clear">مسح</button><button class="del" data-a="del">حذف</button></div>
    </div>`).join('') : `<div class="empty" style="grid-column:1/-1">${state.droid === 'on' ? 'ماكو تطبيقات بعد — نصّب أول تطبيق أو افتح متجر Play' : 'شغّل الجهاز حتى تشوف تطبيقاتك'}</div>`;
}
$('#appSearch').oninput = renderApps;
$('#btnRefreshApps').onclick = () => run($('#btnRefreshApps'), loadApps);
$('#appsGrid').onclick = async e => {
  const card = e.target.closest('.app'); if (!card) return;
  const pkg = card.dataset.pkg;
  const act = e.target.dataset.a;
  try {
    if (!act) { await api.call('android:launch', pkg); }
    else if (act === 'stop') { await api.call('android:stopApp', pkg); toast('انوقف', 'ok'); }
    else if (act === 'clear') { if (confirm('تمسح كل بيانات هذا التطبيق؟')) { await api.call('android:clear', pkg); toast('انمسحت البيانات', 'ok'); } }
    else if (act === 'del') { if (confirm('تحذف هذا التطبيق من الجهاز؟')) { await api.call('android:uninstall', pkg); toast('انحذف', 'ok'); loadApps(); } }
  } catch (err) { toast(err.message, 'err'); }
};

// =====================================================
// آيفون
// =====================================================
$('#btnOpenIpa').onclick = async () => {
  const f = await api.call('pick:file', [{ name: 'تطبيقات آيفون', extensions: ['ipa'] }]);
  if (f) inspect(f);
};
$('#iosDrop').onclick = () => $('#btnOpenIpa').click();
$('#btnClearHist').onclick = async () => { await api.call('ios:clearHistory'); loadHistory(); };

async function loadHistory() {
  const h = await api.call('ios:history').catch(() => []);
  $('#homeIosHist').textContent = h.length ? `فحصت ${h.length} تطبيق` : 'ما فحصت شي بعد';
  $('#histList').innerHTML = h.length ? h.map(x => `
    <div class="h" data-f="${esc(x.file)}">${x.icon ? `<img src="${esc(x.icon)}">` : '<div class="ph"></div>'}
      <div style="flex:1;min-width:0"><b>${esc(x.name)}</b> <span class="small muted">${esc(x.version)}</span><div class="small muted ltr" style="text-align:right">${esc(x.bundleId)}</div></div>
      <span class="badge ${esc(x.score)}">${{ ok: 'جاهز', warn: 'تنبيهات', bad: 'مشاكل' }[x.score] || ''}</span></div>`).join('') : '<div class="empty">ماكو ملفات بعد</div>';
  $$('#histList .h').forEach(el => el.onclick = () => inspect(el.dataset.f));
}

async function inspect(f) {
  $('#iosEmpty').style.display = 'none';
  const box = $('#iosReport');
  box.style.display = '';
  box.innerHTML = '<div class="card"><div class="small muted">جاي أفحص الملف…</div><div class="progress indet" style="margin-top:10px"><i></i></div></div>';
  try {
    const r = await api.call('ios:inspect', f);
    state.report = r;
    renderReport(r);
  } catch (e) {
    box.innerHTML = `<div class="verdict bad">${esc(e.message)}</div><div class="gap"></div><button class="btn" id="rBack">رجوع</button>`;
    $('#rBack').onclick = backToIos;
  }
}
function backToIos() { state.report = null; $('#iosReport').style.display = 'none'; $('#iosEmpty').style.display = ''; loadHistory(); }

const ICON_PH = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="#777" stroke-width="1.5"><rect x="4" y="4" width="16" height="16" rx="4"/></svg>';

function renderReport(r) {
  const m = r.macho || {};
  const p = r.provision;
  const verdictTxt = { ok: 'جاهز للتوقيع والتنصيب ✓', warn: 'ممكن ينصب، بس انتبه للتنبيهات', bad: 'فيه مشاكل تمنع التشغيل على الآيفون' }[r.score];
  const ico = r.icon ? `<img class="ic" src="${esc(r.icon)}">` : `<div class="ic" style="display:grid;place-items:center">${ICON_PH}</div>`;
  $('#iosReport').innerHTML = `
    <div class="row between"><button class="btn sm" id="rBack">→ رجوع</button>
      <div class="row"><button class="btn sm" id="rSaveIcon" ${r.icon ? '' : 'disabled'}>حفظ الأيقونة</button><button class="btn sm" id="rReport">حفظ تقرير</button><button class="btn sm" id="rShow">فتح مكان الملف</button></div></div>
    <div class="gap"></div>
    <div class="card">
      <div class="report-head">${ico}
        <div style="min-width:0"><h1>${esc(r.name)}</h1>
          <div class="muted ltr" style="text-align:right">${esc(r.bundleId)}</div>
          <div class="row" style="margin-top:8px">
            <span class="badge">الإصدار ${esc(r.version)} (${esc(r.build)})</span>
            <span class="badge">${esc(r.fileSize)}</span>
            ${r.minOS ? `<span class="badge">iOS ${esc(r.minOS)}+</span>` : ''}
            ${(m.archs || []).map(a => `<span class="badge ltr">${esc(a)}</span>`).join('')}
            ${r.touchhleCandidate ? '<span class="badge ok">مناسب لـ touchHLE</span>' : ''}
          </div></div></div>
      <div class="verdict ${r.score}">${verdictTxt}</div>
    </div>
    <div class="tabs">
      <div class="tab on" data-t="checks">الفحص</div><div class="tab" data-t="preview">معاينة الآيفون</div><div class="tab" data-t="info">المعلومات</div>
      <div class="tab" data-t="perms">الصلاحيات (${r.permissions.length})</div><div class="tab" data-t="sign">التوقيع</div>
      <div class="tab" data-t="parts">المكوّنات</div><div class="tab" data-t="imgs">الصور (${r.images.length})</div>
    </div>
    <div class="tabpane on" id="t-checks"><div class="checks">${r.checks.map(c => `<div class="check ${c.level}"><div class="i">${{ ok: '✓', warn: '!', bad: '✕' }[c.level]}</div><div><b>${esc(c.title)}</b><span>${esc(c.text)}</span></div></div>`).join('')}</div>
      <p class="small muted" style="margin-top:14px">الفحص على أساس iOS ${esc(r.deviceIOS)}. تكدر تغيّرها من الإعدادات حسب موبايلك.</p></div>
    <div class="tabpane" id="t-preview">${renderPhone(r)}</div>
    <div class="tabpane" id="t-info"><div class="kv">
      ${kv('الاسم الظاهر', esc(r.name))}${kv('المعرّف', `<span class="mono">${esc(r.bundleId)}</span>`)}
      ${kv('الإصدار', esc(r.version) + ' — بناء ' + esc(r.build))}${kv('أقل نسخة iOS', esc(r.minOS || '—'))}
      ${kv('مبني على SDK', esc(r.sdk || '—'))}${kv('نسخة Xcode', esc(r.xcode || '—'))}
      ${kv('الأجهزة', esc(r.family.join('، ')))}${kv('الاتجاه', esc(r.orientations.join('، ') || '—'))}
      ${kv('حجم الملف', esc(r.fileSize))}${kv('الحجم بعد التنصيب', '~' + esc(r.installedSize))}
      ${kv('المعالج', esc((m.archs || []).join(' + ') || '—'))}${kv('التشفير', m.encrypted ? '<span class="badge bad">مشفّر</span>' : m.hasEncryptionInfo ? '<span class="badge ok">مفكوك</span>' : '<span class="badge">بدون تشفير</span>')}
      ${kv('روابط التطبيق', r.urlSchemes.length ? r.urlSchemes.map(s => `<span class="chip mono">${esc(s)}://</span>`).join(' ') : '—')}
      ${kv('يشتغل بالخلفية', esc(r.bgModes.join('، ') || 'لا'))}
      ${kv('الملف', `<span class="mono">${esc(r.file)}</span>`)}
    </div></div>
    <div class="tabpane" id="t-perms">${r.permissions.length ? r.permissions.map(x => `<div class="perm"><b>${esc(x.name)}</b><span>${esc(x.reason)}</span></div>`).join('') : '<div class="empty">التطبيق ما يطلب صلاحيات خاصة</div>'}
      ${r.queriesSchemes.length ? `<h3 style="margin-top:18px">تطبيقات يتحقق من وجودها بموبايلك</h3><div class="chips">${r.queriesSchemes.map(s => `<span class="chip mono">${esc(s)}</span>`).join('')}</div>` : ''}</div>
    <div class="tabpane" id="t-sign">${p ? `<div class="kv">
      ${kv('نوع البروفايل', esc(p.type))}${kv('الفريق', esc(p.teamName || '—') + ` <span class="mono">${esc(p.teamId || '')}</span>`)}
      ${kv('اسم البروفايل', esc(p.name || '—'))}${kv('تاريخ الإنشاء', fmtDate(p.created))}
      ${kv('ينتهي', `${fmtDate(p.expires)} ${p.expired ? '<span class="badge bad">منتهي</span>' : `<span class="badge ok">باقي ${p.daysLeft} يوم</span>`}`)}
      ${kv('الأجهزة المسموحة', p.allDevices ? 'كل الأجهزة (Enterprise)' : String(p.devices))}
      ${kv('الإشعارات', esc(p.pushEnv || 'لا'))}
      ${kv('الشهادات', p.certs.map(c => `<div>${esc(c.name)} — ${fmtDate(c.validTo)} ${c.expired ? '<span class="badge bad">منتهية</span>' : ''}</div>`).join('') || '—')}
      ${kv('مميزات خاصة', p.entitlements.length ? `<div class="chips">${p.entitlements.map(e => `<span class="chip mono">${esc(e)}</span>`).join('')}</div>` : '—')}
    </div>` : '<div class="empty">الملف غير موقّع ببروفايل. لازم توقّعه بشهادتك (مثلاً iOS God) قبل التنصيب.</div>'}
      <p class="small muted" style="margin-top:12px">توقيع الكود: ${r.signed ? 'موجود' : 'غير موجود'}</p></div>
    <div class="tabpane" id="t-parts">
      <h3>المكتبات المدمجة (${r.frameworks.length})</h3><div class="chips">${r.frameworks.map(f => `<span class="chip mono">${esc(f)}</span>`).join('') || '<span class="muted">ماكو</span>'}</div>
      <h3 style="margin-top:18px">الإضافات Extensions (${r.plugins.length})</h3><div class="chips">${r.plugins.map(f => `<span class="chip mono">${esc(f)}</span>`).join('') || '<span class="muted">ماكو</span>'}</div>
      <h3 style="margin-top:18px">مكتبات النظام المستخدمة (${(m.frameworks || []).length})</h3><div class="chips">${(m.frameworks || []).map(f => `<span class="chip mono">${esc(f)}</span>`).join('') || '<span class="muted">—</span>'}</div>
      ${r.hasWatch ? '<p class="badge" style="margin-top:14px">يحتوي تطبيق للساعة</p>' : ''}
    </div>
    <div class="tabpane" id="t-imgs">${r.images.length ? `<div class="gallery">${r.images.map(i => `<figure><img src="${esc(i.src)}"><figcaption title="${esc(i.name)}">${esc(i.name.split('/').pop())} · ${i.w}×${i.h}</figcaption></figure>`).join('')}</div>` : '<div class="empty">صور التطبيق محفوظة داخل Assets.car المضغوط</div>'}</div>`;

  $('#rBack').onclick = backToIos;
  $('#rShow').onclick = () => api.call('show:item', r.file);
  $('#rSaveIcon').onclick = async () => { const f = await api.call('ios:saveIcon', r.icon, r.name); if (f) toast('انحفظت الأيقونة', 'ok'); };
  $('#rReport').onclick = async () => { const f = await api.call('ios:saveReport', reportText(r), r.name); if (f) toast('انحفظ التقرير', 'ok'); };
  $$('#iosReport .tab').forEach(t => t.onclick = () => {
    $$('#iosReport .tab').forEach(x => x.classList.toggle('on', x === t));
    $$('#iosReport .tabpane').forEach(x => x.classList.toggle('on', x.id === 't-' + t.dataset.t));
  });
  bindPhone(r);
}
const kv = (k, v) => `<div>${k}</div><div>${v}</div>`;

function renderPhone(r) {
  // أيقونات عامة بدون شعارات حقيقية
  const fillers = [['#34c759', '☏'], ['#0a84ff', '✉'], ['#ff9f0a', '☀'], ['#ff375f', '♪'], ['#5e5ce6', '✎'], ['#64d2ff', '☁'], ['#30d158', '$'], ['#ff453a', '▶'], ['#bf5af2', '★'], ['#8e8e93', '⚙'], ['#ffd60a', '✦']];
  const names = ['هاتف', 'بريد', 'طقس', 'موسيقى', 'ملاحظات', 'سحابة', 'محفظة', 'فيديو', 'مفضلة', 'إعدادات', 'أفكار'];
  const cells = [];
  for (let i = 0; i < 11; i++) {
    if (i === 5) cells.push(`<div class="ic me" id="phoneMe">${r.icon ? `<img class="sq" src="${esc(r.icon)}">` : '<div class="sq" style="background:#333">?</div>'}<span>${esc(r.name)}</span></div>`);
    cells.push(`<div class="ic"><div class="sq" style="background:${fillers[i][0]};color:#fff">${fillers[i][1]}</div><span>${names[i]}</span></div>`);
  }
  const now = new Date();
  return `<div class="phone-wrap">
    <div class="iphone"><div class="scr"><div class="island"></div>
      <div class="sb"><span>${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}</span><span>▮▮▮ ◔</span></div>
      <div class="home">${cells.join('')}</div>
      <div class="dock">${fillers.slice(0, 4).map(f => `<div class="sq" style="background:${f[0]};display:grid;place-items:center;color:#fff;font-size:22px">${f[1]}</div>`).join('')}</div>
      <div class="launch" id="phoneLaunch">${r.icon ? `<img src="${esc(r.icon)}">` : ''}<b style="font-size:18px">${esc(r.name)}</b>
        <span style="font-size:12.5px;opacity:.75;line-height:1.7">${r.touchhleCandidate ? 'هذا التطبيق قديم ويكدر يشتغل فعلياً عن طريق touchHLE' : 'هذي معاينة لشكل التطبيق على الآيفون. التشغيل الفعلي يكون على الآيفون بعد التوقيع.'}</span>
        <button class="btn sm" id="phoneClose" style="margin-top:10px">رجوع للشاشة الرئيسية</button></div>
      <div class="bar"></div></div></div>
    <div style="flex:1;min-width:260px">
      <h2>شكله على موبايلك</h2>
      <p class="muted" style="line-height:1.8">هذا شكل أيقونة واسم التطبيق على الشاشة الرئيسية. اضغط على الأيقونة حتى تشوف حركة الفتح.</p>
      ${r.touchhleCandidate ? '<button class="btn gold" id="phoneRun">تشغيل فعلي بـ touchHLE</button>' : ''}
      <div class="gap"></div>
      <div class="card"><h3>حتى تنصبه على الآيفون</h3><div class="steps small">
        <div>انقل ملف الـ IPA للموبايل (AirDrop أو تليكرام أو كيبل).</div>
        <div>افتحه بتطبيق التوقيع مالتك (iOS God) ووقّعه بشهادتك.</div>
        <div>نصّبه، وإذا طلب "مطوّر غير موثوق" روح: الإعدادات ← عام ← إدارة الجهاز ← وثّق الشهادة.</div>
      </div></div>
    </div></div>`;
}
function bindPhone(r) {
  const me = $('#phoneMe'), L = $('#phoneLaunch');
  if (me) me.onclick = () => L.classList.add('on');
  const c = $('#phoneClose'); if (c) c.onclick = () => L.classList.remove('on');
  const run2 = $('#phoneRun'); if (run2) run2.onclick = () => runTouch(r.file);
}

function reportText(r) {
  const m = r.macho || {}, p = r.provision;
  const L = [];
  L.push('IBRA PHONE — تقرير فحص تطبيق آيفون', '='.repeat(40));
  L.push(`الاسم: ${r.name}`, `المعرّف: ${r.bundleId}`, `الإصدار: ${r.version} (${r.build})`, `أقل iOS: ${r.minOS || '—'}`, `المعالج: ${(m.archs || []).join(', ')}`, `مشفّر: ${m.encrypted ? 'نعم' : 'لا'}`, `الحجم: ${r.fileSize}`);
  L.push('', 'النتيجة:');
  r.checks.forEach(c => L.push(` [${{ ok: '✓', warn: '!', bad: '✕' }[c.level]}] ${c.title} — ${c.text}`));
  if (r.permissions.length) { L.push('', 'الصلاحيات:'); r.permissions.forEach(x => L.push(` - ${x.name}: ${x.reason}`)); }
  if (p) L.push('', 'التوقيع:', ` النوع: ${p.type}`, ` الفريق: ${p.teamName} (${p.teamId})`, ` ينتهي: ${p.expires}`);
  L.push('', 'برمجة وتطوير ابراهيم الخزرجي — https://ibraprogram.netlify.app/');
  return L.join('\r\n');
}

// =====================================================
// الكلاسيك (touchHLE)
// =====================================================
async function refreshTouch() {
  const s = await api.call('touch:status').catch(() => null);
  if (!s) return;
  $('#touchState').textContent = s.installed ? `منصّب ✓ ${s.version || ''}` : 'غير منصّب — حجمه صغير (أقل من 50 MB)';
  $('#btnTouchPicker').disabled = !s.installed;
}
api.on('touch:progress', p => {
  $('#touchProg').style.display = '';
  $('#touchProgTxt').textContent = p.text || '';
  if (p.pct != null) $('#touchProgBar').style.width = p.pct + '%';
});
$('#btnTouchInstall').onclick = () => run($('#btnTouchInstall'), async () => {
  await api.call('touch:install');
  toast('touchHLE جاهز ✓', 'ok');
  $('#touchProg').style.display = 'none';
  refreshTouch();
});
$('#btnTouchPicker').onclick = () => run(null, () => api.call('touch:picker'));
async function runTouch(f) {
  const s = await api.call('touch:status');
  if (!s.installed) { toast('جاي أنصّب touchHLE أولاً…'); go('classic'); await api.call('touch:install'); refreshTouch(); }
  await api.call('touch:run', f, { iPad: $('#touchIpad').checked });
  toast('انفتحت اللعبة بنافذة touchHLE', 'ok');
}
$('#btnTouchRun').onclick = async () => {
  const f = await api.call('pick:file', [{ name: 'IPA', extensions: ['ipa'] }]);
  if (f) run($('#btnTouchRun'), () => runTouch(f));
};
$('#btnTouchAdd').onclick = async () => {
  const f = await api.call('pick:file', [{ name: 'IPA', extensions: ['ipa'] }]);
  if (f) run($('#btnTouchAdd'), async () => { await api.call('touch:add', f); toast('انضافت للمكتبة', 'ok'); });
};

// =====================================================
// الإعدادات
// =====================================================
async function loadSettings() {
  const s = await api.call('settings:get');
  state.settings = s;
  const st = await api.call('android:status').catch(() => ({ presets: {} }));
  $('#sPreset').innerHTML = Object.entries(st.presets || {}).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
  $('#sPreset').value = s.preset; $('#sRam').value = String(s.ram); $('#sStorage').value = String(s.storageGB); $('#sCores').value = String(s.cores);
  $('#sIOS').value = s.deviceIOS; $('#sNotify').checked = !!s.notify;
  const info = await api.call('app:info');
  $('#dataPath').textContent = info.data;
  $('#aboutVer').textContent = 'الإصدار ' + info.version;
  info.logs.forEach(addLog);
}
$('#btnSaveAvd').onclick = () => run($('#btnSaveAvd'), async () => {
  await api.call('android:createAvd', { preset: $('#sPreset').value, ram: +$('#sRam').value, storageGB: +$('#sStorage').value, cores: +$('#sCores').value });
  toast('انحفظت إعدادات الجهاز ✓', 'ok');
});
$('#btnWipe').onclick = () => { if (confirm('راح تنحذف كل التطبيقات والبيانات من جهاز الأندرويد. متأكد؟')) run($('#btnWipe'), async () => { await api.call('android:wipe'); setDroidState('off'); toast('انصفّر الجهاز', 'ok'); }); };
$('#btnSaveIos').onclick = () => run($('#btnSaveIos'), async () => {
  const v = $('#sIOS').value.trim();
  if (!/^\d+(\.\d+){0,2}$/.test(v)) throw new Error('اكتب النسخة مثل 17.4');
  await api.call('settings:set', { deviceIOS: v }); toast('انحفظ ✓', 'ok');
});
$('#sNotify').onchange = () => api.call('settings:set', { notify: $('#sNotify').checked });
$('#btnOpenData').onclick = () => api.call('open:path', $('#dataPath').textContent);

// ===== البداية =====
loadSettings();
refreshAndroid();
loadHistory();
