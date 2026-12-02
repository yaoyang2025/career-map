'use strict';
/**
 * 生产配置联调自检（零依赖 + alipay-sdk）：
 *   node scripts/sigcheck.js                      # 用 .env / 当前环境变量
 *   node scripts/sigcheck.js --env .env.production
 *
 * 它做的事：用项目真实的 server/alipay_gateway_impl.js 生成一笔页面支付的 POST 表单，
 * 把表单里的参数按开放平台规则排好序，再用「由应用私钥推导出的公钥」验证签名。
 * 只验本地签名，不发起任何网络请求、不创建订单、不动资金。
 *
 * 能提前抓到的错：私钥被截断、PKCS#1/PKCS#8 判断错（SDK 加错 PEM 头 → 签名必失败）、
 * 环境变量里混入换行/引号、网关地址写错导致 SDK 配置异常。
 * 抓不到：商品上线状态、签约生效、账户权限——这些只能真实付款验证。
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var ROOT = path.join(__dirname, '..');

function envFile() {
  var i = process.argv.indexOf('--env');
  if (i > 0 && process.argv[i + 1]) return path.resolve(process.cwd(), process.argv[i + 1]);
  return path.join(ROOT, '.env');
}

/** 与 preflight.js 保持同一套 .env 解析规则。 */
function loadDotEnv() {
  var file = envFile();
  if (!fs.existsSync(file)) return false;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(function (line) {
    var t = line.trim();
    if (!t || t.charAt(0) === '#') return;
    t = t.replace(/^export\s+/, '');
    var eq = t.indexOf('=');
    if (eq <= 0) return;
    var k = t.slice(0, eq).trim();
    var v = t.slice(eq + 1).trim();
    if ((v.charAt(0) === '"' && v.slice(-1) === '"') || (v.charAt(0) === "'" && v.slice(-1) === "'")) v = v.slice(1, -1);
    if (!process.env[k]) process.env[k] = v;
  });
  return true;
}

function bodyOf(text) {
  return String(text || '').replace(/-----(BEGIN|END)[^-]+-----/g, '').replace(/\s+/g, '');
}

function wrapPem(label, body) {
  return '-----BEGIN ' + label + '-----\n' + (String(body).match(/.{1,64}/g) || []).join('\n') + '\n-----END ' + label + '-----\n';
}

/** 与网关 keyKind 同规则：DER 前两层 tag，PKCS#8 = (INTEGER, SEQUENCE)。 */
function isPkcs8Key(b64) {
  var b = Buffer.from(String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (b.length < 8 || b[0] !== 0x30) return false;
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
  if (!outer || outer.end > b.length) return false;
  var first = read(outer.start);
  var second = first ? read(first.end) : null;
  return Boolean(first && first.tag === 0x02 && second && second.tag === 0x30);
}

function unescapeHtml(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function main() {
  var dot = loadDotEnv();
  var implPath = path.join(ROOT, 'server', 'alipay_gateway_impl.js');
  if (!fs.existsSync(implPath)) { console.error('失败：缺少 server/alipay_gateway_impl.js'); process.exit(1); }

  var impl = require(implPath);
  console.log('配置来源：' + (dot ? path.basename(envFile()) : '当前进程环境变量'));
  var summary = impl.configSummary();
  console.log('网关：' + summary.gateway);
  if (!impl.isReady()) {
    console.error('失败：收款通道未就绪，缺 ' + (summary.missing || []).join(', '));
    process.exit(1);
  }

  var html;
  try {
    html = impl.createOrder({ outTradeNo: 'SIGCHECK' + Date.now(), amount: '0.01', subject: '签名自检（不付款）' }).payParams.paymentHtml;
  } catch (e) {
    var msg = String(e && e.message || e);
    if (/DECODER|no start line|bad base64|invalid/i.test(msg)) {
      msg += ' —— 多半是应用私钥格式问题：环境变量里必须是单行 base64 主体（用 scripts/make-prod-env.js 生成），不能带 PEM 头尾或换行';
    }
    console.error('失败：无法生成支付表单 → ' + msg);
    process.exit(1);
  }

  var actionMatch = /action="([^"]+)"/.exec(html);
  if (!actionMatch) { console.error('失败：表单里没有 action'); process.exit(1); }
  var url = new URL(unescapeHtml(actionMatch[1]));
  var params = {};
  url.searchParams.forEach(function (v, k) { params[k] = v; });
  var inputRe = /name="([^"]+)" value="([^"]*)"/g;
  var m;
  while ((m = inputRe.exec(html))) params[m[1]] = unescapeHtml(m[2]);
  var sign = params.sign;
  delete params.sign;
  if (!sign) { console.error('失败：表单里没有 sign 字段'); process.exit(1); }

  // 与 alipay-sdk 的签名规则一致：按 key 排序、拼 k=v、跳过 undefined/null（空串保留）
  var content = Object.keys(params).sort().filter(function (k) { return params[k] != null; })
    .map(function (k) { return k + '=' + params[k]; }).join('&');

  var privBody = bodyOf(process.env.ALIPAY_APP_PRIVATE_KEY);
  var isPkcs8 = isPkcs8Key(privBody);
  var key;
  try { key = crypto.createPrivateKey(wrapPem(isPkcs8 ? 'PRIVATE KEY' : 'RSA PRIVATE KEY', privBody)); }
  catch (e1) {
    try { key = crypto.createPrivateKey(wrapPem(isPkcs8 ? 'RSA PRIVATE KEY' : 'PRIVATE KEY', privBody)); }
    catch (e2) { console.error('失败：应用私钥无法解析 → ' + e1.message); process.exit(1); }
  }
  var pub = crypto.createPublicKey(key);
  var ok = crypto.verify('RSA-SHA256', Buffer.from(content, 'utf8'), pub, Buffer.from(sign, 'base64'));

  console.log('签名字段：' + Object.keys(params).sort().join(', '));
  if (!ok) {
    console.error('失败：本地签名校验不通过 —— 私钥与表单不匹配，或环境变量里的私钥被换行/引号污染');
    process.exit(1);
  }
  console.log('SIGCHECK: OK · 私钥可用（' + (isPkcs8 ? 'PKCS#8' : 'PKCS#1') + '），页面支付签名可被本地公钥验证');
  console.log('提示：这只证明签名链路正确，不代表签约已生效或账户已具备收款权限。');
}

main();
