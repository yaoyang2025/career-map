'use strict';
/**
 * P1 服务端入口（Node 原生 http，零框架依赖）。
 *
 * 启动：node server/server.js   （默认 8080，可用 PORT 覆盖）
 * 静态：/web/*、/data/*、/server/graph.js（单一数据源）
 * API ：/api/config、/api/graph、/api/order/create、/api/pay/notify、
 *       /api/order/status、/api/order/reconcile、/api/pay/refund-notify、/api/report/download
 *
 * 网关实现：部署时提供 server/alipay_gateway_impl.js（不入库、不进工程包），
 * 由控制台当前版本官方文档生成的集成代码导出 4 个方法。
 * 未注入时 /api/order/create 返回 503 NOT_CONFIGURED，绝不模拟收银台、绝不伪造发货。
 */
var http = require('http');
var fs = require('fs');
var path = require('path');
var { createOrderStore } = require('./orders');
var { createGateway } = require('./gateway_adapter');
var { buildReport } = require('./report');
var { renderReportHtml } = require('./report_render');
var { freeLookup, premiumLookup } = require('./lookup');

var ROOT = path.join(__dirname, '..');
var PORT = Number(process.env.PORT || 8080);
var REGION_CSV = fs.readFileSync(path.join(ROOT, 'data/region_enterprises.csv'), 'utf8');
var GRAPH = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/career_graph.json'), 'utf8'));
var MAJORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/majors.json'), 'utf8'));
var OCCS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/occupations.json'), 'utf8'));
var SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/sources.json'), 'utf8'));

var IMPL_PATH = path.join(__dirname, 'alipay_gateway_impl.js');
var gateway = null, implRef = null;
if (fs.existsSync(IMPL_PATH)) {
  try {
    implRef = require(IMPL_PATH);
    // 凭据/依赖不齐时收款通道保持关闭，不对外显示可付款
    gateway = (implRef.isReady && implRef.isReady() === false) ? null : createGateway(implRef);
  } catch (e) { console.error('[gateway] 实现加载失败，收款通道保持关闭：' + e.message); }
}

var store = createOrderStore({
  reportsDir: path.join(ROOT, 'reports'),
  gateway: gateway,
  deliver: function (ctx) {
    // 付费内容与报告共用同一份投影：分省热度、链路、AI 暴露度都从这里取
    var prem = premiumLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: ctx.subject });
    var rep = buildReport({
      graph: GRAPH, majors: MAJORS, occupations: OCCS,
      regionCsv: REGION_CSV, sources: SOURCES, provinceData: prem.ok ? prem.provinces : null,
      subject: ctx.subject, orderId: ctx.outTradeNo, paidVerified: true
    });
    var file = path.join(ROOT, 'reports', ctx.outTradeNo + '.html');
    fs.writeFileSync(file, renderReportHtml(rep), 'utf8');
    return { file: file, degraded: rep.degraded };
  }
});
if (gateway) store.setGateway(gateway);

// 静态目录只开放前端资源；/data/ 不再整目录公开（career_graph.json 里有付费内容）
var STATIC_ROOTS = {
  '/web/': path.join(ROOT, 'web')
};
// 地图几何是公开地理数据，不含任何付费内容；白名单精确到文件
var STATIC_DATA = {
  '/data/china_provinces.json': path.join(ROOT, 'data/china_provinces.json')
};
var STATIC_FILES = {
  '/server/graph.js': path.join(ROOT, 'server/graph.js'),
  '/return': path.join(ROOT, 'web/return.html'), // 默认同步回跳 GET 路由（中性状态，不作发货依据）
  '/result': path.join(ROOT, 'web/result.html'), // 订单详情/报告页（只读本会话订单号）
  '/result.html': path.join(ROOT, 'web/result.html'),
  '/product': path.join(ROOT, 'web/product.html'), // 商品页：报告包含什么 + 价格 + 入口
  '/product.html': path.join(ROOT, 'web/product.html'),
  '/unlock': path.join(ROOT, 'web/unlock.html'), // 付费内容页：仅凭订单号 + token 拉取
  '/unlock.html': path.join(ROOT, 'web/unlock.html')
};

function sendJson(res, code, obj) {
  var body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}
function readBody(req) {
  return new Promise(function (resolve) {
    var chunks = [];
    req.on('data', function (c) { chunks.push(c); if (Buffer.concat(chunks).length > 1e6) req.destroy(); });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
  });
}
function serveStatic(req, res, urlPath) {
  var file = null;
  if (STATIC_FILES[urlPath]) file = STATIC_FILES[urlPath];
  else if (STATIC_DATA[urlPath]) file = STATIC_DATA[urlPath];
  else {
    for (var prefix in STATIC_ROOTS) {
      if (urlPath.indexOf(prefix) === 0) {
        var rel = urlPath.slice(prefix.length);
        file = path.resolve(STATIC_ROOTS[prefix], rel);
        if (file.indexOf(path.resolve(STATIC_ROOTS[prefix])) !== 0) file = null;
        break;
      }
    }
  }
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end('Not Found'); return;
  }
  var ext = path.extname(file);
  var types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
                '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
  var body = fs.readFileSync(file);
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Content-Length': body.length });
  res.end(body);
}

var server = http.createServer(async function (req, res) {
  var u = new URL(req.url, 'http://localhost');
  var p = u.pathname;
  try {
    if (p === '/api/health') return sendJson(res, 200, { ok: true, version: 'v2.13' });
    if (p === '/api/config') return sendJson(res, 200, {
      paymentReady: !!gateway, price: store.PRICE,
      configSummary: implRef && implRef.configSummary ? implRef.configSummary() : null,
      note: gateway ? '已注入网关实现且凭据齐全' : '网关实现或凭据未就绪，收款通道关闭（不模拟付款）'
    });
    // 免费层：只下发「相近职业 / 对口岗位」，不含链路、AI 暴露度、分省数据
    if (p === '/api/lookup' && req.method === 'POST') {
      var lb = await readBody(req);
      var ld = {}; try { ld = JSON.parse(lb || '{}'); } catch (e) {}
      var lr = freeLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: ld.q, price: store.PRICE });
      return sendJson(res, lr.ok ? 200 : 400, lr);
    }
    // 付费层：订单 DELIVERED + token 校验通过才下发链路 / AI / 分省地图
    if (p === '/api/unlock' && req.method === 'GET') {
      var ent = store.getEntitlement(u.searchParams.get('outTradeNo'), u.searchParams.get('token'));
      if (!ent) return sendJson(res, 403, { error: 'FORBIDDEN' });
      var pm = premiumLookup({ graph: GRAPH, majors: MAJORS, occupations: OCCS, subject: ent.subject });
      if (!pm.ok) return sendJson(res, 400, { error: pm.error });
      pm.order = ent;
      return sendJson(res, 200, pm);
    }

    if (p === '/api/order/create' && req.method === 'POST') {
      if (!gateway) return sendJson(res, 503, { error: 'NOT_CONFIGURED', reason: '网关实现未注入' });
      var body = await readBody(req);
      var data = {}; try { data = JSON.parse(body || '{}'); } catch (e) {}
      if (!data.subject || typeof data.subject !== 'string') return sendJson(res, 400, { error: 'BAD_SUBJECT' });
      var o = store.createOrder(data.subject);
      return sendJson(res, 200, o);
    }
    if (p === '/api/pay/notify' && req.method === 'POST') {
      if (!gateway) return sendJson(res, 503, { error: 'NOT_CONFIGURED' });
      var rawNotify = await readBody(req); // 原始 x-www-form-urlencoded 表单，不按 JSON 解析
      var nr = store.onNotification(rawNotify);
      // 验签失败 / 业务校验失败回 fail，其余（含 DUPLICATE、WAIT_BUYER_PAY）回 success
      var notifyText = (nr.status === 'REJECTED' || nr.status === 'AMOUNT_MISMATCH') ? 'fail' : 'success';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(notifyText);
    }
    if (p === '/api/order/reconcile' && req.method === 'POST') {
      if (!gateway) return sendJson(res, 503, { error: 'NOT_CONFIGURED' });
      var rb = await readBody(req); var rd = {}; try { rd = JSON.parse(rb || '{}'); } catch (e) {}
      return sendJson(res, 200, await store.reconcile(rd.outTradeNo));
    }
    if (p === '/api/pay/refund-notify' && req.method === 'POST') {
      if (!gateway) return sendJson(res, 503, { error: 'NOT_CONFIGURED' });
      var rawRefund = await readBody(req);
      var rr = store.onRefundNotification(rawRefund);
      var refundText = (rr.status === 'REJECTED' || rr.status === 'UNKNOWN_ORDER') ? 'fail' : 'success';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(refundText);
    }
    if (p === '/api/order/status' && req.method === 'GET') {
      var s = store.statusOf(u.searchParams.get('outTradeNo'));
      return sendJson(res, s ? 200 : 404, s || { error: 'UNKNOWN_ORDER' });
    }
    if (p === '/api/report/download' && req.method === 'GET') {
      var f = store.getDownload(u.searchParams.get('outTradeNo'), u.searchParams.get('token'));
      if (!f) return sendJson(res, 403, { error: 'FORBIDDEN' });
      var buf = fs.readFileSync(f);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="career-map-' + u.searchParams.get('outTradeNo') + '.html"',
        'Content-Length': buf.length
      });
      return res.end(buf);
    }
    if (req.method === 'GET') return serveStatic(req, res, p === '/' ? '/web/index.html' : p);
    return sendJson(res, 404, { error: 'NOT_FOUND' });
  } catch (e) {
    return sendJson(res, 500, { error: 'INTERNAL', reason: String(e && e.message || e).slice(0, 120) });
  }
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('[career-map] http://0.0.0.0:' + PORT + ' paymentReady=' + !!gateway);
});
module.exports = { server: server };
