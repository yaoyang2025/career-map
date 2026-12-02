'use strict';
/**
 * 生产环境变量生成器（零依赖）：
 *   node scripts/make-prod-env.js --app-id 2021007129688064 \\
 *     --private-key D:\\keys\\app_private_key.pem \\
 *     --alipay-public-key "%USERPROFILE%\\.config\\2021007129688064-alipayPublicKey.keytext" \\
 *     --seller-id 2088042238933691 --base-url https://map.example.com
 *
 * 为什么需要它：.env / 环境变量里不能放带换行的 PEM，而开放平台下载的私钥是 PEM 或带换行的 base64。
 * 本脚本把两份密钥都规整成「单行 base64 主体」，并按项目网关的实际用法校验格式；
 * 同时区分 PKCS#1 与 PKCS#8（网关会按 DER 结构自动设 SDK keyType）。
 *
 * 输出：默认写 .env.production（POSIX 下 chmod 600）；绝不打印密钥内容。
 * 校验：node scripts/preflight.js --env .env.production
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

function arg(name, fallback) {
  var i = process.argv.indexOf('--' + name);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback || '';
}

function die(msg, code) {
  console.error('生成失败：' + msg);
  process.exit(code == null ? 1 : code);
}

/** 去掉 PEM 头尾与所有空白，只留 base64 主体。 */
function bodyOf(text) {
  return String(text || '')
    .replace(/-----(BEGIN|END)[^-]+-----/g, '')
    .replace(/\s+/g, '');
}

function pem(label, body) {
  var lines = (String(body).match(/.{1,64}/g) || []).join('\n');
  return '-----BEGIN ' + label + '-----\n' + lines + '\n-----END ' + label + '-----\n';
}

/** DER 前两层 tag：PKCS#1 私钥 (INTEGER, INTEGER)，PKCS#8 私钥 (INTEGER, SEQUENCE)。 */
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
  var f = read(outer.start);
  var s = f ? read(f.end) : null;
  return { first: f ? f.tag : null, second: s ? s.tag : null };
}

function readFileOrDie(p, label) {
  if (!p) die('缺少 ' + label);
  if (!fs.existsSync(p)) die(label + ' 文件不存在：' + p);
  var text = fs.readFileSync(p, 'utf8');
  if (!text.trim()) die(label + ' 文件为空：' + p);
  return text;
}

function main() {
  var appId = arg('app-id');
  var privPath = arg('private-key');
  var pubPath = arg('alipay-public-key');
  var sellerId = arg('seller-id');
  var sellerEmail = arg('seller-email');
  var baseUrl = arg('base-url').replace(/\/+$/, '');
  var notifyUrl = arg('notify-url');
  var returnUrl = arg('return-url');
  var out = path.resolve(process.cwd(), arg('out', '.env.production'));
  var gateway = arg('gateway', 'https://openapi.alipay.com/gateway.do');

  if (!/^\d{10,20}$/.test(appId)) die('--app-id 必须是纯数字的开放平台 AppId');
  if (!baseUrl) die('缺少 --base-url（线上 HTTPS 域名，例如 https://map.example.com）');
  if (!/^https:\/\//.test(baseUrl)) die('--base-url 必须是 https://（支付宝同步回跳与页面都不允许 http）');
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0|example\.com/.test(baseUrl)) die('--base-url 不能是 localhost / 127.0.0.1 / example.com');
  if (!sellerId && !sellerEmail) die('缺少 --seller-id 或 --seller-email（收款方账号，用于回调校验）');
  if (sellerId && !/^\d{16,20}$/.test(sellerId)) die('--seller-id 应为 2088 开头的 16 位数字 PID');
  if (fs.existsSync(out) && process.argv.indexOf('--force') < 0) die(out + ' 已存在；确认覆盖请加 --force');

  // 应用私钥
  var privBody = bodyOf(readFileOrDie(privPath, '--private-key'));
  var shape = tlvShape(privBody);
  var key = null, kind = '';
  if (shape && shape.first === 0x02 && shape.second === 0x02) kind = 'PKCS#1';
  else if (shape && shape.first === 0x02 && shape.second === 0x30) kind = 'PKCS#8';
  if (!kind) die('应用私钥结构不是 RSA（既不像 PKCS#1 也不像 PKCS#8），请用开放平台密钥工具重新生成');
  try {
    key = crypto.createPrivateKey(pem(kind === 'PKCS#8' ? 'PRIVATE KEY' : 'RSA PRIVATE KEY', privBody));
  } catch (e) { die('应用私钥无法被 Node 解析（可能被截断或复制不完整）'); }
  var bits = key.asymmetricKeyDetails && key.asymmetricKeyDetails.modulusLength;
  if (bits && bits !== 2048) die('应用私钥是 ' + bits + ' 位；支付宝 RSA2 要求 2048 位');
  var derivedPub = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
  var derivedB64 = derivedPub.toString('base64');

  // 支付宝公钥
  var pubBody = bodyOf(readFileOrDie(pubPath, '--alipay-public-key'));
  var pshape = tlvShape(pubBody);
  var pubKey = null, pubLabel = 'PUBLIC KEY';
  try { pubKey = crypto.createPublicKey(pem('PUBLIC KEY', pubBody)); } catch (e1) { pubKey = null; }
  if (!pubKey && pshape && pshape.first === 0x02) {
    try { pubKey = crypto.createPublicKey(pem('RSA PUBLIC KEY', pubBody)); pubLabel = 'RSA PUBLIC KEY'; } catch (e2) { pubKey = null; }
  }
  if (!pubKey) die('支付宝公钥无法解析；注意这里要填开放平台「支付宝公钥」，不是「应用公钥」（两者填反必然验签失败）');
  if (String(pubKey.asymmetricKeyType) !== 'rsa') die('支付宝公钥不是 RSA（当前 ' + pubKey.asymmetricKeyType + '）');
  const pubBits = pubKey.asymmetricKeyDetails && pubKey.asymmetricKeyDetails.modulusLength;
  if (pubBits && pubBits !== 2048) die('支付宝公钥是 ' + pubBits + ' 位；RSA2 要求 2048 位');
  var sameAsApp = pubKey.export({ type: 'spki', format: 'der' }).toString('base64') === derivedB64;
  if (sameAsApp) die('两份密钥是同一对（支付宝公钥 = 应用公钥）；请填开放平台里真正的「支付宝公钥」');

  notifyUrl = notifyUrl || baseUrl + '/api/pay/notify';
  returnUrl = returnUrl || baseUrl + '/return';

  var lines = [
    '# 生产环境变量（scripts/make-prod-env.js 生成，请勿提交仓库）',
    'ALIPAY_APP_ID=' + appId,
    'ALIPAY_APP_PRIVATE_KEY=' + privBody,
    'ALIPAY_PUBLIC_KEY=' + pubBody,
    sellerId ? 'ALIPAY_SELLER_ID=' + sellerId : 'ALIPAY_SELLER_EMAIL=' + sellerEmail,
    'ALIPAY_GATEWAY=' + gateway,
    'ALIPAY_SIGN_TYPE=RSA2',
    'PUBLIC_BASE_URL=' + baseUrl,
    'ALIPAY_NOTIFY_URL=' + notifyUrl,
    'ALIPAY_RETURN_URL=' + returnUrl,
    'PORT=8080',
    ''
  ];
  fs.writeFileSync(out, lines.join('\n'), { mode: 0o600 });
  try { fs.chmodSync(out, 0o600); } catch (e) { /* Windows 上 chmod 只影响只读位，忽略 */ }

  var keyCount = lines.filter(function (l) { return l && l.charAt(0) !== '#'; }).length;
  console.log('已写入 ' + out + '（' + keyCount + ' 个键，权限 600）');
  console.log('  应用私钥：' + kind + '，' + bits + ' 位');
  console.log('  支付宝公钥：' + pubLabel + '，' + pubBits + ' 位，与应用公钥不是同一对 ✓');
  console.log('  回跳：' + returnUrl);
  console.log('  通知：' + notifyUrl + '（未配置也不会报错，服务端主动查单兜底）');
  console.log('');
  console.log('下一步：node scripts/preflight.js --env ' + path.basename(out));
}

main();
