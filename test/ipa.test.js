// اختبار فاحص IPA على ملف مصنوع: صورة CgBI حقيقية + Mach-O + بروفايل
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const AdmZip = require('adm-zip');
const plist = require('plist');
const { inspectIpa } = require('../lib/ipa');
const { normalizePng, isCgBI } = require('../lib/cgbi');

function crc32(b){let c=~0;for(const x of b){c^=x;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1}return (~c)>>>0}
function chunk(t,d){const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td));return Buffer.concat([l,td,c])}
const SIG=Buffer.from([137,80,78,71,13,10,26,10]);
function makeCgBI(w,h){ // pixel: R=200 G=100 B=50 A=128 (premultiplied, BGRA)
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=6;
  const raw=Buffer.alloc(h*(w*4+1));
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const o=y*(w*4+1)+1+x*4;raw[o]=Math.round(50*128/255);raw[o+1]=Math.round(100*128/255);raw[o+2]=Math.round(200*128/255);raw[o+3]=128}
  return Buffer.concat([SIG,chunk('CgBI',Buffer.from([0x50,0,0x20,6])),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateRawSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
function makeMachO(cryptid){
  const cmds=[];
  const enc=Buffer.alloc(24);enc.writeUInt32LE(0x2c);enc.writeUInt32LE(24,4);enc.writeUInt32LE(cryptid,16);cmds.push(enc);
  const name=Buffer.from('/System/Library/Frameworks/UIKit.framework/UIKit\0');const dl=Buffer.alloc(24+name.length+(8-(24+name.length)%8)%8);dl.writeUInt32LE(0xc);dl.writeUInt32LE(dl.length,4);dl.writeUInt32LE(24,8);name.copy(dl,24);cmds.push(dl);
  const bv=Buffer.alloc(24);bv.writeUInt32LE(0x32);bv.writeUInt32LE(24,4);bv.writeUInt32LE(2,8);bv.writeUInt32LE((15<<16)|(0<<8),12);cmds.push(bv);
  const body=Buffer.concat(cmds);const h=Buffer.alloc(32);h.writeUInt32LE(0xfeedfacf);h.writeUInt32LE(0x0100000c,4);h.writeUInt32LE(0,8);h.writeUInt32LE(2,12);h.writeUInt32LE(cmds.length,16);h.writeUInt32LE(body.length,20);
  return Buffer.concat([h,body,Buffer.alloc(64)]);
}
function makeIpa(cryptid){
  const z=new AdmZip();const r='Payload/Test.app/';
  z.addFile(r+'Info.plist',Buffer.from(plist.build({CFBundleDisplayName:'تجربة',CFBundleIdentifier:'com.ibra.test',CFBundleShortVersionString:'1.2',CFBundleVersion:'7',CFBundleExecutable:'Test',MinimumOSVersion:'15.0',UIDeviceFamily:[1,2],NSCameraUsageDescription:'لتصوير الوشم',CFBundleIcons:{CFBundlePrimaryIcon:{CFBundleIconFiles:['AppIcon60x60']}}})));
  z.addFile(r+'Test',makeMachO(cryptid));
  z.addFile(r+'AppIcon60x60@2x.png',makeCgBI(120,120));
  const exp=new Date(Date.now()+30*86400000);
  const prov='junk<?xml version="1.0"?>'+plist.build({Name:'P',TeamName:'Ibra',TeamIdentifier:['ABC'],ExpirationDate:exp,ProvisionedDevices:['x'],Entitlements:{'get-task-allow':false}}).replace(/^<\?xml[^>]*>/,'')+'junk';
  z.addFile(r+'embedded.mobileprovision',Buffer.from(prov));
  const f=path.join(os.tmpdir(),'t'+cryptid+'.ipa');z.writeZip(f);return f;
}

const cg=makeCgBI(4,4); assert(isCgBI(cg));
const n=normalizePng(cg); assert(!isCgBI(n));
const px=zlib.inflateSync(n.subarray(8+25+8, n.length-12-4)); // after IHDR chunk header
console.log('pixel RGBA', [...px.subarray(1,5)]);
assert(Math.abs(px[1]-200)<=3 && Math.abs(px[3]-50)<=3 && px[4]===128);

const r=inspectIpa(makeIpa(0),{deviceIOS:'17.0'});
assert.equal(r.name,'تجربة'); assert.equal(r.bundleId,'com.ibra.test');
assert.deepEqual(r.macho.archs,['arm64']); assert.equal(r.macho.encrypted,false);
assert.deepEqual(r.macho.frameworks,['UIKit']); assert(r.icon && r.icon.startsWith('data:image/png'));
assert.equal(r.provision.type,'Ad Hoc'); assert(r.provision.daysLeft>=29);
assert.equal(r.permissions[0].name,'الكاميرا'); assert.equal(r.score,'ok');
const r2=inspectIpa(makeIpa(1),{deviceIOS:'14.0'});
assert.equal(r2.macho.encrypted,true); assert.equal(r2.score,'bad');
assert(r2.checks.some(c=>c.title.includes('iOS 15.0')));
console.log('checks:', r2.checks.map(c=>c.level+':'+c.title).join(' | '));
console.log('ALL IPA TESTS PASSED');
