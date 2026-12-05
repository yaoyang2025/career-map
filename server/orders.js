'use strict';
/**
 * 订单状态机与权益交付（业务层，与具体支付网关解耦）。
 *
 * CREATED → PENDING → VERIFIED → DELIVERED → REFUNDED
 *                  ↘ CANCELLED / EXPIRED / AMOUNT_MISMATCH / DUPLICATE(不重复发货)
 *
 * 硬约束：
 *  - 只有 VERIFIED → DELIVERED 触发生成报告，且同一业务订单只交付一次（幂等）
 *  - 结果不明确时由 reconcile() 调用网关 queryOrder 主动核验后再决定是否发货
 *  - 禁止以浏览器跳转成功页或前端状态作为发货依据：发货只认 verifyNotification / queryOrder 的核验结果
 *  - 订单日志不含密钥、不含个人信息、不含用户查询词；只记单号/状态/金额/时间/核验来源/degraded
 *  - 退款后回收下载授权并删除报告文件
 *  - 持久化订单表 + 通知事件表（文件落盘，0600 权限、原子写），服务重启不丢单、跨进程幂等
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var PRICE = 0.49;
var AMOUNT_EPS = 1e-6;
var RECONCILE_MIN_INTERVAL_MS = 3000; // 同一订单主动查单的最小间隔（回跳页会重试）

// 把网关查单失败原因整理成一行（截断）：只含支付宝错误码与错误文本，不含密钥或完整报文。
function queryErrorText(q) {
  if (!q || !q.error) return '';
  var e = q.error;
  var parts = [];
  if (e.code) parts.push(String(e.code));
  if (e.subCode) parts.push(String(e.subCode));
  if (e.subMsg) parts.push(String(e.subMsg));
  if (!parts.length && e.message) parts.push(String(e.message));
  return parts.join(' | ').slice(0, 160);
}

function createOrderStore(opts) {
  opts = opts || {};
  var orders = new Map();
  var logs = [];
  var notifyEvents = new Set();          // 持久化通知事件表：notify_id / 事件标识
  var reportsDir = opts.reportsDir || path.join(__dirname, '..', 'reports');
  var persistPath = opts.persistPath || path.join(__dirname, '..', 'runtime', 'orders.json');
  var deliverFn = opts.deliver || null; // ({outTradeNo, subject}) -> {file, degraded}
  var gateway = opts.gateway || null;

  // 启动恢复：只从项目内持久化文件读，不依赖 cwd；文件损坏时从空状态继续，不伪造订单
  if (persistPath && fs.existsSync(persistPath)) {
    try {
      var saved = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
      Object.keys(saved.orders || {}).forEach(function (k) {
        var o = saved.orders[k];
        if (o && typeof o === 'object' && o.outTradeNo) orders.set(k, o);
      });
      (saved.notifyEvents || []).forEach(function (n) { notifyEvents.add(n); });
      logs = Array.isArray(saved.logs) ? saved.logs : [];
    } catch (e) { /* 损坏文件不阻断服务，保持空状态 */ }
  }

  function serialize() {
    var obj = { version: 1, orders: {}, notifyEvents: Array.from(notifyEvents), logs: logs.slice(-500) };
    orders.forEach(function (o, k) {
      var copy = Object.assign({}, o);
      delete copy.delivering; // 进程内瞬时锁不落盘
      obj.orders[k] = copy;
    });
    return JSON.stringify(obj);
  }
  function persist() {
    if (!persistPath) return;
    try {
      var dir = path.dirname(persistPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      var tmp = persistPath + '.tmp';
      fs.writeFileSync(tmp, serialize(), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, persistPath);
    } catch (e) { /* 落盘失败不影响本次业务，但不宣称持久化成功 */ }
  }

  function setGateway(g) { gateway = g; }
  function getGateway() {
    if (!gateway) throw new Error('GATEWAY_NOT_CONFIGURED');
    return gateway;
  }

  function logEvent(outTradeNo, status, extra) {
    extra = extra || {};
    var rec = {
      ts: new Date().toISOString(),
      outTradeNo: outTradeNo,
      status: status,
      amount: PRICE,
      source: extra.source || 'server'
    };
    if (extra.degraded && extra.degraded.length) rec.degraded = extra.degraded.slice();
    if (extra.reason) rec.reason = extra.reason;
    // detail 只用于运维定位（如支付宝 sub_code/sub_msg），固定压成一行并截断，不含密钥/用户输入
    if (extra.detail) rec.detail = String(extra.detail).replace(/\s+/g, ' ').slice(0, 160);
    logs.push(rec);
    if (logs.length > 500) logs = logs.slice(-500);
    persist();
    return rec;
  }

  function rid(prefix) {
    return prefix + Date.now().toString(36).toUpperCase()
      + crypto.randomBytes(4).toString('hex').toUpperCase();
  }

  function createOrder(subject) {
    var outTradeNo = rid('PM');
    var downloadToken = crypto.randomBytes(16).toString('hex');
    var o = {
      outTradeNo: outTradeNo, status: 'CREATED', amount: PRICE,
      downloadToken: downloadToken, subject: String(subject || '').slice(0, 80),
      createdAt: Date.now(), reportFile: null, delivering: false, degraded: []
    };
    orders.set(outTradeNo, o);
    logEvent(outTradeNo, 'CREATED');
    o.status = 'PENDING';
    logEvent(outTradeNo, 'PENDING');
    // payParams 由网关实现返回；未注入实现时由调用方返回 503，不模拟收银台
    var g = getGateway();
    var r = g.createOrder({ outTradeNo: outTradeNo, amount: PRICE, subject: o.subject });
    return { outTradeNo: outTradeNo, amount: PRICE, payParams: (r && r.payParams) || null, ok: !!(r && r.ok) };
  }

  function downloadUrl(o) {
    return '/api/report/download?outTradeNo=' + encodeURIComponent(o.outTradeNo)
      + '&token=' + encodeURIComponent(o.downloadToken);
  }

  // 付费内容页地址：token 与下载链接同源，仍需服务端二次校验订单状态
  function unlockUrl(o) {
    return '/unlock?outTradeNo=' + encodeURIComponent(o.outTradeNo)
      + '&token=' + encodeURIComponent(o.downloadToken);
  }

  /** 幂等交付：只有本函数能生成报告文件；已交付则直接返回同一链接。 */
  function deliverOnce(o, source) {
    // 退款后权益不得被重复回调 / 延迟查单复活
    if (o.status === 'REFUNDED') {
      logEvent(o.outTradeNo, 'DUPLICATE', { source: source, reason: 'AFTER_REFUND' });
      return { status: 'REFUNDED' };
    }
    if (o.reportFile && fs.existsSync(o.reportFile)) {
      logEvent(o.outTradeNo, 'DUPLICATE', { source: source });
      return { status: 'DUPLICATE', downloadUrl: downloadUrl(o) };
    }
    if (o.delivering) {
      logEvent(o.outTradeNo, 'DUPLICATE', { source: source });
      return { status: 'DUPLICATE', downloadUrl: o.reportFile ? downloadUrl(o) : null };
    }
    if (o.status !== 'VERIFIED') {
      o.status = 'VERIFIED';
      logEvent(o.outTradeNo, 'VERIFIED', { source: source });
    }
    o.delivering = true;
    try {
      if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
      var built = deliverFn
        ? deliverFn({ outTradeNo: o.outTradeNo, subject: o.subject })
        : { file: null, degraded: ['报告生成器未注入'] };
      o.reportFile = built.file;
      o.degraded = built.degraded || [];
      o.status = 'DELIVERED';
      logEvent(o.outTradeNo, 'DELIVERED', { source: source, degraded: o.degraded });
      return { status: 'DELIVERED', downloadUrl: downloadUrl(o) };
    } finally {
      o.delivering = false;
    }
  }

  function checkFive(v) {
    return !!(v && v.ok && v.sigOk !== false && v.appIdOk !== false
      && v.sellerOk !== false && v.tradeStatusOk !== false && v.paid === true);
  }

  /** 支付结果通知：先验签（在网关实现内），再核对五项，最后决定是否发货。 */
  function onNotification(raw) {
    var g = getGateway();
    var v;
    try { v = g.verifyNotification(raw); } catch (e) { v = { ok: false, source: 'verify_exception' }; }
    if (!v || !v.ok || v.sigOk === false) {
      logEvent((v && v.outTradeNo) || '-', 'REJECTED', { source: 'notify', reason: 'SIGN_INVALID' });
      return { status: 'REJECTED', reason: 'SIGN_INVALID' };
    }
    var o = orders.get(v.outTradeNo);
    if (!o) {
      logEvent(v.outTradeNo, 'REJECTED', { source: 'notify', reason: 'UNKNOWN_ORDER' });
      return { status: 'REJECTED', reason: 'UNKNOWN_ORDER' };
    }
    // 持久化通知事件表：同一 notify_id 只处理一次，回写 success，不重复发货
    if (v.notifyId) {
      if (notifyEvents.has(v.notifyId) || v.duplicate) {
        return deliverOnce(o, 'notify');
      }
      notifyEvents.add(v.notifyId);
      persist();
    } else if (v.duplicate) {
      return deliverOnce(o, 'notify');
    }
    // 已交付订单：只接受「退款」回收。延迟 / 取消 / 金额异常等后续通知不得剥夺已核验用户的下载权益
    // （reconcile() 早就有同一保护，此处补齐通知路径，避免真实用户付完钱被一条后到的通知扣掉报告）
    if (o.status === 'DELIVERED' || o.status === 'REFUNDED') {
      if (!v.refunded) {
        logEvent(o.outTradeNo, 'IGNORED_AFTER_DELIVERY', { source: 'notify', reason: 'DELIVERED_LOCKED' });
        return deliverOnce(o, 'notify');
      }
      return onRefundNotification(raw);
    }
    if (Math.abs(Number(v.amount) - PRICE) > AMOUNT_EPS) {
      o.status = 'AMOUNT_MISMATCH';
      logEvent(o.outTradeNo, 'AMOUNT_MISMATCH', { source: 'notify', reason: 'AMOUNT_DIFF' });
      return { status: 'AMOUNT_MISMATCH' };
    }
    if (v.cancelled) {
      o.status = 'CANCELLED';
      logEvent(o.outTradeNo, 'CANCELLED', { source: 'notify' });
      return { status: 'CANCELLED' };
    }
    if (v.refunded) return onRefundNotification(raw);
    if (!checkFive(v)) {
      logEvent(o.outTradeNo, 'PENDING_UNCERTAIN', { source: 'notify', reason: 'NOT_FINAL' });
      return { status: 'PENDING_UNCERTAIN' };
    }
    return deliverOnce(o, 'notify');
  }

  /**
   * 通知延迟 / 超时 / 状态非终态：主动调用官方查询能力核验后再决定是否发货。
   * 限流：同一订单 3 秒内只真正查一次（回跳页会重试，防止被刷成查询风暴）；
   * 查询失败（网络/网关异常）保持 PENDING，绝不把「没查到」当成「没付款」。
   * opts.force=true 供自测与人工运维跳过限流。
   */
  async function reconcile(outTradeNo, opts) {
    opts = opts || {};
    var o = orders.get(outTradeNo);
    if (!o) return { status: 'UNKNOWN_ORDER' };
    if (o.status === 'REFUNDED') {
      logEvent(outTradeNo, 'DUPLICATE', { source: 'query', reason: 'AFTER_REFUND' });
      return { status: 'REFUNDED' };
    }
    // 已交付的订单不能直接短路返回：未配置异步通知时，「事后退款」只能靠主动查单发现，
    // 否则用户已退款仍能继续下载报告。这里继续往下查，查完再按结果决定是否回收。
    var wasDelivered = Boolean(o.status === 'DELIVERED' && o.reportFile);
    if (!opts.force && o.lastReconcileAt && Date.now() - o.lastReconcileAt < RECONCILE_MIN_INTERVAL_MS) {
      return { status: o.status, throttled: true };
    }
    o.lastReconcileAt = Date.now();
    persist();
    var g = getGateway();
    var q;
    try { q = await Promise.resolve(g.queryOrder(outTradeNo)); }
    catch (e) { q = { ok: false, source: 'query_exception' }; }
    if (!q || !q.ok) {
      // 结果不明确：保持未决，等下一次通知或下一次主动查单，不误标 EXPIRED。
      // 同时把支付宝返回的错误码写进日志与响应（截断），否则线上「查单失败」无从定位。
      var detail = queryErrorText(q);
      logEvent(outTradeNo, 'PENDING_UNCERTAIN', { source: 'query', reason: 'QUERY_FAILED', detail: detail });
      var pending = { status: 'PENDING_UNCERTAIN', source: (q && q.source) || 'query_failed' };
      if (detail) pending.detail = detail;
      return pending;
    }
    if (q.outTradeNoOk === false) {
      o.status = 'AMOUNT_MISMATCH';
      logEvent(outTradeNo, 'AMOUNT_MISMATCH', { source: 'query', reason: 'OUT_TRADE_NO_DIFF' });
      return { status: 'AMOUNT_MISMATCH' };
    }
    if (Math.abs(Number(q.amount) - PRICE) > AMOUNT_EPS) {
      o.status = 'AMOUNT_MISMATCH';
      logEvent(outTradeNo, 'AMOUNT_MISMATCH', { source: 'query', reason: 'AMOUNT_DIFF' });
      return { status: 'AMOUNT_MISMATCH' };
    }
    if (q.refunded) return revoke(o, 'query');
    if (wasDelivered) {
      // 已交付后交易变成 TRADE_CLOSED：只可能是全额退款/交易关闭。退款查询接口需要 out_request_no，
      // 而退款请求号由发起方生成，故以「交付后关闭」作为回收依据——只会收回权益，不会误发。
      if (q.cancelled) {
        logEvent(outTradeNo, 'REFUNDED', { source: 'query', reason: 'TRADE_CLOSED_AFTER_DELIVERY' });
        return revoke(o, 'query');
      }
      logEvent(outTradeNo, 'DUPLICATE', { source: 'query', reason: 'ALREADY_DELIVERED' });
      return { status: 'DUPLICATE', downloadUrl: downloadUrl(o) };
    }
    if (q.cancelled) {
      o.status = 'CANCELLED';
      logEvent(outTradeNo, 'CANCELLED', { source: 'query' });
      return { status: 'CANCELLED' };
    }
    if (!q.paid) {
      o.status = 'EXPIRED';
      logEvent(outTradeNo, 'EXPIRED', { source: 'query', reason: 'NOT_PAID' });
      return { status: 'EXPIRED' };
    }
    return deliverOnce(o, 'query');
  }

  function revoke(o, source) {
    if (o.reportFile && fs.existsSync(o.reportFile)) {
      try { fs.unlinkSync(o.reportFile); } catch (e) { /* 已不存在视为已回收 */ }
    }
    o.reportFile = null;
    o.status = 'REFUNDED';
    logEvent(o.outTradeNo, 'REFUNDED', { source: source || 'refund' });
    return { status: 'REFUNDED' };
  }

  /** 退款通知：回收下载授权，前端「已解锁」应回退为「已退款」。 */
  function onRefundNotification(raw) {
    var g = getGateway();
    var v;
    try { v = g.refundNotification(raw); } catch (e) { v = { ok: false }; }
    if (!v || !v.ok || !v.outTradeNo) {
      logEvent('-', 'REJECTED', { source: 'refund', reason: 'SIGN_INVALID' });
      return { status: 'REJECTED', reason: 'SIGN_INVALID' };
    }
    var o = orders.get(v.outTradeNo);
    if (!o) return { status: 'UNKNOWN_ORDER' };
    return revoke(o, 'refund');
  }

  /** 下载鉴权：仅 DELIVERED + token 匹配 + 文件存在才放行。 */
  function getDownload(outTradeNo, token) {
    var o = orders.get(outTradeNo);
    if (!o || o.status !== 'DELIVERED' || !o.reportFile) return null;
    if (token !== o.downloadToken) return null;
    if (!fs.existsSync(o.reportFile)) return null;
    return o.reportFile;
  }

  /**
   * 付费内容鉴权：只有 DELIVERED 且 token 匹配才返回订单摘要。
   * 退款 / 未付款 / token 不符一律 null，不区分原因（避免探测）。
   */
  function getEntitlement(outTradeNo, token) {
    var o = orders.get(String(outTradeNo || ''));
    if (!o || o.status !== 'DELIVERED') return null;
    if (!token || token !== o.downloadToken) return null;
    return { outTradeNo: o.outTradeNo, subject: o.subject, amount: PRICE, deliveredAt: o.deliveredAt || null };
  }

  function statusOf(outTradeNo) {
    var o = orders.get(outTradeNo);
    if (!o) return null;
    var s = { outTradeNo: o.outTradeNo, status: o.status, amount: PRICE };
    if (o.status === 'DELIVERED' && o.reportFile) { s.downloadUrl = downloadUrl(o); s.unlockUrl = unlockUrl(o); }
    if (o.status === 'REFUNDED') s.refunded = true;
    return s;
  }

  return {
    PRICE: PRICE,
    setGateway: setGateway,
    createOrder: createOrder,
    onNotification: onNotification,
    reconcile: reconcile,
    onRefundNotification: onRefundNotification,
    getDownload: getDownload,
    getEntitlement: getEntitlement,
    statusOf: statusOf,
    getLogs: function () { return logs.slice(); },
    notifyEventCount: function () { return notifyEvents.size; },
    reportsDir: reportsDir,
    persistPath: persistPath
  };
}

module.exports = { createOrderStore: createOrderStore, PRICE: PRICE, queryErrorText: queryErrorText };
