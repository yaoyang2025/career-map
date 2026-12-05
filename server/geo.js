'use strict';
/**
 * 分省聚合（图谱口径，非统计局统计口径）。
 *
 * 数据来源：data/career_graph.json 每个节点的 region_hint（人工标注的定性地域提示）。
 * 硬约束：本模块不生产任何"统计数字"。jobs 是「有多少个岗位节点的地域标注覆盖到该省」，
 * heat 是该覆盖度的归一化排名指数 —— 页面上必须同时展示口径说明，禁止当作在招岗位数。
 */
var MAINLAND = ['北京','天津','河北','山西','内蒙古','辽宁','吉林','黑龙江','上海','江苏','浙江','安徽',
  '福建','江西','山东','河南','湖北','湖南','广东','广西','海南','重庆','四川','贵州','云南','西藏',
  '陕西','甘肃','青海','宁夏','新疆'];
var ALL = MAINLAND.concat(['台湾','香港','澳门']);

// 制造业 / 服务业密集省份（与图谱地域提示的原文一致，属岗位节点的标注口径）
var DENSE = ['广东','江苏','浙江','山东','河南','四川','湖北','福建','湖南','安徽','河北','上海'];

var RULES = [
  { key: 'yangtze', test: /长三角/, weight: 3, provinces: ['上海','江苏','浙江','安徽'], label: '长三角' },
  { key: 'pearl', test: /珠三角/, weight: 3, provinces: ['广东'], label: '珠三角' },
  { key: 'dense', test: /制造业|服务业|密集省份/, weight: 2, provinces: DENSE, label: '制造业/服务业密集省份' },
  { key: 'generic', test: /通用|产业结构|各地/, weight: 1, provinces: MAINLAND, label: '通用' }
];

function rulesFor(hint) {
  var text = String(hint || '');
  if (!text) return [RULES[3]];
  var hit = RULES.filter(function (r) { return r.key !== 'generic' && r.test.test(text); });
  if (hit.length) {
    // 「长三角 / 珠三角制造业带」同时命中两条，两条都要算；不再叠加 generic，避免重复计数
    return hit;
  }
  return [RULES[3]];
}

/**
 * @param {Array<{name?:string, region_hint?:string}>} nodes 参与聚合的岗位节点（链路 + 相近职业）
 * @returns {{available:boolean, basis:string, note:string, source:string, totalNodes:number,
 *            maxJobs:number, items:Array<{name:string, short:string, jobs:number, heat:number, hints:string[]}>}}
 */
function computeProvinces(nodes) {
  var list = (nodes || []).filter(function (n) { return n && typeof n === 'object'; });
  var stat = {};
  ALL.forEach(function (p) { stat[p] = { jobs: 0, weight: 0, hints: [] }; });
  var seenHints = {};
  list.forEach(function (n) {
    var hint = n.region_hint || '';
    rulesFor(hint).forEach(function (r) {
      r.provinces.forEach(function (p) {
        if (!stat[p]) return;
        stat[p].jobs += 1;
        stat[p].weight += r.weight;
        if (stat[p].hints.indexOf(r.label) < 0) stat[p].hints.push(r.label);
      });
    });
    if (hint) seenHints[hint] = (seenHints[hint] || 0) + 1;
  });
  var maxWeight = 0, maxJobs = 0;
  ALL.forEach(function (p) { if (stat[p].weight > maxWeight) maxWeight = stat[p].weight; if (stat[p].jobs > maxJobs) maxJobs = stat[p].jobs; });
  var items = ALL.map(function (p) {
    var s = stat[p];
    return {
      name: p, short: p, jobs: s.jobs, weight: s.weight,
      heat: maxWeight ? Math.round(s.weight / maxWeight * 100) : 0,
      hints: s.hints
    };
  }).sort(function (a, b) { return b.weight - a.weight || b.jobs - a.jobs || a.name.localeCompare(b.name, 'zh'); });

  return {
    available: list.length > 0,
    basis: '图谱地域标注口径',
    note: '按岗位节点的地域标注（career_graph.json nodes[].region_hint）聚合：相关岗位数=有几个岗位节点的地域标注覆盖该省；热度=该覆盖度归一化到 0–100。不是统计局在招岗位数，分省在招数据未接入，不展示统计口径数值。',
    source: 'data/career_graph.json · nodes[].region_hint（人工标注）',
    totalNodes: list.length,
    maxJobs: maxJobs,
    items: items
  };
}

module.exports = { computeProvinces: computeProvinces, ALL_PROVINCES: ALL, MAINLAND: MAINLAND };
