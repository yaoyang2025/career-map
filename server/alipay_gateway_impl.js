'use strict';
/**
 * AI 网页应用收款（Vibe Pay / webpay）网关实现。
 * 依据：本机官方 Skill 资料包
 *   references/integration/vibe-pay/web-pay.md
 *   references/integration/vibe-pay/notifications.md
 *   references/integration/vibe-pay/common-trade.md
 *   references/integration/vibe-pay/examples/nodejs/*
 * 参数、签名方式、通知规则以控制台当前版本官方文档为准；本文件不含任何密钥明文。
 *
 * 配置来源（两套分离、不会混用）：
 *   ① 线上部署：环境变量 ALIPAY_APP_ID / ALIPAY_APP_PRIVATE_KEY(PKCS#1) /
 *      ALIPAY_PUBLIC_KEY / ALIPAY_SELLER_ID 或 ALIPAY_SELLER_EMAIL
 *   ② 沙箱联调：官方快速沙箱在项目根生成的 .alipay-sandbox.json
 *      （从 appIds[0] 映射 appId / alipayPublicKey / appPrivatePkcsKey；Node.js 必须用 PKCS#1）
 *   环境变量存在时整组优先；只有环境变量未配 AppId 时才读文件。
 *   任何情况下都不改写、不转换、不加 PEM 头尾，也不把密钥写进日志或回复。
 * 可选环境变量：
 *   ALIPAY_GATEWAY               默认生产网关；沙箱由文件自动带出沙箱网关
 *   ALIPAY_SIGN_TYPE             默认 RSA2
 *   ALIPAY_NOTIFY_URL            公网 HTTP/HTTPS 异步通知地址；未配置则下单省略，由服务端主动查单兜底
 *   ALIPAY_RETURN_URL            同步回跳地址；默认 ${PUBLIC_BASE_URL}/return
 *   PUBLIC_BASE_URL              公网基础地址，用于生成 return_url（部署时必填）
 *   ALIPAY_APP_AUTH_TOKEN        第三方代调用令牌（可选）
 *
 * 导出：gateway_adapter.js 契约 4 方法 + 官方默认范围要求的 closeOrder/refund/refundQuery。
 */
var fs = require('fs');
var path = require('path');

function readEnv(name) { return String(process.env[name] || '').trim(); }

/** 读取官方快速沙箱在项目根生成的配置；路径基于模块位置，不依赖 cwd。 */
function readSandboxFile() {
  var p = path.join(__dirname, '..', '.alipay-sandbox.json');
  if (!fs.existsSync(p)) return null;
  try {
    var raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    var app = (Array.isArray(raw.appIds) && raw.appIds[0]) || raw.app || raw;
    return {
      appId: app.appId || app.app_id || raw.appId || '',
      // Node.js 只认 PKCS#1 字段；绝不误用 Java 的 appPrivateKey(PKCS#8)，也不做格式转换
      privateKey: app.appPrivatePkcsKey || app.appPrivatePkcs1Key || '',
      alipayPublicKey: app.alipayPublicKey || raw.alipayPublicKey || '',
      // 沙箱应用没有正式 sellerId：文件里只有 partner.userId 与 appIds[0].pid，用它们做收款方校验
      sellerId: app.sellerId || app.seller_id || raw.sellerId
        || (raw.sandboxAccounts && raw.sandboxAccounts.partner && raw.sandboxAccounts.partner.userId) || '',
      sellerEmail: app.sellerEmail || raw.sellerEmail || '',
      gateway: raw.gateway || raw.sandboxGateway || 'https://openapi-sandbox.dl.alipaydev.com/gateway.do'
    };
  } catch (e) { return null; } // 无效配置不得当运行配置使用
}

function config() {
  var file = readSandboxFile();
  var useEnv = Boolean(readEnv('ALIPAY_APP_ID'));
  var src = useEnv ? {
    appId: readEnv('ALIPAY_APP_ID'), privateKey: readEnv('ALIPAY_APP_PRIVATE_KEY'),
    alipayPublicKey: readEnv('ALIPAY_PUBLIC_KEY'), sellerId: readEnv('ALIPAY_SELLER_ID'),
    sellerEmail: readEnv('ALIPAY_SELLER_EMAIL'),
    gateway: readEnv('ALIPAY_GATEWAY') || 'https://openapi.alipay.com/gateway.do'
  } : (file || {
    appId: '', privateKey: '', alipayPublicKey: '', sellerId: '', sellerEmail: '',
    gateway: 'https://openapi.alipay.com/gateway.do'
  });
  var notifyUrl = readEnv('ALIPAY_NOTIFY_URL');
  var base = readEnv('PUBLIC_BASE_URL').replace(/\/+$/, '');
  var returnUrl = readEnv('ALIPAY_RETURN_URL') || (base ? base + '/return' : 'http://localhost:8080/return');
  return {
    appId: src.appId, privateKey: src.privateKey, alipayPublicKey: src.alipayPublicKey,
    sellerId: src.sellerId || '', sellerEmail: src.sellerEmail || '',
    gateway: src.gateway,
    signType: readEnv('ALIPAY_SIGN_TYPE') || 'RSA2',
    appAuthToken: readEnv('ALIPAY_APP_AUTH_TOKEN'),
    notifyUrl: notifyUrl,
    returnUrl: returnUrl,
    credentialSource: useEnv ? '环境变量' : (file ? '项目根 .alipay-sandbox.json' : '未配置')
  };
}

/** 凭据缺失或配置无效时必须明确失败，阻止真实 SDK 调用。 */
function missing() {
  var c = config();
  var miss = [];
  if (!c.appId) miss.push('ALIPAY_APP_ID');
  if (!c.privateKey) miss.push('ALIPAY_APP_PRIVATE_KEY(PKCS#1)');
  if (!c.alipayPublicKey) miss.push('ALIPAY_PUBLIC_KEY');
  return miss;
}

/** DER 前两层 tag 判私钥格式：PKCS#1 是 (INTEGER, INTEGER)，PKCS#8 是 (INTEGER, SEQUENCE)。 */
function keyKind(b64) {
  var b = Buffer.from(String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (b.length < 8 || b[0] !== 0x30) return '';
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
  if (!outer || outer.end > b.length) return '';
  var f = read(outer.start);
  var s = f ? read(f.end) : null;
  if (f && f.tag === 0x02 && s && s.tag === 0x30) return 'PKCS8';
  if (f && f.tag === 0x02 && s && s.tag === 0x02) return 'PKCS1';
  return '';
}

function makeSdk() {
  // 惰性加载：缺少依赖或配置时给出清晰错误，不在启动时崩溃。
  // 已核对本机 alipay-sdk@3.6.2：CommonJS 导出为构造函数本身，并带 .default；
  // 不提供命名导出 AlipaySdk（官方示例针对其他版本），故按实际结构解析。
  var AlipaySdk;
  try {
    var mod = require('alipay-sdk');
    AlipaySdk = mod.default || mod.AlipaySdk || (typeof mod === 'function' ? mod : null);
  } catch (e) { throw new Error('缺少依赖 alipay-sdk，请在项目根执行 npm install'); }
  if (typeof AlipaySdk !== 'function') {
    throw new Error('alipay-sdk 导出结构不符合预期，请核对当前 SDK 版本后再上线');
  }
  var c = config();
  var miss = missing();
  if (miss.length) throw new Error('支付配置未就绪：' + miss.join(', ') + '（来源：' + c.credentialSource + '）');
  var init = {
    appId: c.appId, privateKey: c.privateKey, alipayPublicKey: c.alipayPublicKey,
    gateway: c.gateway, signType: c.signType
  };
  if (c.appAuthToken) init.appAuthToken = c.appAuthToken;
  // 开放平台密钥工具默认给 Java 的 PKCS#8，OpenSSL 默认 PKCS#1。SDK 靠 keyType 决定加哪种 PEM 头，
  // 不设就会把 PKCS#8 误当 PKCS#1 包裹 → 签名必然失败。这里按 DER 结构自动判定，两种都能用。
  if (keyKind(c.privateKey) === 'PKCS8') init.keyType = 'PKCS8';
  return { sdk: new AlipaySdk(init), c: c };
}

function isReady() {
  if (missing().length) return false;
  try { require('alipay-sdk'); } catch (e) { return false; }
  return true;
}

/** 元为单位、两位小数字符串归一化；禁止浮点直接比较金额。 */
function normalizeAmountText(v) {
  if (v == null) return null;
  var text = String(v).trim();
  var m = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return m[1] + '.' + (m[2] || '').padEnd(2, '0');
}

/** 解析 x-www-form-urlencoded 通知；验签前不丢字段、不改字段名或值。 */
function parseForm(raw) {
  var params = {};
  var text = typeof raw === 'string' ? raw : String(raw || '');
  new URLSearchParams(text).forEach(function (v, k) { params[k] = v; });
  return params;
}

function sellerMatches(c, sellerId, sellerEmail) {
  return Boolean((c.sellerId && sellerId === c.sellerId)
    || (c.sellerEmail && sellerEmail === c.sellerEmail));
}

function hasRefundFeature(p) {
  return Boolean(p.gmt_refund || p.refund_fee || p.out_biz_no);
}

function verifySign(params, sdk) {
  // 已核对项目实际安装的 alipay-sdk@3.6.2 类型定义：
  //   lib/alipay.d.ts 声明 checkNotifySign(postData, raw?): boolean，未暴露 checkNotifySignV2。
  // 因此按当前 SDK 的真实验签 API 落地；新版本若提供 V2 则优先使用。全程不手写 RSA 验签。
  if (typeof sdk.checkNotifySignV2 === 'function') {
    var r = sdk.checkNotifySignV2(params);
    if (r && typeof r.then === 'function') {
      throw new Error('当前 SDK 的 checkNotifySignV2 为异步，请改用同步验签 API 后再上线');
    }
    return r === true;
  }
  if (typeof sdk.checkNotifySign === 'function') {
    return sdk.checkNotifySign(params) === true;
  }
  throw new Error('当前 alipay-sdk 未暴露任何通知验签 API，禁止手写不确定的验签实现');
}

var seenNotifyIds = new Set(); // 生产必须换成持久化通知事件表（当前仅进程内幂等）

function createOrder(input) {
  var ctx = makeSdk();
  var amount = normalizeAmountText(input.amount);
  if (!amount) throw new Error('订单金额非法');
  var requestOptions = {
    method: 'POST', // alipay-sdk@3.6.2：pageExec(method, params)，POST 通过 params.method 指定
    returnUrl: ctx.c.returnUrl, // 默认同步回跳；绝不作为付款成功依据
    bizContent: {
      out_trade_no: input.outTradeNo,
      total_amount: amount,
      subject: String(input.subject || '就业地图报告').slice(0, 120),
      product_code: 'FAST_INSTANT_TRADE_PAY'
    }
  };
  // notify_url 可选；未配置时省略，不传 undefined/空串/占位 URL
  if (ctx.c.notifyUrl) requestOptions.notifyUrl = ctx.c.notifyUrl;
  // 必须使用 pageExec 生成 POST 表单 HTML，前端渲染并自动提交；禁止当 URL 跳转
  var paymentHtml = ctx.sdk.pageExec('alipay.trade.page.pay', requestOptions);
  // 兼容 SDK 版本差异：若返回的是 GET 链接而非表单，且该版本采用 3 参数签名，则按示例重试
  if (typeof paymentHtml === 'string' && paymentHtml.indexOf('<form') < 0 && ctx.sdk.pageExec.length >= 3) {
    var legacyOptions = Object.assign({}, requestOptions);
    delete legacyOptions.method;
    paymentHtml = ctx.sdk.pageExec('alipay.trade.page.pay', 'POST', legacyOptions);
  }
  if (typeof paymentHtml !== 'string' || paymentHtml.indexOf('<form') < 0) {
    throw new Error('pageExec 未返回可提交的 POST 表单 HTML，禁止以链接跳转替代');
  }
  return { ok: true, payParams: { paymentHtml: paymentHtml }, returnUrl: ctx.c.returnUrl };
}

function verifyNotification(raw) {
  var params = parseForm(raw);
  var ctx = makeSdk();
  var out = {
    ok: true, sigOk: false, outTradeNo: params.out_trade_no || null,
    amount: normalizeAmountText(params.total_amount),
    appIdOk: false, sellerOk: false, tradeStatusOk: false,
    paid: false, cancelled: false, refunded: false,
    notifyId: params.notify_id || null, source: 'alipay_notify'
  };
  try { out.sigOk = verifySign(params, ctx.sdk); }
  catch (e) { out.ok = false; out.sigOk = false; out.source = 'verify_error'; return out; }
  if (!out.sigOk) { out.ok = false; return out; }
  out.appIdOk = params.app_id === ctx.c.appId;
  out.sellerOk = sellerMatches(ctx.c, params.seller_id, params.seller_email);
  var st = params.trade_status;
  out.tradeStatusOk = ['TRADE_SUCCESS', 'TRADE_FINISHED', 'WAIT_BUYER_PAY', 'TRADE_CLOSED'].indexOf(st) >= 0;
  out.refunded = hasRefundFeature(params);
  out.cancelled = st === 'TRADE_CLOSED';
  // 只有付款成功状态且不是退款/关单/分账事件，才认定付款成功
  out.paid = (st === 'TRADE_SUCCESS' || st === 'TRADE_FINISHED') && !out.refunded;
  // 通知事件幂等：同一 notify_id 交给订单层做 DUPLICATE 处理并回写 success，避免支付宝重试
  if (out.notifyId && seenNotifyIds.has(out.notifyId)) {
    out.duplicate = true; out.source = 'duplicate_notify';
  } else if (out.notifyId) {
    seenNotifyIds.add(out.notifyId);
  }
  return out;
}

function pick(obj, camel, snake) {
  if (!obj) return undefined;
  if (obj[camel] !== undefined && obj[camel] !== null && obj[camel] !== '') return obj[camel];
  return obj[snake];
}

// SDK exec 返回 Promise（lib/alipay.d.ts: exec(): Promise<...>），故查询必须异步等待。
// SDK 内部按支付宝公钥做响应验签；业务层再校验订单号、金额与状态。
// 失败时带上可诊断的错误码：生产环境排查「查单失败」必须看得到 sub_code，
// 但只截取错误文本、绝不回传密钥或完整报文。
function shortText(v, n) {
  if (v === undefined || v === null) return undefined;
  return String(v).slice(0, n || 120);
}

async function queryOrder(outTradeNo) {
  var ctx = makeSdk();
  var r;
  try {
    r = await ctx.sdk.exec('alipay.trade.query', { bizContent: { out_trade_no: outTradeNo } });
  } catch (e) {
    return { ok: false, source: 'query_exception', error: { message: shortText(e && e.message, 160) } };
  }
  if (!r || r.code !== '10000') {
    return {
      ok: false,
      source: 'query_failed',
      error: {
        code: shortText(r && r.code, 20),
        subCode: shortText(pick(r, 'subCode', 'sub_code'), 60),
        subMsg: shortText(pick(r, 'subMsg', 'sub_msg'), 120)
      }
    };
  }
  return mapQueryResponse(r, outTradeNo);
}

/**
 * 把 alipay.trade.query 的响应映射成业务判定字段（纯函数，便于离线回归）。
 * alipay-sdk@3.x 的 exec 已把响应体转成 camelCase（outTradeNo/totalAmount/tradeStatus），
 * 而通知报文是 snake_case；两种形状都要认，否则真实沙箱会出现「查到了却判成无金额/订单号不符」。
 */
function mapQueryResponse(r, outTradeNo) {
  var amount = normalizeAmountText(pick(r, 'totalAmount', 'total_amount'));
  var st = pick(r, 'tradeStatus', 'trade_status');
  var gotNo = pick(r, 'outTradeNo', 'out_trade_no');
  return {
    ok: true,
    paid: (st === 'TRADE_SUCCESS' || st === 'TRADE_FINISHED'),
    cancelled: st === 'TRADE_CLOSED',
    refunded: Boolean(pick(r, 'refundFee', 'refund_fee') || pick(r, 'gmtRefund', 'gmt_refund')),
    amount: amount,
    outTradeNoOk: gotNo === outTradeNo,
    tradeStatus: st,
    source: 'alipay_trade_query'
  };
}

function refundNotification(raw) {
  var params = parseForm(raw);
  var ctx = makeSdk();
  var sigOk = false;
  try { sigOk = verifySign(params, ctx.sdk); } catch (e) { sigOk = false; }
  if (!sigOk) return { ok: false, source: 'refund_sign_invalid' };
  if (!hasRefundFeature(params)) return { ok: false, source: 'not_refund_event' };
  return { ok: true, outTradeNo: params.out_trade_no, source: 'alipay_refund_notify' };
}

// 官方默认范围另外三项：关闭交易 / 退款 / 退款查询（供运营与对账使用，不参与前端发货判定）
async function closeOrder(outTradeNo) {
  var ctx = makeSdk();
  return await ctx.sdk.exec('alipay.trade.close', { bizContent: { out_trade_no: outTradeNo } });
}
async function refund(outTradeNo, amount, reason, outRequestNo) {
  var ctx = makeSdk();
  var reqNo = String(outRequestNo || '').trim();
  if (!reqNo) throw new Error('退款请求号 out_request_no 必填：新退款用新编号，同一退款重试必须复用原编号');
  var amt = normalizeAmountText(amount);
  if (!amt) throw new Error('退款金额非法');
  var r = await ctx.sdk.exec('alipay.trade.refund', {
    bizContent: {
      out_trade_no: outTradeNo,
      refund_amount: amt,
      refund_reason: String(reason || '用户退款').slice(0, 100),
      out_request_no: reqNo
    }
  });
  // code=10000 仅代表受理；fund_change=Y 才通常表示资金变化，否则须用同一 out_request_no 查退款查询
  return Object.assign({}, r, {
    out_request_no: reqNo,
    fundChanged: !!(r && r.fund_change === 'Y'),
    needRefundQuery: !(r && r.fund_change === 'Y')
  });
}
async function refundQuery(outTradeNo, outRequestNo) {
  var ctx = makeSdk();
  var reqNo = String(outRequestNo || '').trim();
  if (!reqNo) throw new Error('退款查询 out_request_no 必填，且与退款请求同一编号');
  return await ctx.sdk.exec('alipay.trade.fastpay.refund.query', {
    bizContent: { out_trade_no: outTradeNo, out_request_no: reqNo }
  });
}

module.exports = {
  isReady: isReady,
  configSummary: function () {
    var c = config();
    var source = readEnv('ALIPAY_RETURN_URL') ? 'ALIPAY_RETURN_URL'
      : (readEnv('PUBLIC_BASE_URL') ? 'PUBLIC_BASE_URL' : '本地默认（部署前必须改为公网地址）');
    return { gateway: c.gateway, signType: c.signType, notifyUrl: c.notifyUrl ? '已配置' : '未配置（主动查单兜底）',
             returnUrl: c.returnUrl, returnUrlSource: source,
             credentialSource: c.credentialSource,
             sellerConfigured: Boolean(c.sellerId || c.sellerEmail), missing: missing() };
  },
  createOrder: createOrder,
  verifyNotification: verifyNotification,
  queryOrder: queryOrder,
  refundNotification: refundNotification,
  closeOrder: closeOrder,
  refund: refund,
  refundQuery: refundQuery,
  __mapQueryResponse: mapQueryResponse,
  __normalizeAmountText: normalizeAmountText
};
