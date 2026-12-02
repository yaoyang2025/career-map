'use strict';
/**
 * 上线前自检（零依赖，只读）：
 *   node scripts/preflight.js            # 用当前进程环境变量 + 项目根 .env 检查
 *   node scripts/preflight.js --strict   # 把 WARN 也算失败
 *
 * 只做静态校验：不发起任何支付宝请求、不下单、不改文件（除 runtime/ 下临时探针）。
 * 退出码：0 = 可以上线；1 = 有 FAIL（或 --strict 下有 WARN）。
 * 私钥/公钥内容绝不打印，只打印是否能被 Node 解析、位数、格式是否正确。
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var net = require('net');

var ROOT = path.join(__dirname, '..');
var STRICT = process.argv.indexOf('--strict') >= 0;
var results = [];

function add(level, id, label, detail) {
  results.push({ level: level, id: id, label: label, detail: detail || '' });
}

/** 解析 .env（KEY=VALUE、# 注释、可选引号、可选 export 前缀）；不覆盖已有进程环境变量。 */
/** --env <path> 可指定其他 env 文件（例如先在临时目录演练 .env.production，不碰项目根 .env）。 */
function envFileArg() {
  var i = process.argv.indexOf('--env');
  if (i > 0 && process.argv[i + 1]) return path.resolve(process.cwd(), process.argv[i + 1]);
  return path.join(ROOT, '.env');
}

function loadDotEnv() {
  var file = envFileArg();
  if (!fs.existsSync(file)) return { found: false, keys: [], file: file };
  var keys = [];
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(function (line) {
    var t = line.trim();
    if (!t || t.charAt(0) === '#') return;
    t = t.replace(/^export\s+/, '');
    var eq = t.indexOf('=');
    if (eq <= 0) return;
    var k = t.slice(0, eq).trim();
    var v = t.slice(eq + 1).trim();
    if ((v.charAt(0) === '"' && v.slice(-1) === '"') || (v.charAt(0) === "'" && v.slice(-1) === "'")) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
    keys.push(k);
  });
  return { found: true, keys: keys, file: file };
}

function pem(label, body) { return '-----BEGIN ' + label + '-----\n' + body + '\n-----END ' + label + '-----\n'; }
function chunk(b64) { return (String(b64 || '').replace(/\s+/g, '').match(/.{1,64}/g) || []).join('\n'); }

function checkNode() {
  var major = Number(process.versions.node.split('.')[0]);
  if (major >= 18) add('PASS', 'node', 'Node.js 版本', process.versions.node);
  else add('FAIL', 'node', 'Node.js 版本', process.versions.node + ' 低于 engines 要求的 >=18');
}

function checkDeps() {
  try { require.resolve('alipay-sdk'); add('PASS', 'deps', 'alipay-sdk 依赖', '已安装'); }
  catch (e) { add('FAIL', 'deps', 'alipay-sdk 依赖', '未安装：在项目根执行 npm install --omit=dev'); }
}

function checkData() {
  var need = ['data/career_graph.json', 'data/majors.json', 'data/occupations.json', 'data/region_enterprises.csv', 'data/sources.json'];
  var bad = need.filter(function (p) { return !fs.existsSync(path.join(ROOT, p)); });
  if (bad.length) add('FAIL', 'data', '数据文件', '缺失：' + bad.join(', '));
  else add('PASS', 'data', '数据文件', '5/5 存在');
}

function checkWritable() {
  var bad = [];
  ['runtime', 'reports'].forEach(function (d) {
    var dir = path.join(ROOT, d);
    try {
      fs.mkdirSync(dir, { recursive: true });
      var probe = path.join(dir, '.preflight-probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
    } catch (e) { bad.push(d + '（' + e.code + '）'); }
  });
  if (bad.length) add('FAIL', 'writable', '运行时目录可写', '不可写：' + bad.join(', ') + '；请 chown 给运行用户');
  else add('PASS', 'writable', '运行时目录可写', 'runtime/ 与 reports/ 可写');
}

/** 读取 DER 第一层/第二层 tag，用于区分 PKCS#1 与 PKCS#8（Node 的 label 不校验，必须看结构）。 */
function tlvShape(b64) {
  var b = Buffer.from(String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (b.length < 8 || b[0] !== 0x30) return null;
  function read(i) {
    if (i + 1 >= b.length) return null;
    var tag = b[i], l = b[i + 1], j = i + 2;
    if (l & 0x80) {
      var n = l & 0x7f;
      l = 0;
      for (var k = 0; k < n; k++) l = (l << 8) | b[i + 2 + k];
      j = i + 2 + n;
    }
    return { tag: tag, len: l, start: j, end: j + l };
  }
  var outer = read(0);
  if (!outer || outer.end > b.length) return null;
  var first = read(outer.start);
  if (!first) return null;
  var second = read(first.end);
  return { first: first.tag, second: second ? second.tag : null };
}

function checkKeys() {
  var priv = String(process.env.ALIPAY_APP_PRIVATE_KEY || '').trim();
  var pub = String(process.env.ALIPAY_PUBLIC_KEY || '').trim();
  if (!priv) { add('FAIL', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY', '未配置'); }
  else if (/BEGIN [A-Z ]*PRIVATE KEY/.test(priv)) {
    add('FAIL', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY', '含 PEM 头尾与换行；环境变量里请放单行 base64 主体（可用 scripts/make-prod-env.js 生成）');
  } else {
    var shape = tlvShape(priv);
    var k1 = null;
    try { k1 = crypto.createPrivateKey(pem('RSA PRIVATE KEY', chunk(priv))); } catch (e) { k1 = null; }
    if (!k1) { try { k1 = crypto.createPrivateKey(pem('PRIVATE KEY', chunk(priv))); } catch (e2) { k1 = null; } }
    var bits = k1 && k1.asymmetricKeyDetails && k1.asymmetricKeyDetails.modulusLength;
    if (!shape || !k1) {
      add('FAIL', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY', '无法解析为 RSA 私钥（检查是否被截断、是否混入空格/换行/引号）');
    } else if (shape.first === 0x02 && shape.second === 0x30) {
      add(bits && bits !== 2048 ? 'WARN' : 'PASS', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY',
        'PKCS#8' + (bits ? '，' + bits + ' 位' : '') + '（网关按 DER 结构自动设 SDK keyType=PKCS8，可直接用）');
    } else if (shape.first === 0x02 && shape.second === 0x02) {
      add(bits && bits !== 2048 ? 'WARN' : 'PASS', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY',
        'PKCS#1' + (bits ? '，' + bits + ' 位' : '') + (bits && bits !== 2048 ? '（RSA2 要求 2048 位）' : ''));
    } else {
      add('WARN', 'privkey', '应用私钥 ALIPAY_APP_PRIVATE_KEY', '结构非标准 PKCS#1，但 Node 能解析；上线前用一笔真实小额支付验证签名');
    }
  }
  if (!pub) { add('FAIL', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', '未配置'); return; }
  if (/BEGIN [A-Z ]*PUBLIC KEY/.test(pub)) { add('FAIL', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', '含 PEM 头尾与换行；环境变量里请放单行 base64 主体（可用 scripts/make-prod-env.js 生成）'); return; }
  var pshape = tlvShape(pub);
  var kp = null, label = 'PUBLIC KEY';
  try { kp = crypto.createPublicKey(pem('PUBLIC KEY', chunk(pub))); } catch (e1) { kp = null; }
  if (!kp && pshape && pshape.first === 0x02) {
    try { kp = crypto.createPublicKey(pem('RSA PUBLIC KEY', chunk(pub))); label = 'RSA PUBLIC KEY'; } catch (e2) { kp = null; }
  }
  if (!kp) {
    add('FAIL', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', '无法解析（常见原因：误填成「应用公钥」，应为控制台里的「支付宝公钥」）');
    return;
  }
  var len = kp.asymmetricKeyDetails && kp.asymmetricKeyDetails.modulusLength;
  if (String(kp.asymmetricKeyType) !== 'rsa') add('FAIL', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', '不是 RSA 公钥（当前类型：' + kp.asymmetricKeyType + '）');
  else if (len && len !== 2048) add('WARN', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', len + ' 位；RSA2 官方要求 2048 位');
  else add('PASS', 'pubkey', '支付宝公钥 ALIPAY_PUBLIC_KEY', '可解析，' + (len || 2048) + ' 位 RSA（' + label + '）');
}

function probePort(port) {
  return new Promise(function (resolve) {
    var s = net.connect({ host: '127.0.0.1', port: port });
    s.setTimeout(600, function () { s.destroy(); resolve('timeout'); });
    s.on('connect', function () { s.destroy(); resolve('busy'); });
    s.on('error', function () { resolve('free'); });
  });
}

async function main() {
  var dot = loadDotEnv();
  add(dot.found ? 'PASS' : 'WARN', 'dotenv', '.env 文件',
    dot.found ? '已读取 ' + dot.keys.length + ' 个键（不打印值）：' + path.relative(ROOT, dot.file) : '未找到 .env；server.js 不自动加载 .env，请用 systemd EnvironmentFile 或 docker --env-file 注入');

  checkNode();
  checkDeps();
  checkData();
  checkWritable();
  checkKeys();

  var implPath = path.join(ROOT, 'server', 'alipay_gateway_impl.js');
  var summary = null, ready = false;
  if (!fs.existsSync(implPath)) {
    add('FAIL', 'impl', '网关实现文件', '缺少 server/alipay_gateway_impl.js → 收款入口会返回 503 NOT_CONFIGURED');
  } else {
    try {
      var impl = require(implPath);
      ready = impl.isReady() === true;
      summary = impl.configSummary();
      add(ready ? 'PASS' : 'FAIL', 'gateway', '收款通道 isReady()', ready ? '就绪' : '未就绪：缺 ' + ((summary && summary.missing) || []).join(', '));
      if (summary) {
        add(summary.missing && summary.missing.length ? 'FAIL' : 'PASS', 'gateway-missing', '凭据完整性', (summary.missing && summary.missing.length) ? '缺：' + summary.missing.join(', ') : '齐备（来源：' + summary.credentialSource + '）');
        add(/沙箱|sandbox/.test(String(summary.gateway)) ? 'WARN' : 'PASS', 'gateway-url', '网关地址', summary.gateway + (summary.gateway.indexOf('sandbox') >= 0 ? '（沙箱网关：不能用于真实收款）' : ''));
        add('INFO', 'cred-source', '凭据来源', String(summary.credentialSource));
      }
    } catch (e) {
      add('FAIL', 'impl', '网关实现加载', '加载失败：' + e.message);
    }
  }

  var appId = String(process.env.ALIPAY_APP_ID || '').trim();
  if (!appId) add('FAIL', 'appid', 'ALIPAY_APP_ID', '未配置');
  else if (!/^\d{8,24}$/.test(appId)) add('FAIL', 'appid', 'ALIPAY_APP_ID', '格式可疑（应为控制台里的纯数字 AppId，当前长度 ' + appId.length + '）');
  else add('PASS', 'appid', 'ALIPAY_APP_ID', appId.slice(0, 4) + '****' + appId.slice(-2));

  var seller = String(process.env.ALIPAY_SELLER_ID || '').trim();
  var sellerMail = String(process.env.ALIPAY_SELLER_EMAIL || '').trim();
  if (!seller && !sellerMail) add('FAIL', 'seller', '商家归属', 'ALIPAY_SELLER_ID 与 ALIPAY_SELLER_EMAIL 至少填一项（用于核对通知归属，防止他单串号）');
  else add('PASS', 'seller', '商家归属', seller ? 'SELLER_ID 已配置' : 'SELLER_EMAIL 已配置');

  var base = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  var baseOk = false;
  if (!base) add('FAIL', 'base', 'PUBLIC_BASE_URL', '未配置；return_url 会退回 http://localhost:8080/return，用户付款后回不到你的站点');
  else if (!/^https:\/\//.test(base)) add('FAIL', 'base', 'PUBLIC_BASE_URL', '必须是 https://（当前：' + base + '）');
  else if (/localhost|127\.0\.0\.1|example\.|示例|your-domain/i.test(base)) add('FAIL', 'base', 'PUBLIC_BASE_URL', '仍是本地/示例地址：' + base);
  else { baseOk = true; add('PASS', 'base', 'PUBLIC_BASE_URL', base); }

  var notify = String(process.env.ALIPAY_NOTIFY_URL || '').trim();
  if (!notify) add('WARN', 'notify', 'ALIPAY_NOTIFY_URL', '未配置：下单不带 notify_url，只能靠主动查单（用户付款后需手动刷新/回跳才解锁，体验差）');
  else if (!/^https:\/\//.test(notify)) add('FAIL', 'notify', 'ALIPAY_NOTIFY_URL', '必须是 https://');
  else if (!/\/api\/pay\/notify$/.test(notify)) add('WARN', 'notify', 'ALIPAY_NOTIFY_URL', '建议指向本站 /api/pay/notify（当前 ' + notify + '）');
  else add('PASS', 'notify', 'ALIPAY_NOTIFY_URL', notify);

  var ret = String(process.env.ALIPAY_RETURN_URL || '').trim();
  if (ret) {
    if (!/^https:\/\//.test(ret)) add('FAIL', 'return', 'ALIPAY_RETURN_URL', '必须是 https://');
    else if (!/\/return$/.test(ret)) add('WARN', 'return', 'ALIPAY_RETURN_URL', '本站回跳页是 /return（当前 ' + ret + '）');
    else add('PASS', 'return', 'ALIPAY_RETURN_URL', ret);
  } else if (base) {
    add(baseOk ? 'PASS' : 'FAIL', 'return', 'ALIPAY_RETURN_URL', '未单独配置，将由 PUBLIC_BASE_URL 合成 ' + base + '/return' + (baseOk ? '' : '（PUBLIC_BASE_URL 本身不合规，见上一条）'));
  }

  if (fs.existsSync(path.join(ROOT, '.alipay-sandbox.json'))) {
    add('WARN', 'sandbox-file', '沙箱配置文件', '项目根存在 .alipay-sandbox.json；线上机器若误装沙箱文件会与线上凭据混淆，部署产物不要带它');
  }

  var port = Number(process.env.PORT || 8080);
  if (!port || isNaN(port)) add('FAIL', 'port', 'PORT', '非法：' + process.env.PORT);
  else {
    var st = await probePort(port);
    if (st === 'busy') add('WARN', 'port', 'PORT', port + ' 已被占用（若本机已有实例在跑可忽略；否则先停掉旧进程）');
    else add('PASS', 'port', 'PORT', String(port) + '（本机空闲）');
  }

  var fails = results.filter(function (r) { return r.level === 'FAIL'; });
  var warns = results.filter(function (r) { return r.level === 'WARN'; });

  console.log('PAYATHON 2026 · 专业就业地图 · 上线前自检');
  console.log('工作目录：' + ROOT);
  console.log('');
  results.forEach(function (r) {
    var tag = r.level === 'PASS' ? 'PASS' : r.level === 'FAIL' ? 'FAIL' : r.level === 'WARN' ? 'WARN' : 'INFO';
    console.log('[' + tag + '] ' + r.label + (r.detail ? ' → ' + r.detail : ''));
  });
  console.log('');
  console.log('PREFLIGHT: ' + (fails.length ? 'NOT READY' : 'READY') + ' · ' + (results.length - fails.length - warns.length) + ' pass, ' + warns.length + ' warn, ' + fails.length + ' fail');
  if (fails.length) {
    console.log('先修完上面 FAIL 项，再对外宣布可付款；未修完时 /api/order/create 会一直返回 503，页面不会假装收款。');
  }
  if (/sandbox/.test(String(process.env.ALIPAY_GATEWAY_URL || (summary && summary.gateway) || ''))) {
    console.log('提示：当前是沙箱网关。沙箱可以有 .alipay-sandbox.json，但上线必须改用环境变量注入生产凭据（同目录残留沙箱文件会被 WARN 拦下）。');
  }
  process.exit(fails.length || (STRICT && warns.length) ? 1 : 0);
}

main().catch(function (e) { console.error('PREFLIGHT 异常：' + e.message); process.exit(1); });
