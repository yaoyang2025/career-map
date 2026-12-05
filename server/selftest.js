'use strict';
/**
 * 本地逻辑自测（MOCK，非支付宝沙箱真实订单、非真实付款、不产生任何资金流动）。
 * 用途：在官方网关凭据注入前，验证订单状态机/幂等/主动查单/退款回收/下载鉴权/日志脱敏的业务逻辑。
 * 真实链路自测必须在注入官方集成代码 + 沙箱/线上配置后由人类重跑，本文件结果不得冒充真实自测。
 *
 * 运行：node server/selftest.js
 */
var fs = require('fs');
var path = require('path');
var { createOrderStore, PRICE } = require('./orders');
var { freeLookup, premiumLookup } = require('./lookup');
var { createMockGateway } = require('./mock_gateway');
var { buildReport } = require('./report');
var { renderReportHtml } = require('./report_render');

var A = function (c, m) { if (!c) throw new Error('ASSERT: ' + m); };
var ROOT = path.join(__dirname, '..');
var TMP = path.join(ROOT, '.selftest_reports');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
var GRAPH = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/career_graph.json'), 'utf8'));
var MAJORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/majors.json'), 'utf8'));
var OCCS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/occupations.json'), 'utf8'));
var REGION = fs.readFileSync(path.join(ROOT, 'data/region_enterprises.csv'), 'utf8');

var seq = 0;
function mk(persistPath) {
  var p = persistPath || path.join(TMP, 'orders_' + (++seq) + '.json');
  var gw = createMockGateway();
  var store = createOrderStore({
    reportsDir: TMP, persistPath: p, gateway: gw,
    deliver: function (ctx) {
      var rep = buildReport({ graph: GRAPH, majors: MAJORS, occupations: OCCS,
        regionCsv: REGION, subject: ctx.subject, orderId: ctx.outTradeNo, paidVerified: true });
      var f = path.join(TMP, ctx.outTradeNo + '.html');
      fs.writeFileSync(f, renderReportHtml(rep), 'utf8');
      return { file: f, degraded: rep.degraded };
    }
  });
  return { gw: gw, store: store, persistPath: p };
}
function notify(gw, o) {
  return JSON.stringify({ n: Object.assign({ sigOk: true, appIdOk: true, sellerOk: true,
    tradeStatusOk: true, paid: true, cancelled: false, refunded: false, amount: PRICE }, o) });
}

var results = [];
async function run(name, fn) { await fn(); results.push(name); console.log('PASS', name); }

(async function () {
  // 1) 正常支付 → 服务端核验 → 报告生成 → 绑定订单下载链接
  await run('正常支付：验签+五项核对→DELIVERED→报告可下载', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    var r = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    A(r.status === 'DELIVERED', '状态应 DELIVERED');
    var s = x.store.statusOf(o.outTradeNo);
    A(s.downloadUrl, '返回绑定订单的下载链接');
    var token = new URL('http://x' + s.downloadUrl).searchParams.get('token');
    A(!x.store.getDownload(o.outTradeNo, 'wrong-token'), '错误 token 必须拒绝');
    var f = x.store.getDownload(o.outTradeNo, token);
    A(f && fs.existsSync(f), '报告文件存在');
    var html = fs.readFileSync(f, 'utf8');
    ['a) 匹配结果清单', 'b) 中国分地区相关企业数量', 'c) 职业进阶地图',
     'd) AI 暴露指数 / 自动化概率', 'e) 3 条决策建议'].forEach(function (t) {
      A(html.indexOf(t) >= 0, '报告含板块 ' + t);
    });
    A(html.indexOf('非岗位消失预测') >= 0 && html.indexOf('非晋升承诺') >= 0, '免责齐全');
    A(html.indexOf('分地区数据未提供') >= 0, '板块 b 降级不展示占位数字');
    A(!/stat_A_placeholder|placeholder_\d/.test(html), '报告无占位值');
  });

  // 2) 重复回调：只交付一次权益
  await run('重复回调：DUPLICATE 不重复发货/不重复生成文件', async function () {
    var x = mk(), o = x.store.createOrder('会计学');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    var before = fs.readdirSync(TMP).filter(function (f) { return f.indexOf(o.outTradeNo) === 0; }).length;
    var r2 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    var r3 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    A(r2.status === 'DUPLICATE' && r3.status === 'DUPLICATE', '重复回调标记 DUPLICATE');
    var after = fs.readdirSync(TMP).filter(function (f) { return f.indexOf(o.outTradeNo) === 0; }).length;
    A(before === 1 && after === 1, '报告文件只生成一次');
    A(x.store.getLogs().filter(function (l) { return l.status === 'DELIVERED'; }).length === 1, '只有一次 DELIVERED');
  });

  // 3) 用户取消：不发货
  await run('用户取消：CANCELLED 不发货', async function () {
    var x = mk(), o = x.store.createOrder('客服');
    var r = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, paid: false, cancelled: true }));
    A(r.status === 'CANCELLED', '状态 CANCELLED');
    A(x.store.statusOf(o.outTradeNo).status === 'CANCELLED', '无下载链接');
    A(!x.store.getDownload(o.outTradeNo, 'any'), '下载鉴权拒绝');
  });

  // 4) 通知延迟 / 超时：主动查单核验后再发货（reconcile 异步）
  await run('通知延迟：reconcile 主动查单→核验后发货', async function () {
    var x = mk(), o = x.store.createOrder('物联网工程');
    x.gw._set(o.outTradeNo, { paid: true, cancelled: false, refunded: false, amount: PRICE });
    var r = await x.store.reconcile(o.outTradeNo);
    A(r.status === 'DELIVERED', '查单确认已付后发货');
    A(x.store.getLogs().some(function (l) { return l.status === 'VERIFIED' && l.source === 'query'; }), '核验来源=query');
  });
  await run('超时未支付：查单未付→EXPIRED 不发货', async function () {
    var x = mk(), o = x.store.createOrder('平面设计');
    x.gw._set(o.outTradeNo, { paid: false, queryFail: false });
    var r = await x.store.reconcile(o.outTradeNo);
    A(r.status === 'EXPIRED', 'EXPIRED');
  });

  // 5) 金额不一致 / 验签失败：不发货并告警
  await run('金额不一致：AMOUNT_MISMATCH 不发货', async function () {
    var x = mk(), o = x.store.createOrder('市场营销');
    var r = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, amount: 0.01 }));
    A(r.status === 'AMOUNT_MISMATCH', 'AMOUNT_MISMATCH');
    A(!x.store.getDownload(o.outTradeNo, 'any'), '下载鉴权拒绝');
  });
  await run('验签失败：REJECTED 不发货', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    var r = x.store.onNotification(JSON.stringify({ n: { outTradeNo: o.outTradeNo, sigOk: false } }));
    A(r.status === 'REJECTED', 'REJECTED');
  });

  // 6) 退款后权益回收
  await run('退款：REFUNDED 报告删除+下载失效', async function () {
    var x = mk(), o = x.store.createOrder('工业互联网工程');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    var s2 = x.store.statusOf(o.outTradeNo);
    var token = new URL('http://x' + s2.downloadUrl).searchParams.get('token');
    A(x.store.getDownload(o.outTradeNo, token), '退款前可下载');
    var r = x.store.onRefundNotification(JSON.stringify({ n: { outTradeNo: o.outTradeNo, sigOk: true } }));
    A(r.status === 'REFUNDED', 'REFUNDED');
    A(!x.store.getDownload(o.outTradeNo, token), '退款后下载失效');
    A(x.store.statusOf(o.outTradeNo).refunded === true, '前端可回退为已退款');
    A(!fs.existsSync(path.join(TMP, o.outTradeNo + '.html')), '报告文件已回收');
  });

  // 7) 日志脱敏
  await run('订单日志脱敏：无密钥/无查询词/仅规定字段', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    x.store.getLogs().forEach(function (l) {
      var keys = Object.keys(l).sort().join(',');
      A(!/secret|private|key|token|phone|email|name/i.test(keys), '字段名不含敏感项: ' + keys);
      A(JSON.stringify(l).indexOf('操机') < 0, '不含用户查询词');
      A(typeof l.amount === 'number' && l.amount === PRICE, '金额固定');
    });
  });

  // 8) 持久化：服务重启不丢单，下载权益仍有效
  await run('持久化：重启后订单/报告/下载 token 全部恢复', async function () {
    var x = mk(), o = x.store.createOrder('物联网工程');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-RESTART-1' }));
    var s1 = x.store.statusOf(o.outTradeNo);
    var token = new URL('http://x' + s1.downloadUrl).searchParams.get('token');
    var y = mk(x.persistPath); // 模拟进程重启，读同一持久化文件
    A(y.store.statusOf(o.outTradeNo).status === 'DELIVERED', '重启后状态仍 DELIVERED');
    A(y.store.getDownload(o.outTradeNo, token), '重启后下载鉴权仍通过');
    A(y.store.notifyEventCount() >= 1, '通知事件表已持久化');
  });

  // 9) 退款后重复回调 / 延迟查单不得复活权益
  await run('退款后：重复回调与主动查单均不复活权益', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-PAY-1' }));
    var token = new URL('http://x' + x.store.statusOf(o.outTradeNo).downloadUrl).searchParams.get('token');
    x.store.onRefundNotification(JSON.stringify({ n: { outTradeNo: o.outTradeNo, sigOk: true } }));
    A(x.store.statusOf(o.outTradeNo).status === 'REFUNDED', '已退款');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-PAY-1' }));
    A(x.store.statusOf(o.outTradeNo).status === 'REFUNDED', '同一通知重放不复活');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-PAY-2' }));
    A(x.store.statusOf(o.outTradeNo).status === 'REFUNDED', '新通知重放不复活');
    x.gw._set(o.outTradeNo, { paid: true, amount: PRICE });
    var r = await x.store.reconcile(o.outTradeNo);
    A(r.status === 'REFUNDED', '主动查单确认已付也不复活');
    A(!x.store.getDownload(o.outTradeNo, token), '下载仍失效');
    A(!fs.existsSync(path.join(TMP, o.outTradeNo + '.html')), '报告文件未被重新生成');
  });

  // 10) 已交付订单：后续延迟 / 取消 / 金额异常通知不得回收权益（只有退款能回收）
  await run('已交付订单：后续异常通知不回收权益，退款才回收', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    var r1 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-DEL-1' }));
    A(r1.status === 'DELIVERED', '先正常交付');
    var token = new URL('http://x' + x.store.statusOf(o.outTradeNo).downloadUrl).searchParams.get('token');
    var r2 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, amount: 0.01, notifyId: 'NID-DEL-2' }));
    A(r2.status === 'DUPLICATE', '金额异常通知应被忽略并回放原权益，实际 ' + r2.status);
    var r3 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, paid: false, cancelled: true, notifyId: 'NID-DEL-3' }));
    A(r3.status === 'DUPLICATE', '取消通知应被忽略，实际 ' + r3.status);
    A(x.store.statusOf(o.outTradeNo).status === 'DELIVERED', '状态仍 DELIVERED');
    A(x.store.getDownload(o.outTradeNo, token), '下载权益仍在');
    A(x.store.getLogs().some(function (l) { return l.status === 'IGNORED_AFTER_DELIVERY'; }), '已记录忽略日志');
    var r4 = x.store.onRefundNotification(JSON.stringify({ n: { outTradeNo: o.outTradeNo, sigOk: true } }));
    A(r4.status === 'REFUNDED' && !x.store.getDownload(o.outTradeNo, token), '退款仍可回收权益');
  });

  // 11) 主动查单：查询异常保持未决（不误标 EXPIRED）+ 同一订单限流，恢复后可正常发货
  await run('主动查单：查询异常不误标 EXPIRED，限流生效，恢复后发货', async function () {
    var x = mk(), o = x.store.createOrder('物联网工程');
    x.gw._set(o.outTradeNo, { paid: true, amount: PRICE, queryFail: true });
    var r1 = await x.store.reconcile(o.outTradeNo);
    A(r1.status === 'PENDING_UNCERTAIN', '查询异常应保持未决，实际 ' + r1.status);
    A(x.store.statusOf(o.outTradeNo).status !== 'EXPIRED', '不得把「没查到」当「没付款」');
    var r2 = await x.store.reconcile(o.outTradeNo);
    A(r2.throttled === true, '3 秒内重复查单应被限流');
    x.gw._set(o.outTradeNo, { queryFail: false });
    var r3 = await x.store.reconcile(o.outTradeNo, { force: true });
    A(r3.status === 'DELIVERED', '查询恢复后应正常发货，实际 ' + r3.status);
    A(x.store.getLogs().some(function (l) { return l.status === 'PENDING_UNCERTAIN' && l.source === 'query'; }), '已记录 PENDING_UNCERTAIN');
  });

  // 12b) 查单失败要能看见原因：错误码/错误文本透出到响应与日志，但不含密钥、长度受限
  await run('查单失败诊断：错误码透出（脱敏、截断），限流不吞诊断', async function () {
    var ordersMod = require('./orders');
    var text = ordersMod.queryErrorText({ error: { code: '40004', subCode: 'ACQ.TRADE_NOT_EXIST', subMsg: '交易不存在' } });
    A(text.indexOf('ACQ.TRADE_NOT_EXIST') >= 0, '诊断文本应包含 sub_code，实际 ' + text);
    A(ordersMod.queryErrorText({}) === '' && ordersMod.queryErrorText(null) === '', '无错误对象时不应编造文本');
    A(ordersMod.queryErrorText({ error: { subMsg: 'x'.repeat(500) } }).length <= 160, '诊断文本必须截断');

    var x = mk(), o = x.store.createOrder('会计学');
    x.store.setGateway({
      queryOrder: async function () {
        return { ok: false, source: 'query_failed', error: { code: '40004', subCode: 'ACQ.SYSTEM_ERROR', subMsg: '系统繁忙' } };
      }
    });
    var r = await x.store.reconcile(o.outTradeNo, { force: true });
    A(r.status === 'PENDING_UNCERTAIN', '查单失败仍应保持未决，实际 ' + r.status);
    A(typeof r.detail === 'string' && r.detail.indexOf('ACQ.SYSTEM_ERROR') >= 0, '响应应带 detail，实际 ' + JSON.stringify(r));
    var log = x.store.getLogs().filter(function (l) { return l.status === 'PENDING_UNCERTAIN'; }).pop();
    A(log && log.detail && log.detail.indexOf('ACQ.SYSTEM_ERROR') >= 0, '日志应记录 detail');
    A(!/PRIVATE KEY|BEGIN RSA/.test(JSON.stringify(r) + JSON.stringify(log)), '诊断信息不得包含密钥');
  });

  // 13) 网关查询响应映射：camelCase（SDK exec 实际形状）与 snake_case 都要认出金额/订单号/状态
  await run('网关查询响应映射：camelCase 与 snake_case 等价识别', async function () {
    var gwImpl = require('./alipay_gateway_impl');
    var camel = gwImpl.__mapQueryResponse({ code: '10000', outTradeNo: 'PMMX1', totalAmount: '9.90', tradeStatus: 'TRADE_SUCCESS' }, 'PMMX1');
    A(camel.ok && camel.paid && camel.amount === '9.90' && camel.outTradeNoOk === true, 'camelCase 应识别为已付且订单号一致，实际 ' + JSON.stringify(camel));
    var snake = gwImpl.__mapQueryResponse({ code: '10000', out_trade_no: 'PMMX1', total_amount: '9.90', trade_status: 'TRADE_FINISHED' }, 'PMMX1');
    A(snake.paid && snake.amount === '9.90', 'snake_case 同样要能识别');
    var other = gwImpl.__mapQueryResponse({ code: '10000', outTradeNo: 'OTHER', totalAmount: '9.90', tradeStatus: 'TRADE_SUCCESS' }, 'PMMX1');
    A(other.outTradeNoOk === false, '订单号不一致必须能被发现');
    var closed = gwImpl.__mapQueryResponse({ code: '10000', outTradeNo: 'PMMX1', totalAmount: '9.90', tradeStatus: 'TRADE_CLOSED' }, 'PMMX1');
    A(closed.cancelled && !closed.paid, 'TRADE_CLOSED 应判为已关闭');
    A(gwImpl.__normalizeAmountText('9.9') === '9.90' && gwImpl.__normalizeAmountText('9.90') === '9.90', '金额归一化必须两位小数');
  });
  // 14) 已交付后：主动查单发现「交易关闭/退款」必须回收权益；未退款时保持可用
  await run('已交付订单：主动查单发现退款才回收权益', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    var r1 = x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo, notifyId: 'NID-RF-1' }));
    A(r1.status === 'DELIVERED', '先正常交付');
    var token = new URL('http://x' + x.store.statusOf(o.outTradeNo).downloadUrl).searchParams.get('token');
    var r2 = await x.store.reconcile(o.outTradeNo, { force: true });
    A(r2.status === 'DUPLICATE', '未退款时查单应保持交付，实际 ' + r2.status);
    A(x.store.getDownload(o.outTradeNo, token), '未退款时仍可下载');
    x.gw._set(o.outTradeNo, { cancelled: true, paid: false });
    var r3 = await x.store.reconcile(o.outTradeNo, { force: true });
    A(r3.status === 'REFUNDED', '交付后交易关闭应回收权益，实际 ' + r3.status);
    A(!x.store.getDownload(o.outTradeNo, token), '退款后下载失效');
    A(!fs.existsSync(path.join(TMP, o.outTradeNo + '.html')), '退款后报告文件已删除');
    A(x.store.getLogs().some(function (l) { return l.status === 'REFUNDED' && l.reason === 'TRADE_CLOSED_AFTER_DELIVERY'; }), '已记录交付后关闭');
  });
  // 12) 未核验付款禁止生成报告
  await run('未核验付款：buildReport 直接抛错', async function () {
    var threw = false;
    try { buildReport({ graph: GRAPH, majors: MAJORS, occupations: OCCS, regionCsv: REGION,
      subject: '操机', orderId: 'X', paidVerified: false }); } catch (e) { threw = true; }
    A(threw, 'paidVerified=false 应拒绝');
  });


  // 15) 免费层只给「相近职业 / 对口岗位」，不得夹带进阶链路、AI 暴露度、分省数据
  await run('免费层投影：只有相近职业/对口岗位，无链路/无 AI/无分省', async function () {
    ['操机', '物联网工程'].forEach(function (q) {
      var free = freeLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: q, price: PRICE });
      A(free.ok, q + ' 应命中');
      A(free.items.length > 0 && free.items.length <= 3, q + ' 免费层给 1–3 个结果，实际 ' + free.items.length);
      A(free.price === PRICE, '价格必须由服务端下发');
      A(!free.chain && !free.ai && !free.provinces, '免费层不得含链路/AI/分省对象');
      A(typeof free.chain_hint.hops === 'number' && free.chain_hint.hops >= 1, '免费层只能给跳数，不给内容');
      A(free.chain_hint && free.chain_hint.locked === true, '链路必须标记为锁定');
      A(JSON.stringify(free).indexOf('替代风险') < 0, '免费层不得含 AI 风险文案');
      A(JSON.stringify(free.items).indexOf('ai_exposure') < 0, '免费层不得含暴露度字段');
      A(free.items.every(function (x) { return x.value === undefined && x.exposure === undefined; }), '免费层条目不得带数值');
    });
  });

  // 16) 付费内容鉴权：只有 DELIVERED + token 匹配才可获取；退款后立刻失效
  await run('付费内容鉴权：未付款/错 token 403，退款后立即失效', async function () {
    var x = mk(), o = x.store.createOrder('操机');
    A(!x.store.getEntitlement(o.outTradeNo, 'any'), '未付款不得发权益');
    x.store.onNotification(notify(x.gw, { outTradeNo: o.outTradeNo }));
    var s = x.store.statusOf(o.outTradeNo);
    A(s.status === 'DELIVERED', '先正常交付');
    A(typeof s.unlockUrl === 'string' && s.unlockUrl.indexOf('/unlock?outTradeNo=') === 0, 'DELIVERED 状态必须带 unlockUrl');
    var token = new URL('http://x' + s.downloadUrl).searchParams.get('token');
    A(!x.store.getEntitlement(o.outTradeNo, 'bad-token'), '错误 token 必须拒绝');
    A(!x.store.getEntitlement('NOT-EXIST', token), '不存在订单必须拒绝');
    var ent = x.store.getEntitlement(o.outTradeNo, token);
    A(ent && ent.subject === '操机', 'token 正确才返回订单摘要');

    var prem = premiumLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: ent.subject });
    A(prem.ok, '付费层应可生成');
    A(prem.chain && prem.chain.hops.length >= 1, '付费层包含进阶链路');
    A(prem.ai.length >= 1, '付费层包含 AI 条目');
    A(prem.provinces.available && prem.provinces.items.length >= 31, '分省数据必须覆盖 31 个省级区划');
    A(prem.provinces.note.indexOf('不是统计局在招岗位数') >= 0, '分省数据必须带口径说明');
    A(prem.provinces.items.every(function (p) { return typeof p.jobs === 'number' && p.heat >= 0 && p.heat <= 100; }), '分省数值必须是 0–100 的整数指数');

    x.store.onRefundNotification(JSON.stringify({ n: { outTradeNo: o.outTradeNo, sigOk: true } }));
    A(!x.store.getEntitlement(o.outTradeNo, token), '退款后付费内容不可再取');
    A(!x.store.statusOf(o.outTradeNo).unlockUrl, '退款后不再下发 unlockUrl');
  });

  // 17) 报告 b 板块：统计口径未接入时附「图谱标注口径」分省热度，且与统计口径分开标注
  await run('报告：附图谱口径分省热度并标注非统计数字', async function () {
    var prem = premiumLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: '会计学' });
    var rep = buildReport({ graph: GRAPH, majors: MAJORS, occupations: OCCS, regionCsv: REGION,
      subject: '会计学', orderId: 'X-RPT', paidVerified: true, provinceData: prem.provinces });
    A(rep.sections.b.map && rep.sections.b.map.available, '报告 b 板块应附分省热度');
    var html = renderReportHtml(rep);
    A(html.indexOf('b-2) 分省岗位热度') >= 0, '报告应渲染分省热度小节');
    A(html.indexOf('不是统计局在招岗位数') >= 0, '报告必须标注非统计数字');
    A(html.indexOf('在招岗位数：未接入') >= 0, '报告必须明确在招数据未接入');
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\nSELFTEST(MOCK) PASS ' + results.length + '/' + results.length
    + ' —— 逻辑层自测，非支付宝沙箱真实订单、非真实付款、不冒充赛事真实自测。');
})().catch(function (e) {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.error('SELFTEST FAILED:', e.message);
  process.exit(1);
});
