'use strict';
/**
 * 仅用于本地逻辑自测的模拟网关（MOCK）。
 * 不联网、不接真实资金、不调用任何支付网关、不产生真实订单、不写真实订单日志。
 * 严禁部署到生产或用于赛事「真实有效付款」；真实链路必须由控制台当前版本官方文档生成的集成代码注入。
 */
function parseRaw(raw) {
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch (e) { return {}; } }
  return raw || {};
}
function createMockGateway() {
  var state = new Map(); // outTradeNo -> {paid, cancelled, refunded, amount, queryFail}
  return {
    isMock: true,
    createOrder: function (o) {
      state.set(o.outTradeNo, { paid: false, cancelled: false, refunded: false,
                               amount: o.amount, queryFail: false });
      return { ok: true, payParams: { mock: true, outTradeNo: o.outTradeNo } };
    },
    _set: function (outTradeNo, patch) {
      var s = state.get(outTradeNo) || { amount: 9.9 };
      Object.assign(s, patch);
      state.set(outTradeNo, s);
    },
    _get: function (outTradeNo) { return state.get(outTradeNo); },
    verifyNotification: function (raw) {
      var n = parseRaw(raw).n;
      if (!n || n.sigOk === false) return { ok: false, sigOk: false, outTradeNo: n && n.outTradeNo };
      var s = state.get(n.outTradeNo);
      if (s) Object.assign(s, { paid: n.paid, cancelled: n.cancelled, refunded: n.refunded });
      return {
        ok: true, sigOk: true, outTradeNo: n.outTradeNo, notifyId: n.notifyId || null,
        amount: n.amount, appIdOk: n.appIdOk !== false, sellerOk: n.sellerOk !== false,
        tradeStatusOk: n.tradeStatusOk !== false, paid: !!n.paid,
        cancelled: !!n.cancelled, refunded: !!n.refunded, source: 'mock_notify'
      };
    },
    queryOrder: function (outTradeNo) {
      var s = state.get(outTradeNo);
      if (!s || s.queryFail) return { ok: false, source: 'mock_query' };
      return { ok: true, paid: !!s.paid, cancelled: !!s.cancelled, refunded: !!s.refunded,
               amount: s.amount, source: 'mock_query' };
    },
    refundNotification: function (raw) {
      var n = parseRaw(raw).n;
      if (!n || n.sigOk === false) return { ok: false };
      var s = state.get(n.outTradeNo);
      if (s) s.refunded = true;
      return { ok: true, outTradeNo: n.outTradeNo, source: 'mock_refund' };
    }
  };
}

module.exports = { createMockGateway: createMockGateway };
