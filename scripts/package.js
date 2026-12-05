'use strict';
/**
 * 交付包构建器（零依赖，确定性输出）。
 *
 * 背景：此前用 PowerShell 的 ZipFile 手工打包，两个坑——中文文件名在 .sha256 里被写成 ???，
 * 且每次构建的条目时间戳不同导致哈希漂移，无法校验「交付包是否就是仓库这一版」。
 * 这里改为纯 Node 实现：固定 1980-01-01 之后的一个时间戳、按路径排序、UTF-8 文件名，
 * 同一份仓库内容重复构建得到完全相同的字节与 SHA256。
 *
 * 用法：
 *   node scripts/package.js                       # 打包到桌面「比赛/第二版」默认路径
 *   node scripts/package.js --out D:\\tmp\\x.zip    # 指定输出
 *   node scripts/package.js --check D:\\tmp\\x.zip  # 只校验已有包：比对条目哈希与仓库是否一致
 *
 * 只打包白名单内的内容；node_modules / runtime / reports / .env / .alipay-sandbox.json /
 * .memsearch / 临时文件一律排除（凭据与本机记忆不得进交付包）。
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var crypto = require('crypto');

var ROOT = process.cwd();
var DEFAULT_OUT = 'C:\\Users\\Lenovo\\Desktop\\比赛\\第二版\\专业就业地图_完整交付包.zip';

var INCLUDE_FILES = [
  'package.json', 'package-lock.json', 'README.md', '.env.example', '.gitignore',
  'Dockerfile', '.dockerignore', 'Procfile', 'railway.json',
  '专业就业地图_完整交付报告.md'
];
var INCLUDE_DIRS = ['data', 'deploy', 'docs', 'scripts', 'server', 'tests', 'web'];
var EXCLUDE_RE = /(^|\/)(node_modules|runtime|reports|\.memsearch|\.git)(\/|$)|(^|\/)\.env($|\.)|(^|\/)\.alipay-sandbox\.json$|(^|\/)\.tmp|\.bak$|\.zip$|\.DS_Store$/;

function argOf(flag) {
  var i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : null;
}

function walk(abs, rel, out) {
  var st = fs.statSync(abs);
  if (st.isDirectory()) {
    fs.readdirSync(abs).sort().forEach(function (name) {
      var r = rel ? rel + '/' + name : name;
      if (EXCLUDE_RE.test(r)) return;
      walk(path.join(abs, name), r, out);
    });
    return;
  }
  if (!st.isFile()) return;
  out.push({ rel: rel, abs: abs, size: st.size });
}

function collect() {
  var out = [];
  INCLUDE_FILES.forEach(function (f) {
    var abs = path.join(ROOT, f);
    if (fs.existsSync(abs)) out.push({ rel: f, abs: abs, size: fs.statSync(abs).size });
  });
  INCLUDE_DIRS.forEach(function (d) {
    var abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) walk(abs, d, out);
  });
  out.sort(function (a, b) { return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
  return out;
}

var CRC_TABLE = (function () {
  var t = new Int32Array(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  var c = -1;
  for (var i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// 固定时间戳（本地时区无关）：1980-01-01 之后，避免每次构建哈希漂移
var DOS_TIME = 0;
var DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 3;

function buildZip(files) {
  var chunks = [];
  var central = [];
  var offset = 0;
  files.forEach(function (f) {
    var data = fs.readFileSync(f.abs);
    var crc = crc32(data);
    var deflated = zlib.deflateRawSync(data, { level: 9 });
    var useDeflate = deflated.length < data.length;
    var payload = useDeflate ? deflated : data;
    var method = useDeflate ? 8 : 0;
    var nameBuf = Buffer.from(f.rel, 'utf8');

    var local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, payload);

    var cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(DOS_TIME, 12);
    cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(payload.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    f.crc = crc;
    f.sha256 = crypto.createHash('sha256').update(data).digest('hex');
    offset += local.length + nameBuf.length + payload.length;
  });

  var centralBuf = Buffer.concat(central);
  var eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat(chunks.concat([centralBuf, eocd]));
}

function writeSidecars(outPath, files, zipBuf, manifest) {
  var hex = crypto.createHash('sha256').update(zipBuf).digest('hex');
  var base = path.basename(outPath);
  // 关键：UTF-8 写入（此前用 ASCII 落盘把中文名写成了 ?????）
  fs.writeFileSync(outPath + '.sha256', hex + '  ' + base + '\n', 'utf8');
  fs.writeFileSync(outPath + '.manifest.json', JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return hex;
}

// 只校验已有包：用旁路 manifest 与当前仓库逐文件比对（不依赖外部工具解压）
function check(pkgPath) {
  var mfPath = pkgPath + '.manifest.json';
  if (!fs.existsSync(mfPath)) { console.error('CHECK: 找不到 ' + mfPath); process.exitCode = 1; return; }
  var mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  var expected = new Map(mf.files.map(function (f) { return [f.path, f.sha256]; }));
  var now = collect();
  var problems = [];
  now.forEach(function (f) {
    var sha = crypto.createHash('sha256').update(fs.readFileSync(f.abs)).digest('hex');
    if (!expected.has(f.rel)) problems.push('仅在仓库：' + f.rel);
    else if (expected.get(f.rel) !== sha) problems.push('内容不同：' + f.rel);
    else expected.delete(f.rel);
  });
  expected.forEach(function (_, k) { problems.push('仅在包内：' + k); });
  var zipSha = crypto.createHash('sha256').update(fs.readFileSync(pkgPath)).digest('hex');
  console.log('CHECK: ' + (problems.length ? 'DIFFERENT' : 'IDENTICAL'));
  console.log('  zip      = ' + pkgPath);
  console.log('  bytes    = ' + fs.statSync(pkgPath).size);
  console.log('  sha256   = ' + zipSha);
  console.log('  entries  = ' + mf.entries + ' (manifest) / ' + now.length + ' (repo)');
  problems.slice(0, 20).forEach(function (s) { console.log('  - ' + s); });
  if (problems.length) process.exitCode = 1;
}

function main() {
  var checkPath = argOf('--check');
  if (checkPath) { check(checkPath); return; }
  var outPath = argOf('--out') || DEFAULT_OUT;
  var files = collect();
  var pkgText = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, '');
  var ctx = JSON.parse(pkgText);
  var manifest = {
    name: ctx.name,
    version: ctx.version,
    builtAtUtc: new Date().toISOString(),
    entries: files.length,
    note: '逐文件 sha256 见 files[]；zip 本身哈希见同名 .sha256 文件',
    files: files.map(function (f) { return { path: f.rel, bytes: f.size, sha256: crypto.createHash('sha256').update(fs.readFileSync(f.abs)).digest('hex') }; })
  };
  var zipBuf = buildZip(files);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zipBuf);
  var hex = writeSidecars(outPath, files, zipBuf, manifest);
  console.log('PACKAGE: OK');
  console.log('  out      = ' + outPath);
  console.log('  entries  = ' + files.length);
  console.log('  bytes    = ' + zipBuf.length);
  console.log('  sha256   = ' + hex);
  console.log('  version  = ' + ctx.version);
}

main();
