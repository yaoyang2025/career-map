'use strict';
/**
 * 报告内容生成（纯函数，不落盘、不发下载链接）。
 * 由 P1 服务端在「验签 + 主动查单 + 幂等落库」通过后调用，再把结果渲染成文件并绑定订单。
 * 严禁在付款核验前调用；严禁把占位值 / 待补录编码 / 未纳入统计口径评分当真实结论输出。
 *
 * v2.2：板块 a) 每条结果带 node_id；板块 d) 全部按 id 反查节点，不再用 findByName 名字包含匹配。
 */
var G = require('./graph.js');

function parseCsv(text) {
  var lines = String(text || '').trim().split(/\r?\n/);
  if (!lines.length) return [];
  var head = lines[0].split(',');
  return lines.slice(1).map(function (line) {
    var cells = line.split(','), row = {};
    head.forEach(function (h, i) { row[h] = cells[i] === undefined ? '' : cells[i]; });
    return row;
  });
}

function buildReport(ctx) {
  if (!ctx.paidVerified) throw new Error('报告仅在服务端付款核验通过后生成');
  var graph = ctx.graph, majors = ctx.majors, occupations = ctx.occupations;
  var resolved = G.resolveInput(majors, occupations, ctx.subject);
  if (resolved.kind === 'fuzzy') {
    resolved = G.resolveInput(majors, occupations, resolved.candidate.name);
  }
  var degraded = [];

  // 板块 a) 匹配结果清单
  var list = [], sourceNote = '';
  if (resolved.kind === 'major') {
    var ms = G.queryMajorSubgraph(graph, majors, resolved.hit);
    list = ms.occupation_nodes.map(function (n) {
      return { name: n.label || n.name, node_id: n.id, aliases: n.aliases, code: G.renderCode(n),
               相近理由: '培养方案与职业任务对应（专业对口出口，非岗位数量统计）',
               source: 'majors.json to_occupations[].node（id 直连）+ 职业分类大典 2022', year: 2025 };
    });
    sourceNote = '专业入口：' + resolved.hit.name + ' → ' + ms.default_chain;
    if (!ms.chain) degraded.push('专业默认链缺失');
  } else {
    var occ = resolved.hit || { name: ctx.subject, chain: null, node: null };
    var sg = G.querySubgraph(graph, occ.node || (graph.chains[0] && graph.chains[0].start));
    var ringEdges = sg.similar_to.filter(function (e) { return e.edge_kind === 'ring'; });
    var picked = ringEdges.length ? ringEdges : sg.similar_to.filter(function (e) {
      return e.edge_kind !== 'major_to_occupation';
    });
    list = G.uniqueNodes(picked.map(function (e) { return G.findNode(graph, e.peer); }))
      .slice(0, 6).map(function (n) {
        var e = picked.find(function (x) { return x.peer === n.id; }) || {};
        return { name: n.name, node_id: n.id, aliases: n.aliases,
                 code: G.renderCode(n), 相近理由: e['相近理由'],
                 需补技能: e['需补技能'], source: e.source, year: e.year };
      });
    sourceNote = '职业入口：' + occ.name + ' → ' + (occ.chain || '通用建议');
    if (sg.fallback) degraded.push('未覆盖职业，走通用建议兜底');
  }
  var a = { title: 'a) 匹配结果清单', items: list, source_note: sourceNote,
            口径: '职业/岗位名称归一；节点按 id 绑定；编码待补录；非在招职位数',
            disclaimer: G.DISC_FALLBACK };
  if (list.some(function (x) { return !x.code.available; })) degraded.push('大典 / SOC 编码待补录');

  // 板块 b) 分地区相关企业数量
  var b = G.renderRegionBlock(parseCsv(ctx.regionCsv));
  b.title = 'b) 中国分地区相关企业数量（省 / 直辖市粒度）';
  // 统计口径未接入时，追加「图谱标注口径」的分省岗位热度（非统计数字，单独标注）
  b.map = ctx.provinceData || null;
  if (!b.available) degraded.push('分地区真实统计数字待补录，统计口径板块已降级（另附图谱标注口径分省热度）');
  if (b.map && b.map.available) b.map_note = b.map.note;

  // 板块 c) 职业进阶地图
  var chain = null;
  if (resolved.kind === 'major') {
    chain = (graph.chains || []).find(function (c) { return c.id === resolved.default_chain; });
  } else {
    chain = (graph.chains || []).find(function (c) { return c.id === resolved.chain; });
  }
  var c = {
    title: 'c) 职业进阶地图',
    chain: chain || null,
    hops: chain ? chain.hops : [],
    future: chain ? chain.future : [],
    ring: chain ? chain.ring : [],
    interactive: '以当前节点为起点沿 advances_to 取 3–4 跳；点击相近职业可切换起点并重算链路（server/graph.js querySubgraph）',
    source: graph.meta.generated_by + ' + 人工离线归纳进阶边表', year: 2025,
    口径: '常见成长路径示例', disclaimer: G.DISC_PATH
  };
  if (!chain) degraded.push('未匹配到进阶链，板块 c 仅给通用建议');

  // 板块 d) AI 暴露指数 / 自动化概率：全部按 node_id 精确取，杜绝名字包含匹配错位
  var dNodes = G.uniqueNodes([].concat(
    chain ? chain.hop_ids.map(function (id) { return G.findNode(graph, id); }) : [],
    list.map(function (x) { return G.findNode(graph, x.node_id); })
  ));
  var dItems = dNodes.map(function (n) {
    return { name: n.name, exposure: G.renderAiExposure(n),
             risk_line: G.renderRiskLine(n),
             source: n.ai_source || n.ai_trend_source || null, year: n.ai_year || 2025 };
  });
  var d = { title: 'd) 每个节点 / 岗位的 AI 暴露指数或自动化概率', items: dItems,
            口径: '仅 ai_exposure.csv 命中的节点展示数值；其余仅展示公开研究定性趋势，不展示自算评分',
            disclaimer: G.DISC_AI };
  if (dItems.some(function (x) { return !x.exposure.available; })) degraded.push('部分节点 AI 暴露度未纳入统计口径，已标注');

  // 板块 e) 3 条决策建议
  var e = { title: 'e) 3 条决策建议', items: [
    { for: '高考填志愿', text: '把「专业 → 对口岗位 → 进阶链末端」当成一条 5 年路径看，优先选本地产业带里链路完整的方向；分地区数据未提供前，不要据企业数量反推岗位数量。' },
    { for: '转岗', text: '先用相近职业卡片确认可迁移任务，再按首跳的「需补技能」做 1–2 年补齐；相近不等于可直接上岗，转岗门槛按边表标注。' },
    { for: '技能升级', text: '优先补「反而更值钱的能力」（异常判断、工艺取舍、系统规则、体验设计），把易被替代的标准任务交给工具；路径为示例，非晋升承诺。' }
  ], 口径: '基于静态图谱与公开研究的通用决策建议，未纳入统计口径',
    disclaimer: G.DISC_PATH + ' ｜ ' + G.DISC_AI };

  return {
    order_id: ctx.orderId, subject: ctx.subject, entry_kind: resolved.kind,
    sections: { a: a, b: b, c: c, d: d, e: e },
    degraded: degraded,
    disclaimers: { ai: G.DISC_AI, path: G.DISC_PATH, fallback: G.DISC_FALLBACK, region: G.DISC_REGION },
    sources: ctx.sources || null,
    note: '本函数只产出结构化内容；文件渲染、下载鉴权与订单绑定由 P1 服务端完成。'
  };
}

module.exports = { buildReport: buildReport, parseCsv: parseCsv };
