// تنزيل الملفات مع التقدّم والاستئناف إذا انقطع النت
'use strict';
const fs = require('fs');
const https = require('https');
const http = require('http');

const UA = 'IBRA-PHONE/1.0 (+https://ibraprogram.netlify.app/)';

function request(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': UA, ...headers } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects > 8) return reject(new Error('تحويلات كثيرة'));
        return resolve(request(new URL(res.headers.location, url).toString(), headers, redirects + 1));
      }
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('انتهت مهلة الاتصال')));
  });
}

async function fetchText(url, headers) {
  const res = await request(url, headers);
  if (res.statusCode !== 200) { res.resume(); throw new Error(`HTTP ${res.statusCode} — ${url}`); }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url, { Accept: 'application/vnd.github+json' }));
}

async function download(url, dest, onProgress = () => {}, attempt = 0) {
  const part = dest + '.part';
  let start = 0;
  try { start = fs.statSync(part).size; } catch (_) { }
  const res = await request(url, start ? { Range: `bytes=${start}-` } : {});
  if (res.statusCode === 416) { res.resume(); fs.renameSync(part, dest); return dest; }
  if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); throw new Error(`فشل التنزيل HTTP ${res.statusCode}`); }
  if (res.statusCode === 200) start = 0;
  const total = start + parseInt(res.headers['content-length'] || '0', 10);
  let got = start;
  const out = fs.createWriteStream(part, { flags: start ? 'a' : 'w' });
  let last = 0;
  try {
    await new Promise((resolve, reject) => {
      res.on('data', c => {
        got += c.length;
        const now = Date.now();
        if (now - last > 250) { last = now; onProgress(got, total); }
      });
      res.on('error', reject);
      out.on('error', reject);
      out.on('finish', resolve);
      res.pipe(out);
    });
  } catch (e) {
    if (attempt < 5) {
      await new Promise(r => setTimeout(r, 2000));
      return download(url, dest, onProgress, attempt + 1); // يكمل من وين وقف
    }
    throw e;
  }
  if (total && got < total) {
    if (attempt < 5) return download(url, dest, onProgress, attempt + 1);
    throw new Error('التنزيل انقطع');
  }
  onProgress(got, total);
  fs.renameSync(part, dest);
  return dest;
}

module.exports = { download, fetchText, fetchJson };
