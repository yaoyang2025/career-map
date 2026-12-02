(function () {
'use strict';
/**
 * 图谱查询纯函数（UMD）：浏览器 window.CareerGraph / Node module.exports 共用同一份。
 * 前端与服务端不允许再内联词表或链路副本。
 * 无 IO、无状态、可单测。
 *
 * v2.2：专业对口岗位改为按 majors.json 的 to_occupations[].node（节点 id）直连，
 * 不再用中文名包含匹配反查，根治跨链近名节点错位与重复命中。
 */
var DISC_AI = '基于公开研究的暴露度评分，非岗位消失预测';
var DISC_PATH = '常见成长路径示例，非晋升承诺；实际路径受地区产业与企业影响';
var DISC_FALLBACK = '通用建议，未纳入统计口径';
var DISC_REGION = '分地区数据未提供（待补国家统计局法人单位数），本板块不展示占位数值';
var CODE_PENDING = '编码待补录（职业分类大典 2022 细类码 / O*NET SOC）';

function findNode(graph, id) {
  return (graph.nodes || []).find(function (n) { return n.id === id; }) || null;
}
function nodeIdsOfChain(graph, chainId) {
  var c = (graph.chains || []).find(function (x) { return x.id === chainId; });
  if (!c) return [];
  return (c.hop_ids || []).concat((c.ring || []).map(function (r) { return r.id; }));
}
/** 名字兜底：精确 → 同链内包含 → 全局包含。preferChainId 避免命中靠前的跨链近名节点。 */
function findByName(graph, name, preferChainId) {
  var ns = graph.nodes || [];
  var hit = ns.find(function (n) { return n.name === name; });
  if (hit) return hit;
  var inChain = (preferChainId ? nodeIdsOfChain(graph, preferChainId) : [])
    .map(function (id) { return findNode(graph, id); })
    .filter(Boolean)
    .find(function (n) { return name.indexOf(n.name) >= 0 || n.name.indexOf(name) >= 0; });
  if (inChain) return inChain;
  return ns.find(function (n) {
    return name.indexOf(n.name) >= 0 || n.name.indexOf(name) >= 0;
  }) || null;
}
function uniqueNodes(nodes) {
  var seen = {};
  return (nodes || []).filter(function (n) {
    if (!n || !n.id || seen[n.id]) return false;
    seen[n.id] = true;
    return true;
  });
}
function findByNames(graph, names, preferChainId) {
  return uniqueNodes((names || []).map(function (n) {
    return findByName(graph, n, preferChainId);
  }));
}
function futureTags(graph, nodeId, chain) {
  var cs = graph.chains || [];
  var c = cs.find(function (x) { return x.hop_ids.indexOf(nodeId) >= 0; });
  if (!c && chain.length) {
    var last = chain[chain.length - 1].to;
    c = cs.find(function (x) { return x.hop_ids.indexOf(last) >= 0; });
  }
  return c ? c.future : [];
}

/** 输入节点 id，返回 similar_to / advances_to 子图；默认过滤兜底相近边 */
function querySubgraph(graph, nodeId, opts) {
  opts = opts || {};
  var node = findNode(graph, nodeId);
  if (!node) {
    return { node: null, similar_to: [], advances_to: [], skill_gap: [], chain: [],
             future_tags: [], fallback: true, disclaimer: DISC_FALLBACK,
             disclaimer_path: DISC_PATH, disclaimer_ai: DISC_AI };
  }
  var keep = function (e) { return opts.includeFallback || e.curated !== false; };
  var similar_to = (graph.edges || []).filter(function (e) {
    return e.type === 'similar_to' && (e.from === nodeId || e.to === nodeId) && keep(e);
  }).map(function (e) {
    return Object.assign({}, e, { peer: e.from === nodeId ? e.to : e.from });
  });
  var advances_to = (graph.edges || []).filter(function (e) {
    return e.type === 'advances_to' && e.from === nodeId && keep(e);
  });
  var skill_gap = advances_to.reduce(function (acc, e) {
    return acc.concat((e['需补技能 / 证书'] || []).map(function (s) { return { skill: s, via: e.to }; }));
  }, []);

  // 沿 advances_to 走到末端，最多 4 跳；字段与 chains.hops 保持一致
  var chain = [], cur = nodeId, guard = {};
  while (chain.length < 4 && !guard[cur]) {
    guard[cur] = true;
    var step = (graph.edges || []).find(function (e) {
      return e.type === 'advances_to' && e.from === cur && e.curated !== false;
    });
    if (!step) break;
    var next = findNode(graph, step.to);
    chain.push({
      from: cur, to: step.to, name: next ? next.name : step.to,
      why: step['触发条件'], skills: step['需补技能 / 证书'] || [],
      years: step['典型年限'], ai_trend: step['AI 暴露度变化方向']
    });
    cur = step.to;
  }
  return {
    node: node, similar_to: similar_to, advances_to: advances_to,
    skill_gap: skill_gap, chain: chain,
    future_tags: futureTags(graph, nodeId, chain),
    fallback: false, disclaimer_path: DISC_PATH, disclaimer_ai: DISC_AI
  };
}

/**
 * 专业 → 对口岗位子图。
 * ① 最稳：按 to_occupations[].node 的 id 精确取节点，并按 id 去重。
 * ② 折中兜底：仅当遇到旧格式（纯字符串数组）时，按名解析 + 同 default_chain 优先 + 去重。
 * 返回节点带 label（词表展示名），前端优先用 label，避免长节点名与产品文案两套说法。
 */
function queryMajorSubgraph(graph, majors, hit) {
  var specs = hit.to_occupations || [];
  var labelById = {}, legacy = [];
  specs.forEach(function (s) {
    if (typeof s === 'string') { legacy.push(s); return; }
    if (s && s.node) labelById[s.node] = s.name;
  });
  var occNodes = uniqueNodes(specs.map(function (s) {
    return (s && s.node) ? findNode(graph, s.node) : null;
  }));
  if (!occNodes.length && legacy.length) {
    occNodes = findByNames(graph, legacy, hit.default_chain);
    legacy.forEach(function (n, i) { if (occNodes[i]) labelById[occNodes[i].id] = n; });
  }
  occNodes = occNodes.map(function (n) {
    return Object.assign({}, n, { label: labelById[n.id] || n.name });
  });
  var chain = (graph.chains || []).find(function (c) { return c.id === hit.default_chain; }) || null;
  var first = specs[0];
  return {
    kind: 'major', major: hit,
    occupation_nodes: occNodes,
    chain: chain,
    entry_name: (typeof first === 'string' ? first : (first && first.name)) || hit.name,
    default_chain: hit.default_chain,
    fallback: occNodes.length === 0 || !chain,
    code_note: CODE_PENDING,
    disclaimer: DISC_PATH, disclaimer_ai: DISC_AI,
    disclaimer_fallback: DISC_FALLBACK
  };
}

/** 先专业，后职业；都未命中时模糊归一并提示，绝不返回空页 */
function resolveInput(majors, occupations, raw) {
  var q = String(raw || '').trim().toLowerCase();
  if (!q) return { kind: 'empty', candidate: null };
  var m = (majors.entries || []).find(function (x) {
    return x.name.toLowerCase() === q || (x.aliases || []).some(function (a) { return a.toLowerCase() === q; });
  });
  if (m) return { kind: 'major', hit: m, default_chain: m.default_chain,
                  to_occupations: m.to_occupations, candidate: null };
  var o = (occupations.entries || []).find(function (x) {
    return x.name.toLowerCase() === q || (x.aliases || []).some(function (a) { return a.toLowerCase() === q; });
  });
  if (o) return { kind: 'occupation', hit: o, chain: o.chain, node: o.node, candidate: null };

  var pool = [].concat(
    (majors.entries || []).map(function (x) { return { name: x.name, kind: 'major' }; }),
    (occupations.entries || []).map(function (x) { return { name: x.name, kind: 'occupation' }; })
  );
  var cand = pool.find(function (p) {
    return p.name.toLowerCase().indexOf(q) >= 0 || q.indexOf(p.name.toLowerCase()) >= 0;
  }) || pool[0];
  return { kind: 'fuzzy', hit: null, candidate: cand };
}

/** 板块 b) 渲染规则：任一数字未提供 / 占位 / 未核验 → 整板块降级，禁止展示占位值 */
function renderRegionBlock(rows) {
  var bad = /未提供|placeholder|stat_/i;
  var usable = (rows || []).filter(function (r) {
    var v = String(r['存续企业数_口径A'] || '');
    var st = String(r['数据状态'] || '');
    return st.indexOf('已核验') === 0 && v && !bad.test(v);
  });
  if (!usable.length) {
    return { available: false, text: DISC_REGION, rows: [],
             口径: '存续企业数 / 岗位种类数 / 在招职位数 三口径分开渲染；当前均未提供',
             disclaimer: '静态预置数据，标注年份与统计口径；非实时在招数据' };
  }
  return {
    available: true,
    rows: usable.map(function (r) {
      return { region: r.region, industry: r.industry, year: r.year,
               存续企业数: r['存续企业数_口径A'], 岗位种类数: r['岗位种类数_口径B'],
               在招职位数: r['在招职位数_口径C'], source: r.source, 口径说明: r['口径说明'] };
    }),
    口径: '三口径独立列，禁止混用同一个数字',
    disclaimer: '静态预置数据，标注年份与统计口径；非实时在招数据'
  };
}

/** 板块 d) 渲染规则：仅 ai_status=sourced 展示数值；其余只给定性趋势，不展示自算评分 */
function renderAiExposure(node) {
  if (node && node.ai_status === 'sourced' && typeof node.ai_exposure === 'number') {
    return { available: true, value: node.ai_exposure, source: node.ai_source,
             year: node.ai_year, 口径: node.ai_口径,
             tasks: node.ai_tasks, valuable: node.ai_valuable, disclaimer: DISC_AI };
  }
  return { available: false,
           text: '未纳入统计口径（仅展示公开研究的定性趋势，不展示自算评分）',
           trend: node && node.ai_trend_qual || null,
           trend_source: node && node.ai_trend_source || null,
           disclaimer: DISC_AI };
}

/**
 * 免费层 / 演示统一风险文案。
 * 未纳入统计口径的节点：代码层面完全不读取 ai.value，只输出定性文案，杜绝「对兜底节点念具体数值」。
 */
function renderRiskLine(node) {
  var ai = renderAiExposure(node);
  if (ai.available) {
    return { available: true, numeric_value_shown: true,
             text: '替代风险：暴露度 ' + ai.value + '（' + ai.source + '，' + ai.year + '）；'
                   + '易被替代：' + ai.tasks + '；更值钱：' + ai.valuable,
             disclaimer: DISC_AI };
  }
  return { available: false, numeric_value_shown: false,
           text: '替代风险：' + ai.text + (ai.trend ? '；定性趋势：' + ai.trend : ''),
           disclaimer: DISC_AI };
}

/** 板块 a) 渲染规则：编码未收录时明确降级，禁止输出占位假码 */
function renderCode(node) {
  if (node && node.code) return { available: true, code: node.code, source: '职业分类大典 2022 / O*NET SOC' };
  return { available: false, text: CODE_PENDING, disclaimer: '禁止输出占位假码' };
}

var api = {
  DISC_AI: DISC_AI, DISC_PATH: DISC_PATH, DISC_FALLBACK: DISC_FALLBACK, DISC_REGION: DISC_REGION,
  querySubgraph: querySubgraph, queryMajorSubgraph: queryMajorSubgraph,
  resolveInput: resolveInput, findNode: findNode, findByName: findByName,
  findByNames: findByNames, uniqueNodes: uniqueNodes, nodeIdsOfChain: nodeIdsOfChain,
  renderRegionBlock: renderRegionBlock, renderAiExposure: renderAiExposure,
  renderRiskLine: renderRiskLine, renderCode: renderCode
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.CareerGraph = api;
})();
