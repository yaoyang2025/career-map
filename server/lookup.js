'use strict';
/**
 * 免费层 / 付费层内容投影。
 *
 * 硬约束（m02737）：
 *  - 免费层只给「相近职业 / 对口专业」：名称、相近在哪、转过去要补什么、定性地域提示。
 *    不含进阶链路、不含 AI 暴露度数值或定性趋势、不含分省数据。
 *  - 付费层（进阶链路 + AI 替代率 + 分省热度）只在订单 DELIVERED 且 token 校验通过后由
 *    /api/unlock 下发，前端拿不到未付款的这份数据（career_graph.json 也不再公开）。
 *  - 不编造统计数字：分省数据来自 geo.js 的图谱标注口径，附口径说明。
 */
var G = require('./graph.js');
var GEO = require('./geo.js');

var DISC_REGION_FREE = G.DISC_REGION + '；付费层另附「图谱标注口径」分省岗位热度（按岗位节点地域标注聚合，不是在招岗位数）';

var PAYWALL = {
  headline: '进阶路径 + AI 替代率 + 分省热度地图',
  bullets: [
    '3–4 跳进阶链路：每一跳为什么走、要补什么、大概多久',
    'AI 替代率 / 暴露度：只对有公开研究来源的节点给数值，其余给来源化定性趋势',
    '中国分省岗位热度地图：按省着色看岗位覆盖与热度（图谱标注口径，非在招岗位数）',
    '3 条决策建议 + 可下载的完整报告（绑定本订单）'
  ],
  note: '以上内容付款核验通过后由服务端下发；本页不含这些数据，前端也没有副本。'
};

function resolveAll(majors, occs, subject) {
  var r = G.resolveInput(majors, occs, subject);
  var fuzzy = null;
  if (r.kind === 'fuzzy') { fuzzy = r.candidate.name; r = G.resolveInput(majors, occs, fuzzy); }
  return { r: r, fuzzy: fuzzy };
}

function occupationItems(graph, occ) {
  var nodeId = occ.node || (graph.chains[0] && graph.chains[0].start);
  var sg = G.querySubgraph(graph, nodeId);
  var ring = sg.similar_to.filter(function (e) { return e.edge_kind === 'ring'; });
  var picked = ring.length ? ring : sg.similar_to.filter(function (e) { return e.edge_kind !== 'major_to_occupation'; });
  var nodes = G.uniqueNodes(picked.map(function (e) { return G.findNode(graph, e.peer); })).slice(0, 3);
  return nodes.map(function (n) {
    var e = picked.filter(function (x) { return x.peer === n.id; })[0] || {};
    return {
      name: n.name, node_id: n.id,
      why: e['相近理由'] || '同一任务族，可迁移经验为主',
      need: e['需补技能'] || '',
      region_hint: n.region_hint || ''
    };
  });
}

function majorItems(graph, majors, hit) {
  var ms = G.queryMajorSubgraph(graph, majors, hit);
  return ms.occupation_nodes.slice(0, 3).map(function (n) {
    return {
      name: n.label || n.name, node_id: n.id,
      why: '培养方案与职业任务对应（专业对口出口，非岗位数量统计）',
      need: '', region_hint: n.region_hint || ''
    };
  });
}

function chainOf(graph, r) {
  var id = r.kind === 'major' ? r.default_chain : r.chain;
  var ch = (graph.chains || []).filter(function (c) { return c.id === id; })[0] || null;
  return ch;
}

function freeLookup(ctx) {
  var subject = String(ctx.subject || '').trim();
  if (!subject) return { ok: false, error: 'BAD_SUBJECT' };
  var rr = resolveAll(ctx.majors, ctx.occupations, subject);
  var r = rr.r;
  if (!r || r.kind === 'empty') return { ok: false, error: 'BAD_SUBJECT' };

  var out = {
    ok: true, price: ctx.price, fuzzy: rr.fuzzy,
    paywall: PAYWALL,
    disclaimers: {
      ai: G.DISC_AI, path: G.DISC_PATH, region: DISC_REGION_FREE, fallback: G.DISC_FALLBACK
    }
  };
  if (r.kind === 'major') {
    var items = majorItems(ctx.graph, ctx.majors, r.hit);
    var ch = chainOf(ctx.graph, r);
    out.kind = 'major';
    out.subject = r.hit.name;
    out.entry_name = r.hit.name;
    out.title = r.hit.name + ' · ' + items.length + ' 个对口岗位';
    out.items = items;
    out.chain_hint = { label: ch ? ch.label : '', hops: ch ? ch.hops.length : 0, locked: true };
  } else {
    var occ = r.hit;
    var oitems = occupationItems(ctx.graph, occ);
    var och = chainOf(ctx.graph, r);
    out.kind = 'occupation';
    out.subject = occ.name;
    out.entry_name = occ.name;
    out.title = occ.name + ' · ' + oitems.length + ' 个相近职业 / 相近工作';
    out.items = oitems;
    out.chain_hint = { label: och ? och.label : '', hops: och ? och.hops.length : 0, locked: true };
  }
  out.ring = out.items.map(function (x) { return { node_id: x.node_id, name: x.name }; });
  return out;
}

function premiumLookup(ctx) {
  var subject = String(ctx.subject || '').trim();
  var rr = resolveAll(ctx.majors, ctx.occupations, subject);
  var r = rr.r;
  if (!r || r.kind === 'empty') return { ok: false, error: 'BAD_SUBJECT' };

  var items = r.kind === 'major'
    ? majorItems(ctx.graph, ctx.majors, r.hit)
    : occupationItems(ctx.graph, r.hit);
  var ch = chainOf(ctx.graph, r);
  var entryNode = r.kind === 'major'
    ? (ch && ch.hop_ids && G.findNode(ctx.graph, ch.hop_ids[0]))
    : G.findNode(ctx.graph, r.hit.node);

  var chainNodes = ch ? G.uniqueNodes((ch.hop_ids || []).map(function (id) { return G.findNode(ctx.graph, id); })) : [];
  var allNodes = G.uniqueNodes([].concat(entryNode ? [entryNode] : [], chainNodes,
    items.map(function (x) { return G.findNode(ctx.graph, x.node_id); })));

  var ai = allNodes.map(function (n) {
    var ex = G.renderAiExposure(n);
    return {
      name: n.name,
      value: ex.available ? ex.value : null,
      text: G.renderRiskLine(n).text,
      source: ex.available ? ex.source : (ex.trend_source || null),
      year: ex.year || n.ai_year || 2025,
      available: !!ex.available
    };
  });

  var provinces = GEO.computeProvinces(allNodes);

  return {
    ok: true,
    kind: r.kind,
    subject: r.name || (r.hit && r.hit.name) || subject,
    entry_name: r.kind === 'major' ? r.hit.name : r.hit.name,
    chain: ch ? {
      id: ch.id, label: ch.label,
      hops: (ch.hops || []).map(function (h) {
        return { name: h.name, why: h.why, skills: h.skills || [], years: h.years, ai_trend: h.ai_trend || null };
      }),
      future: ch.future || [], ring: (ch.ring || []).map(function (x) { return { id: x.id, name: x.name }; })
    } : null,
    items: items,
    ai: ai,
    provinces: provinces,
    suggestions: [
      { title: '填志愿 / 选专业', text: '把「专业 → 对口岗位 → 进阶链末端」当成一条 5 年路径看，优先选本地产业带里链路完整的方向；分省在招数据未接入前，不要据热度反推岗位数量。' },
      { title: '在职转岗', text: '先用相近职业卡片确认可迁移任务，再按首跳的「要补什么」做 1–2 年补齐；相近不等于可直接上岗。' },
      { title: '技能升级', text: '优先补「反而更值钱的能力」（异常判断、工艺取舍、系统规则、体验设计），把易被替代的标准任务交给工具。' }
    ],
    disclaimers: { ai: G.DISC_AI, path: G.DISC_PATH, region: DISC_REGION_FREE, fallback: G.DISC_FALLBACK },
    note: '进阶路径为常见成长路径示例，非晋升承诺；AI 暴露度为公开研究的暴露度评分，非岗位消失预测。'
  };
}

module.exports = { freeLookup: freeLookup, premiumLookup: premiumLookup, PAYWALL: PAYWALL };
