#!/usr/bin/env node
/**
 * 生成中国省级行政区划地图资产（纯 SVG path，无第三方依赖，无运行时网络依赖）。
 *
 * 用法：
 *   node scripts/build-china-map.js                 # 优先读临时目录缓存，无缓存则联网抓取
 *   node scripts/build-china-map.js <geojson.json>  # 读取本地 GeoJSON（可选）
 *
 * 数据来源：DataV.GeoAtlas 100000_full（仅几何边界，不含任何统计数据）。
 * 原始 GeoJSON 只缓存在系统临时目录（os.tmpdir()），不会写入仓库。
 * 输出：data/china_provinces.json
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SOURCE_URL = 'https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json';
const CACHE_FILE = path.join(os.tmpdir(), 'datav-100000_full.json');
const OUT_FILE = path.join(__dirname, '..', 'data', 'china_provinces.json');

const VIEW_WIDTH = 1000;      // 目标宽度（px）
const LAT_COS = Math.cos((35 * Math.PI) / 180); // 等距圆柱投影的纬度压缩系数
const RING_AREA_MIN = 0.05;   // 投影面积阈值（px²），过滤掉不可见的小碎环
const SIMPLIFY_TOL = 0.12;    // 道格拉斯-普克简化容差（px）
const MAX_FETCH_RETRY = 3;

/** 抓取 GeoJSON，最多重试 3 次。 */
async function fetchGeoJson() {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_FETCH_RETRY; attempt++) {
    try {
      // Node 18+ 自带全局 fetch，不引入第三方库
      const res = await fetch(SOURCE_URL, { redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText);
      return await res.json();
    } catch (err) {
      lastErr = err;
      console.warn('[china-map] 第 ' + attempt + ' 次抓取失败：' + err.message);
      if (attempt < MAX_FETCH_RETRY) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  throw new Error('抓取 GeoJSON 失败：' + lastErr.message);
}

/** 读取/抓取 GeoJSON：本地参数 > 临时缓存 > 网络。 */
async function loadGeoJson(argv) {
  const local = argv[2];
  if (local) {
    const file = path.resolve(local);
    console.log('[china-map] 读取本地 GeoJSON：' + file);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (fs.existsSync(CACHE_FILE)) {
    try {
      const gj = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      console.log('[china-map] 使用缓存 GeoJSON：' + CACHE_FILE);
      return gj;
    } catch (err) {
      console.warn('[china-map] 缓存损坏，重新抓取：' + err.message);
    }
  }
  const gj = await fetchGeoJson();
  fs.writeFileSync(CACHE_FILE, JSON.stringify(gj));
  console.log('[china-map] 抓取成功并写入缓存：' + CACHE_FILE + '（原始文件不入仓库）');
  return gj;
}

/** 判断某个 Feature 是否是省级行政区（排除 DataV 附带的九段线等非行政区要素）。 */
function isProvinceFeature(feature) {
  const props = feature && feature.properties;
  if (!props || !props.name) return false;
  const adcode = props.adcode;
  if (adcode === undefined || adcode === null) return false;
  const text = String(adcode);
  // 港澳台的 adcode 是 6 位数字；"100000_JD" 这类附属线要素不是行政区
  return /^\d{6}$/.test(text) && /^\d{6}$/.test(String(props.adcode));
}

/** 投影：x = lon * cos(35°)，y = -lat。先不缩放。 */
function project(lon, lat) {
  return [lon * LAT_COS, -lat];
}

/** 简单径向抽稀（保留间距过近的点之前先按面积过滤，这里只用于兜底）。 */
function shoelaceArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(area) / 2;
}

/** 环形多边形的质心（面积加权），面积过小时退回包围盒中心。 */
function ringCentroid(ring) {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    area += cross;
    cx += (ring[j][0] + ring[i][0]) * cross;
    cy += (ring[j][1] + ring[i][1]) * cross;
  }
  if (Math.abs(area) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of ring) {
      sx += p[0];
      sy += p[1];
    }
    return [sx / ring.length, sy / ring.length];
  }
  return [cx / (3 * area), cy / (3 * area)];
}

function dist2(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return dx * dx + dy * dy;
}

/** 点到线段所在直线的垂距平方（DP 用，未截断，足够稳定）。 */
function perpDist2(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return dist2(p, a);
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
  const tx = a[0] + t * dx;
  const ty = a[1] + t * dy;
  return dist2(p, [tx, ty]);
}

/** 迭代版道格拉斯-普克（避免深递归爆栈）。 */
function simplifyOpen(points, tol) {
  const n = points.length;
  if (n <= 2) return points.slice();
  const tol2 = tol * tol;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const seg = stack.pop();
    const i = seg[0];
    const j = seg[1];
    let maxD = -1;
    let idx = -1;
    const a = points[i];
    const b = points[j];
    for (let k = i + 1; k < j; k++) {
      const d = perpDist2(points[k], a, b);
      if (d > maxD) {
        maxD = d;
        idx = k;
      }
    }
    if (idx !== -1 && maxD > tol2) {
      keep[idx] = 1;
      stack.push([i, idx], [idx, j]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i]);
  return out;
}

/** 闭合环简化：先找离首点最远的点把环拆成两段开链，分别 DP 后拼回。 */
function simplifyRing(ring, tol) {
  let pts = ring;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (pts.length > 1 && first[0] === last[0] && first[1] === last[1]) {
    pts = pts.slice(0, -1);
  }
  if (pts.length < 4) return pts;
  let far = 1;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = dist2(pts[i], pts[0]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  if (best <= 0) return [pts[0]];
  const partA = simplifyOpen(pts.slice(0, far + 1), tol);       // 0 .. far
  const partB = simplifyOpen(pts.slice(far).concat([pts[0]]), tol); // far .. n-1, 0
  return partA.concat(partB.slice(1, partB.length - 1));        // 0 .. n-1
}

/** 坐标保留 1 位小数，去掉浮点尾差。 */
function round1(v) {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

/** 由已缩放坐标生成 "M x y L x y ... Z" 路径；顺带去掉四舍五入后的重复点。 */
function ringToPath(ring) {
  const pts = [];
  let prev = null;
  for (const p of ring) {
    const x = round1(p[0]);
    const y = round1(p[1]);
    if (prev && prev[0] === x && prev[1] === y) continue;
    pts.push([x, y]);
    prev = [x, y];
  }
  if (pts.length > 1) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) pts.pop();
  }
  if (pts.length < 3) return '';
  let d = 'M' + pts[0][0] + ' ' + pts[0][1];
  for (let i = 1; i < pts.length; i++) d += 'L' + pts[i][0] + ' ' + pts[i][1];
  return d + 'Z';
}

/** 短名：去掉 省/市/自治区/特别行政区 及 维吾尔/壮族/回族 等民族前后缀。 */
function shortName(fullName) {
  let name = String(fullName).trim();
  const suffixes = ['特别行政区', '自治区', '省', '市'];
  for (const suffix of suffixes) {
    if (name.length > suffix.length && name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  const ethnic = ['维吾尔', '壮族', '回族'];
  for (const token of ethnic) {
    if (name.length > token.length && name.includes(token)) {
      name = name.split(token).join('');
    }
  }
  return name;
}

/** 从 Feature 提取所有投影后的环（每个 Polygon 的第一个环为外环，其余为洞）。 */
function featureRings(feature) {
  const geometry = feature.geometry;
  if (!geometry || !geometry.coordinates) return [];
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const rings = [];
  for (const polygon of polygons) {
    for (const ring of polygon) {
      const projected = [];
      for (const coord of ring) {
        if (!Array.isArray(coord) || coord.length < 2) continue;
        const lon = Number(coord[0]);
        const lat = Number(coord[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        projected.push(project(lon, lat));
      }
      if (projected.length >= 3) rings.push(projected);
    }
  }
  return rings;
}

async function main() {
  const geojson = await loadGeoJson(process.argv);
  if (!geojson || geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features)) {
    throw new Error('GeoJSON 结构不正确：需要 FeatureCollection');
  }
  const features = geojson.features.filter(isProvinceFeature);
  if (features.length !== 34) {
    throw new Error('省级行政区数量应为 34，实际为 ' + features.length);
  }

  // 1) 取所有省级边界经纬度，计算投影范围并缩放到宽度 1000
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const prepared = [];
  for (const feature of features) {
    const rings = featureRings(feature);
    if (!rings.length) continue;
    for (const ring of rings) {
      for (const p of ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    prepared.push({ feature, rings });
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const scale = VIEW_WIDTH / spanX;
  const height = Math.max(1, Math.round(spanY * scale));
  const viewBox = '0 0 ' + VIEW_WIDTH + ' ' + height;

  // 2) 每个省：面积过滤 + 简化 + 生成 path + 最大环质心
  const provinces = [];
  const keptStats = { ringsIn: 0, ringsKept: 0, pointsIn: 0, pointsKept: 0 };
  for (const item of prepared) {
    const props = item.feature.properties;
    const rings = item.rings.map((ring) => ring.map((p) => [(p[0] - minX) * scale, (p[1] - minY) * scale]));
    const parts = [];
    let biggest = null;
    let biggestArea = -1;
    for (const ring of rings) {
      keptStats.ringsIn += 1;
      keptStats.pointsIn += ring.length;
      const area = shoelaceArea(ring);
      if (area < RING_AREA_MIN) continue;
      if (area > biggestArea) {
        biggestArea = area;
        biggest = ring;
      }
      const simplified = simplifyRing(ring, SIMPLIFY_TOL);
      const d = ringToPath(simplified);
      if (!d) continue;
      parts.push(d);
      keptStats.ringsKept += 1;
      keptStats.pointsKept += simplified.length;
    }
    let anchor = [0, 0];
    if (biggest) anchor = ringCentroid(biggest);
    else {
      // 全部环都太小：用包围盒中心兜底
      let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
      for (const ring of rings) for (const p of ring) {
        if (p[0] < bMinX) bMinX = p[0];
        if (p[0] > bMaxX) bMaxX = p[0];
        if (p[1] < bMinY) bMinY = p[1];
        if (p[1] > bMaxY) bMaxY = p[1];
      }
      anchor = [(bMinX + bMaxX) / 2, (bMinY + bMaxY) / 2];
    }
    provinces.push({
      name: props.name,
      short: shortName(props.name),
      d: parts.join(''),
      cx: round1(anchor[0]),
      cy: round1(anchor[1]),
    });
  }

  // 3) 按 adcode 排序，保证重复构建输出完全稳定
  const order = new Map(features.map((f, i) => [f.properties.name, Number(f.properties.adcode) || i]));
  provinces.sort((a, b) => (order.get(a.name) - order.get(b.name)) || a.name.localeCompare(b.name, 'zh'));

  const output = {
    source: 'DataV.GeoAtlas 100000_full（https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json，仅省级行政边界几何，不含任何统计数据）',
    projection: '等距圆柱投影：x = lon * cos(35°)，y = -lat；等比缩放到宽度 1000px，坐标保留 1 位小数',
    viewBox,
    provinces,
  };
  const json = JSON.stringify(output, null, 2) + '\n';
  // 自校验：必须能被 JSON.parse 还原
  JSON.parse(json);

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, json);
  const bytes = Buffer.byteLength(json);

  console.log('');
  console.log('[china-map] 输出：' + OUT_FILE);
  console.log('[china-map] 字节数：' + bytes + '（' + (bytes / 1024).toFixed(1) + ' KB）');
  console.log('[china-map] 省份数量：' + provinces.length);
  console.log('[china-map] viewBox：' + viewBox);
  console.log('[china-map] 环：保留 ' + keptStats.ringsKept + ' / ' + keptStats.ringsIn +
    '，简化后点数 ' + keptStats.pointsKept + ' / ' + keptStats.pointsIn);
  const show = ['北京市', '内蒙古自治区', '新疆维吾尔自治区', '海南省', '香港特别行政区'];
  for (const p of provinces) {
    if (show.includes(p.name)) {
      console.log('[china-map]   ' + p.name + '（' + p.short + '）d=' + p.d.length + ' 字符，anchor=(' + p.cx + ', ' + p.cy + ')');
    }
  }
  console.log('[china-map] 前 5 个省：' + provinces.slice(0, 5).map((p) => p.name).join('、'));
}

main().catch((err) => {
  console.error('[china-map] 失败：' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
