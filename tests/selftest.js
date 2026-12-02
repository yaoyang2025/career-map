'use strict';
/**
 * 本地自检（纯逻辑 + 临时目录，不联网、不调用真实支付宝网关、不产生任何真实订单）。
 * 这些用例验证「服务端验签之后」的业务编排；SDK 验签本身由 server/index.js 调用真实
 * checkNotifySignV2，本地无沙箱凭据时不伪造验签结果、不冒充付款成功。
 *
 * 运行：node --test tests/selftest.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { Store, STATUS } = require(path.join(ROOT, 'server/store.js'));
const O = require(path.join(ROOT, 'server/order.js'));
const C = require(path.join(ROOT, 'server/config.js'));
const { generateReportFile, REPORT_DIR } = require(path.join(ROOT, 'server/report_file.js'));
const { buildReport } = require(path.join(ROOT, 'server/report.js'));

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'cm-selftest-')); }
function cfg() {
  return { ready: true, mode: 'sandbox', appId: 'TEST_APP_ID', sellerId: 'TEST_SELLER',
    sellerEmail: '', price: '9.90', gateway: C.SANDBOX_GATEWAY };
}
function notify(over) {
  return Object.assign({
    notify_type: 'trade_status_sync', notify_id: 'N1', sign_type: 'RSA2', sign: 'SIGN_VALUE',
    trade_no: 'ALIPAY_TRADE_1', app_id: 'TEST_APP_ID', out_trade_no: 'EM1',
    trade_status: 'TRADE_SUCCESS', total_amount: '9.90', seller_id: 'TEST_SELLER'
  }, over || {});
}
function makeOrder(dir, no) {
  const s = new Store(dir);
  s.createOrder(no || 'EM1', '操机 就业地图', '9.90');
  s.markPending(no || 'EM1');
  return s;
}
function deliverStub(order) { return { download_token: 'TOKEN_' + order.out_trade_no, report_path: '/tmp/report.html', degraded: [] }; }

test('配置：缺沙箱文件明确失败且不含密钥字段；沙箱/线上网关隔离', () => {
  const s = C.loadConfig();
  assert.equal(typeof s.ready, 'boolean');
  if (s.mode === 'sandbox' && !fs.existsSync(C.SANDBOX_FILE)) assert.equal(s.ready, false);
  const pub = C.publicSummary(Object.assign({ privateKey: 'SECRET_KEY' }, s));
  assert.equal(JSON.stringify(pub).includes('SECRET_KEY'), false);
  assert.equal(C.SANDBOX_GATEWAY.includes('sandbox'), true);
  assert.notEqual(C.SANDBOX_GATEWAY, C.PROD_GATEWAY);
});

test('金额定点比较：9.9 == 9.90，9.91 != 9.90，非法值拒绝', () => {
  assert.equal(O.amountEquals('9.9', '9.90'), true);
  assert.equal(O.amountEquals('9.90', '9.91'), false);
  assert.equal(O.amountEquals('9.90', 'abc'), false);
  assert.equal(O.normalizeAmountText('9.9'), '9.90');
});

test('五项核对：appId / 订单号 / 金额 / 商家 / 状态 任一不符都不发货', () => {
  const dir = tmp(), s = makeOrder(dir), o = s.get('EM1');
  const bad = [
    notify({ app_id: 'OTHER' }), notify({ out_trade_no: 'OTHER' }),
    notify({ total_amount: '1.00' }), notify({ seller_id: 'OTHER' })
  ];
  bad.forEach((p, i) => {
    const r = O.handleVerified(s, cfg(), p, deliverStub, 'notify');
    assert.equal(r.response, 'fail');
    assert.equal(r.delivered, false);
    assert.equal(s.get('EM1').status, i === 2 ? STATUS.AMOUNT_MISMATCH : STATUS.PENDING);
    s._updateRaw('EM1', { status: STATUS.PENDING }); // 复位
  });
  assert.equal(O.isPaidTradeNotification(notify({ trade_status: 'WAIT_BUYER_PAY' })), false);
  assert.equal(O.isPaidTradeNotification(notify({ out_biz_no: 'R1' })), false);
  assert.equal(O.isPaidTradeNotification(notify({ gmt_refund: '2026-12-01' })), false);
  assert.equal(O.isPaidTradeNotification(notify({ refund_fee: '9.90' })), false);
});

test('正常支付：验签后的通知只交付一次；重复 notify_id 与重复回调不重复发货', () => {
  const dir = tmp(), s = makeOrder(dir);
  let calls = 0;
  const deliver = o => { calls++; return deliverStub(o); };
  const r1 = O.handleVerified(s, cfg(), notify(), deliver, 'notify');
  assert.equal(r1.response, 'success'); assert.equal(r1.delivered, true); assert.equal(calls, 1);
  assert.equal(s.get('EM1').status, STATUS.DELIVERED);
  // 同一 notify_id 重复回调
  const r2 = O.handleVerified(s, cfg(), notify(), deliver, 'notify');
  assert.equal(r2.response, 'success'); assert.equal(r2.delivered, false); assert.equal(calls, 1);
  // 不同 notify_id 的重复回调
  const r3 = O.handleVerified(s, cfg(), notify({ notify_id: 'N2', trade_no: 'ALIPAY_TRADE_2' }), deliver, 'notify');
  assert.equal(r3.delivered, false); assert.equal(calls, 1);
});

test('用户取消 / 超时 / 金额不一致 / 非付款事件：都不发货', () => {
  const dir = tmp(), s = makeOrder(dir);
  s.cancel('EM1');
  assert.equal(s.get('EM1').status, STATUS.CANCELLED);
  let calls = 0; const deliver = o => { calls++; return deliverStub(o); };
  assert.equal(O.handleVerified(s, cfg(), notify(), deliver, 'notify').delivered, false);

  const s2 = makeOrder(tmp(), 'EM2');
  assert.equal(O.settleFromQuery(s2, cfg(), { ok: true, businessState: 'UNKNOWN' }, 'EM2', deliver).state, 'UNKNOWN');
  assert.equal(s2.get('EM2').status, STATUS.PENDING);
  s2.markExpired('EM2');
  assert.equal(s2.get('EM2').status, STATUS.EXPIRED);

  const s3 = makeOrder(tmp(), 'EM3');
  assert.equal(O.settleFromQuery(s3, cfg(), { ok: true, businessState: 'PAID', totalAmount: '1.00' }, 'EM3', deliver).state, 'MISMATCH');
  assert.equal(s3.get('EM3').status, STATUS.AMOUNT_MISMATCH);

  const s4 = makeOrder(tmp(), 'EM4');
  for (const p of [notify({ out_trade_no: 'EM4', trade_status: 'WAIT_BUYER_PAY', notify_id: 'A' }),
                   notify({ out_trade_no: 'EM4', trade_status: 'TRADE_CLOSED', notify_id: 'B' }),
                   notify({ out_trade_no: 'EM4', gmt_refund: '2026-12-01', refund_fee: '9.90', notify_id: 'C' })]) {
    assert.equal(O.handleVerified(s4, cfg(), p, deliver, 'notify').delivered, false);
  }
  assert.equal(calls, 0);
});

test('主动查单兜底：PAID 交付一次；WAIT_BUYER_PAY 保留 PENDING；CLOSED 取消', () => {
  const dir = tmp(), s = makeOrder(dir);
  let calls = 0; const deliver = o => { calls++; return deliverStub(o); };
  const paid = { ok: true, businessState: 'PAID', tradeNo: 'T1', totalAmount: '9.90', raw: { out_trade_no: 'EM1' } };
  assert.equal(O.settleFromQuery(s, cfg(), paid, 'EM1', deliver).delivered, true);
  assert.equal(O.settleFromQuery(s, cfg(), paid, 'EM1', deliver).delivered, false);
  assert.equal(calls, 1);

  const s2 = makeOrder(tmp(), 'EM5');
  assert.equal(O.settleFromQuery(s2, cfg(), { ok: true, businessState: 'PENDING_PAYMENT' }, 'EM5', deliver).state, 'PENDING_PAYMENT');
  assert.equal(s2.get('EM5').status, STATUS.PENDING);
  assert.equal(O.settleFromQuery(s2, cfg(), { ok: true, businessState: 'CLOSED' }, 'EM5', deliver).state, 'CLOSED');
  assert.equal(s2.get('EM5').status, STATUS.CANCELLED);
});

test('退款：只有确认成功才回收权益，回收后下载 token 失效', () => {
  const dir = tmp(), s = makeOrder(dir);
  O.handleVerified(s, cfg(), notify(), deliverStub, 'notify');
  assert.ok(s.resolveDownload('TOKEN_EM1'));
  assert.equal(O.confirmRefund(s, { code: '10000', fund_change: 'N' }, null, 'EM1', 'EM1-R1').refunded, false);
  assert.equal(s.get('EM1').status, STATUS.DELIVERED);
  assert.equal(O.confirmRefund(s, null, { refund_status: 'REFUND_SUCCESS' }, 'EM1', 'EM1-R1').refunded, true);
  assert.equal(s.get('EM1').status, STATUS.REFUNDED);
  assert.equal(s.get('EM1').download_token, null);
  assert.equal(s.resolveDownload('TOKEN_EM1'), null);
});

test('报告：付款核验通过后生成，含 5 板块与免责；未核验付款抛错', () => {
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/career_graph.json'), 'utf8'));
  const majors = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/majors.json'), 'utf8'));
  const occupations = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/occupations.json'), 'utf8'));
  const regionCsv = fs.readFileSync(path.join(ROOT, 'data/region_enterprises.csv'), 'utf8');
  assert.throws(() => buildReport({ graph, majors, occupations, regionCsv, subject: '操机', orderId: 'X', paidVerified: false }));
  const rep = buildReport({ graph, majors, occupations, regionCsv, subject: '操机', orderId: 'SELFTEST-REPORT', paidVerified: true });
  assert.deepEqual(Object.keys(rep.sections).sort(), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(rep.sections.b.available, false); // 分地区数据未提供，整板块降级
  assert.ok(rep.degraded.length >= 2);
  assert.ok(rep.disclaimers.ai.includes('非岗位消失预测'));
  assert.ok(rep.disclaimers.path.includes('非晋升承诺'));

  const out = generateReportFile({ out_trade_no: 'SELFTEST-RENDER', subject: '操机 就业地图', total_amount: '9.90' });
  const html = fs.readFileSync(out.report_path, 'utf8');
  for (const t of ['匹配结果清单', '中国分地区相关企业数量', '职业进阶地图', 'AI 暴露指数', '决策建议']) {
    assert.ok(html.includes(t), '报告缺板块：' + t);
  }
  assert.ok(html.includes('非岗位消失预测') && html.includes('非晋升承诺'));
  assert.ok(html.includes('分地区数据未提供'));
  assert.ok(out.download_token && out.degraded.length >= 2);
  fs.rmSync(out.report_path, { force: true }); // 清理自检产物，不留在交付包
});

test('订单日志脱敏：不含 sign / 私钥 / 买家账号', () => {
  const dir = tmp(), s = makeOrder(dir);
  O.handleVerified(s, cfg(), notify(), deliverStub, 'notify');
  s.log('test_event', { out_trade_no: 'EM1', sign: 'SHOULD_NOT_APPEAR', privateKey: 'SECRET', buyer_logon_id: '13800138000' });
  const log = fs.readFileSync(path.join(dir, 'orders.log'), 'utf8');
  for (const secret of ['SHOULD_NOT_APPEAR', 'SECRET', '13800138000']) {
    assert.equal(log.includes(secret), false, '日志泄露：' + secret);
  }
  assert.ok(log.includes('payment_verified'));
});
