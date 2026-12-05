'use strict';
/**
 * 把 report.js 产出的结构化内容渲染成可下载 HTML 报告。
 * 只在订单状态 VERIFIED → DELIVERED 时调用；不在此处生成文件之外任何权益。
 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function ul(items) {
  if (!items || !items.length) return '<p class="dim">（无）</p>';
  return '<ul>' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
}
function kv(label, value) {
  return '<div class="kv"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
}

function renderReportHtml(rep) {
  var a = rep.sections.a, b = rep.sections.b, c = rep.sections.c,
      d = rep.sections.d, e = rep.sections.e;

  // a) 匹配结果清单
  var aHtml = a.items.map(function (x) {
    return '<div class="item"><h4>' + esc(x.name) + '</h4>'
      + kv('节点 id', x.node_id)
      + kv('别名', (x.aliases || []).join(' / ') || '—')
      + kv('大典 / SOC 编码', x.code.available ? x.code.code : x.code.text)
      + kv('相近理由', x['相近理由'] || x.相近理由 || '—')
      + kv('来源', (x.source || '—') + ' · ' + (x.year || '—'))
      + '</div>';
  }).join('');

  // b) 分地区数据：三口径严格分开；未提供时整板块降级，绝不展示占位数字
  var bHtml;
  if (!b.available) {
    bHtml = '<div class="degrade">' + esc(b.text) + '</div>'
      + kv('口径', b.口径) + kv('说明', b.disclaimer);
  } else {
    bHtml = '<table><tr><th>地区</th><th>行业</th><th>年份</th><th>存续企业数（口径A）</th>'
      + '<th>岗位种类数（口径B）</th><th>在招职位数（口径C）</th></tr>'
      + b.rows.map(function (r) {
        return '<tr><td>' + esc(r.region) + '</td><td>' + esc(r.industry) + '</td>'
          + '<td>' + esc(r.year) + '</td><td>' + esc(r.存续企业数) + '</td>'
          + '<td>' + esc(r.岗位种类数) + '</td><td>' + esc(r.在招职位数) + '</td></tr>';
      }).join('') + '</table>'
      + '<p class="dim">' + esc(b.口径) + ' ｜ ' + esc(b.disclaimer) + '</p>';
  }

  // b-2) 分省岗位热度（图谱标注口径）：与统计口径分开展示，绝不混用
  var mapHtml = '';
  if (b.map && b.map.available) {
    var top = b.map.items.slice(0, 31);
    mapHtml = '<h3 class="sub">b-2) 分省岗位热度（图谱标注口径，非在招岗位数）</h3>'
      + '<table><tr><th>省份</th><th>相关岗位数（图谱口径）</th><th>热度指数（0–100）</th></tr>'
      + top.map(function (p) {
        return '<tr><td>' + esc(p.name) + '</td><td>' + esc(String(p.jobs)) + '</td><td>' + esc(String(p.heat)) + '</td></tr>';
      }).join('') + '</table>'
      + '<p class="dim">在招岗位数：未接入（本图只反映岗位节点的地域标注分布，不代表各地在招岗位数量）。</p>'
      + '<p class="dim">' + esc(b.map.note) + ' ｜ 来源：' + esc(b.map.source) + '</p>';
  }

  // c) 职业进阶地图
  var cHtml = c.chain
    ? '<h4>' + esc(c.chain.label) + '</h4>'
      + '<ol class="hops">' + c.hops.map(function (h) {
        return '<li><b>' + esc(h.name) + '</b>（' + esc(h.years) + '）<br>'
          + '<span>为什么走：</span>' + esc(h.why) + '<br>'
          + '<span>要补什么：</span>' + esc((h.skills || []).join('、') || '—') + '</li>';
      }).join('') + '</ol>'
      + '<p>未来方向：' + esc((c.future || []).join(' / ')) + '</p>'
      + '<p>相近职业：' + esc((c.ring || []).map(function (r) { return r.name; }).join(' / ')) + '</p>'
      + '<p class="dim">' + esc(c.interactive) + '</p>'
    : '<div class="degrade">未匹配到进阶链，仅给通用建议（未纳入统计口径）</div>';
  cHtml += '<p class="dim">' + esc(c.source) + ' · ' + esc(c.year) + ' ｜ ' + esc(c.disclaimer) + '</p>';

  // d) AI 暴露指数：只展示 renderRiskLine 产出的文案，兜底节点不可能出现数值
  var dHtml = '<table><tr><th>节点 / 岗位</th><th>暴露度或降级说明</th><th>来源 / 年份</th></tr>'
    + d.items.map(function (x) {
      return '<tr><td>' + esc(x.name) + '</td><td>' + esc(x.risk_line.text) + '</td>'
        + '<td>' + esc((x.source || '—') + ' · ' + (x.year || '—')) + '</td></tr>';
    }).join('') + '</table>'
    + '<p class="dim">' + esc(d.口径) + ' ｜ ' + esc(d.disclaimer) + '</p>';

  // e) 3 条决策建议
  var eHtml = e.items.map(function (x) {
    return '<div class="item"><h4>' + esc(x.for) + '</h4><p>' + esc(x.text) + '</p></div>';
  }).join('') + '<p class="dim">' + esc(e.口径) + ' ｜ ' + esc(e.disclaimer) + '</p>';

  var degraded = rep.degraded.length
    ? '<div class="degrade"><b>本单降级项（已写入脱敏订单日志）</b>' + ul(rep.degraded) + '</div>'
    : '';

  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + esc(rep.subject) + ' 就业地图</title><style>'
    + 'body{margin:0;background:#0f1220;color:#eef1ff;font:15px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}'
    + '.w{max-width:760px;margin:0 auto;padding:24px 18px 60px}h1{font-size:22px}h2{font-size:17px;margin-top:30px;border-left:3px solid #7c8cff;padding-left:10px}'
    + 'h4{margin:0 0 8px;font-size:15px}.item{background:#1b2036;border:1px solid #2b3254;border-radius:12px;padding:12px 14px;margin:10px 0}'
    + '.kv{font-size:13px;color:#9aa3c7;margin:3px 0}.kv b{color:#eef1ff;font-weight:500;margin-left:8px}'
    + 'table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0}th,td{border:1px solid #2b3254;padding:8px;text-align:left;vertical-align:top}'
    + 'th{background:#20264a;color:#9aa3c7}.hops li{margin:10px 0}.hops span{color:#ffb35c}'
    + '.dim{color:#9aa3c7;font-size:12px}.degrade{background:#2a2350;border:1px solid #4a3f7a;border-radius:12px;padding:12px 14px;color:#ffb35c;font-size:13px;margin:10px 0}'
    + 'ul{margin:6px 0;padding-left:20px}footer{margin-top:36px;border-top:1px dashed #2b3254;padding-top:12px;color:#9aa3c7;font-size:12px}'
    + '</style></head><body><div class="w">'
    + '<h1>《' + esc(rep.subject) + '》就业地图</h1>'
    + '<p class="dim">订单 ' + esc(rep.order_id) + ' ｜ 入口 ' + esc(rep.entry_kind) + ' ｜ 付款核验通过后即时生成</p>'
    + '<h2>a) 匹配结果清单</h2>' + aHtml + '<p class="dim">' + esc(a.source_note) + ' ｜ ' + esc(a.口径) + '</p>'
    + '<h2>b) 中国分地区相关企业数量</h2>' + bHtml + mapHtml
    + '<h2>c) 职业进阶地图</h2>' + cHtml
    + '<h2>d) AI 暴露指数 / 自动化概率</h2>' + dHtml
    + '<h2>e) 3 条决策建议</h2>' + eHtml
    + degraded
    + '<footer>' + esc(rep.disclaimers.ai) + '<br>' + esc(rep.disclaimers.path) + '<br>'
    + esc(rep.disclaimers.fallback) + '<br>' + esc(rep.disclaimers.region) + '<br>'
    + '静态预置数据，标注年份与统计口径；非实时在招数据。本文件绑定订单，下载需鉴权。'
    + '</footer></div></body></html>';
}

module.exports = { renderReportHtml: renderReportHtml, esc: esc };
