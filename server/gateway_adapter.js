'use strict';
/**
 * 支付网关适配层（只定义契约，不含任何网关方法名、签名方式、通知规则、密钥）。
 *
 * 具体实现由「控制台当前版本官方文档」生成的集成代码注入，例如部署时提供：
 *   /app/server/alipay_gateway_impl.js  （不入库、不进工程包）
 * 然后：createGateway(require('./alipay_gateway_impl'))
 *
 * 必须实现 4 个方法，返回结构化通用字段（字段名与具体网关解耦）：
 *   createOrder({outTradeNo, amount, subject}) -> {ok, payParams}
 *   verifyNotification(raw) -> {ok, outTradeNo, amount, appIdOk, sellerOk, tradeStatusOk,
 *                               paid, cancelled, refunded, sigOk, source}
 *   queryOrder(outTradeNo) -> {ok, paid, cancelled, refunded, amount, source}
 *   refundNotification(raw) -> {ok, outTradeNo, source}
 *
 * 验签、appId/商家/业务订单号/金额/交易状态五项核对所需原始信息由实现提供；
 * 本层不预置任何支付宝具体参数，遵守「一律以控制台当前版本官方文档为准」。
 */
function createGateway(impl) {
  var required = ['createOrder', 'verifyNotification', 'queryOrder', 'refundNotification'];
  required.forEach(function (k) {
    if (!impl || typeof impl[k] !== 'function') {
      throw new Error('网关实现缺少方法：' + k);
    }
  });
  return impl;
}

module.exports = { createGateway: createGateway };
