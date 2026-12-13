/* GeoSponge 张力地球：前端。
 * 数据：data/live.json（由 python -m geosponge.web build 生成）、data/countries.json、data/places.json
 * 渲染：globe.gl 画地球和国家着色；因素网是自写的 three.js 层：
 *   - 节点 = 每块国土上的全部因素（v0.5 为 44 个），放在与它有关的真实地点（规则和数据来源见 places.json 与 web/tools/build_places.py）
 *   - 管子 = 因素之间的边：颜色 = 源因素的类别，粗细 = 权重
 *   - 弹簧模拟：边越强、节点越活跃，静止长度越短（互相拉近）；节点活跃度把它往外顶，热点处网鼓起来
 *   - 休眠连线越过阈值后接通，带一次闪光和回弹
 */
(() => {
"use strict";
const THREE = window.THREE;
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const DIM_COLORS = {
  "冲突状态": "#ff4d3d", "实力与军事": "#ff9a3c", "外部关系与博弈": "#ffd23f", "经济与金融": "#38d39f",
  "资源与供应链": "#27c2e0", "内政与社会": "#a78bfa", "自然与健康": "#4c8dff",
};
const DIM_ORDER = Object.keys(DIM_COLORS);
// 在相邻国家之间按「同一因素」相连的因素：空间上会外溢或传导的那些
const SPATIAL = ["CON", "UNR", "MIG", "POS", "GRY", "CLIM", "HAZ", "WAT", "HLTH", "FOOD", "ENE", "TRD", "GROW", "CHK", "LOG", "FX"];
const ENERGY_EXPORTERS = new Set(["RUS", "IRN", "VEN", "SAU", "IRQ", "QAT", "ARE", "KWT", "NOR", "DZA", "NGA", "LBY", "KAZ"]);
const FAMILY_COLORS = {
  violence: "#ff4d3d", mass_violence: "#ff2a55", posture: "#ff9a3c", threat: "#ffb547", coercion: "#ffb547",
  protest: "#ffe066", sanction: "#c084fc", agreement: "#4ade80", cooperation: "#4ade80", natural: "#5cc8ff",
};
const R = 100;            // globe.gl 的地球半径（场景单位）
const BASE_H = 0.010;     // 节点基础高度（相对半径）

// 全球航运要道（事实：地理位置与通航作用）。将来「运输」类因素会挂到这些锚点上。
const CHOKEPOINTS = [
  { name: "霍尔木兹海峡", lat: 26.57, lng: 56.25, role: "波斯湾石油和 LNG 出海的唯一海路" },
  { name: "马六甲海峡", lat: 2.5, lng: 101.2, role: "印度洋到东亚的主航道，中东原油东运必经" },
  { name: "曼德海峡", lat: 12.6, lng: 43.35, role: "红海南口，欧亚航线经苏伊士必经" },
  { name: "苏伊士运河", lat: 30.6, lng: 32.33, role: "连接地中海与红海" },
  { name: "土耳其海峡", lat: 41.12, lng: 29.07, role: "黑海唯一出海口，黑海粮食和油品外运" },
  { name: "巴拿马运河", lat: 9.08, lng: -79.68, role: "连接大西洋与太平洋，受旱季水位限制" },
  { name: "台湾海峡", lat: 24.5, lng: 119.5, role: "东北亚与东南亚之间的繁忙航道" },
  { name: "直布罗陀海峡", lat: 35.95, lng: -5.6, role: "地中海西口" },
  { name: "好望角", lat: -34.36, lng: 18.47, role: "红海或苏伊士受阻时的绕行航线" },
  { name: "丹麦海峡群", lat: 55.6, lng: 12.7, role: "波罗的海出海口" },
  { name: "多佛尔海峡", lat: 51.0, lng: 1.5, role: "全球最繁忙的海峡之一" },
];

const S = {
  data: null, geo: null, places: null, target: "T02_conflict_12m", families: new Set(DIM_ORDER),
  layers: { fill: true, net: true, events: true, rotate: true, choke: true }, view: { kind: "overview" },
  byIso: new Map(), nodeIdx: new Map(), codes: [], codeIdx: new Map(),
};

// ------------------------------------------------------------------ 工具
const pct = (p) => (p == null ? "—" : p < 0.01 ? "<1%" : p > 0.99 ? ">99%" : Math.round(p * 100) + "%");
function riskColor(p) {
  if (p == null) return "rgba(28,40,54,0.55)";
  const stops = [[0, [19, 33, 47]], [0.1, [48, 40, 52]], [0.3, [110, 44, 40]], [0.6, [190, 58, 32]], [1, [255, 90, 60]]];
  const t = clamp(Math.pow(p, 0.75), 0, 1);
  let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
  const [t0, c0] = stops[i], [t1, c1] = stops[i + 1], k = (t - t0) / (t1 - t0);
  const c = c0.map((v, j) => Math.round(v + (c1[j] - v) * k));
  return `rgba(${c[0]},${c[1]},${c[2]},0.5)`;
}
function unitVec(lat, lng) {
  // 与 globe.gl 的坐标约定一致（getCoords）
  const phi = (90 - lat) * Math.PI / 180, theta = (90 - lng) * Math.PI / 180;
  return new THREE.Vector3(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
}
function angDist2(a, b) { const d = a.dot(b); return 2 * (1 - d); }  // ≈ θ²
function fmtTime(s) {
  if (!s) return "—";
  const d = new Date(String(s).replace(" ", "T") + (/[zZ+]/.test(s) ? "" : "Z"));
  if (isNaN(d)) return s;
  return d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ------------------------------------------------------------------ 载入
async function getJSON(url) {
  const inl = window.__GS_INLINE && window.__GS_INLINE[url];
  if (inl) return JSON.parse(JSON.stringify(inl));
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(url + " " + r.status);
  return r.json();
}

function hasWebGL() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch (e) { return false; }
}

async function main() {
  try {
    [S.geo, S.places] = await Promise.all([getJSON("data/countries.json"), getJSON("data/places.json")]);
  } catch (e) {
    $("#loading-text").textContent = "地图文件载入失败：" + e.message;
    return;
  }
  try {
    S.data = await getJSON("data/live.json");
  } catch (e) {
    S.data = null;
  }
  // 没有 WebGL（浏览器关了硬件加速、或在受限的预览环境里）时自动换成 Canvas 2D 保底画法，功能相同、画面简化
  try { S.brief = await getJSON("data/brief.json"); } catch (e) { S.brief = null; }
  S.flat = !hasWebGL() || /[?&]flat=1/.test(location.search);
  try { initGlobe(); }
  catch (e) {
    $("#loading-text").textContent = "地球初始化失败：" + e.message;
    return;
  }
  if (!S.data) {
    $("#loading").hidden = true;
    const box = $("#empty"); box.hidden = false;
    box.innerHTML = `<div><h3>还没有数据</h3><p>先在 geosponge 文件夹的上一级目录运行 <code>python -m geosponge.web build</code>，
      它会把统计层预测和事件快照汇成 <code>web/static/data/live.json</code>。</p></div>`;
    return;
  }
  ingest(S.data);
  if (S.brief) Brief.prepare();
  buildUI();
  Net.build();
  Events.build();
  buildChokepoints();
  applyFill();
  renderDetail();
  $("#loading").hidden = true;
  requestAnimationFrame(loop);
  setInterval(refresh, 60000);
  if (S.brief) { Brief.ui(); const h = location.hash.slice(1); Brief.open(S.brief.events.some((e) => e.id === h) ? h : S.brief.events[0].id, true); }
  else setTimeout(() => Story.start(), 1500);
}

function ingest(d) {
  S.codes = d.network.nodes.map((n) => n.code);
  S.codeIdx = new Map(S.codes.map((c, i) => [c, i]));
  S.nodeMeta = new Map(d.network.nodes.map((n) => [n.code, n]));
  S.byIso = new Map(d.countries.map((c) => [c.iso3, c]));
  const f = d.status.forecast, ev = d.status.events;
  const parts = [];
  parts.push(f ? `冲突预测 ${f.issue_month} 发布（数据截至 ${f.data_cutoff}）` : "冲突预测：暂无");
  parts.push(ev ? `事件更新于 ${fmtTime(ev.as_of)}` : "事件：暂无");
  parts.push(`因素 ${d.status.factors.n_nodes} 个、权重 ${d.status.factors.n_edges} 条`);
  $("#status-line").textContent = parts.join(" · ");
  if (d.status.example && !$("#example-banner")) {
    const bn = document.createElement("div");
    bn.id = "example-banner"; bn.className = "example-banner";
    bn.textContent = "示例数据：下面的概率和事件是为演示界面编的，格式与真实输出一致，不代表任何真实预测";
    document.body.appendChild(bn);
  }
}

async function refresh() {
  if (S.brief) return;
  try {
    const d = await getJSON("data/live.json");
    if (d.generated_at === S.data.generated_at) return;
    S.data = d; ingest(d); Net.updateState(); Events.build(); applyFill(); renderDetail();
  } catch (e) { /* 静态预览没有后端，忽略 */ }
}

// ------------------------------------------------------------------ 地球
let globe;
function initGlobe() {
  const el = $("#globe");
  if (S.flat) {
    globe = new window.FlatGlobe(el);
    document.body.classList.add("flat-mode");
    const bn = document.createElement("div");
    bn.className = "flat-banner";
    bn.textContent = "简化画面：这个浏览器没有开启 3D 图形（WebGL），已换成 2D 画法，内容和互动相同。打开浏览器的硬件加速可看完整 3D 版。";
    document.body.appendChild(bn);
  }
  else try { globe = new Globe(el, { rendererConfig: { antialias: true } }); }
  catch (e) { globe = Globe({ rendererConfig: { antialias: true } })(el); }
  globe
    .backgroundColor("#05080d")
    .showAtmosphere(true).atmosphereColor("#3b6ea8").atmosphereAltitude(0.18)
    .polygonsData(S.geo.features.filter((f) => f.properties.iso3 && f.properties.iso3 !== "ATA"))
    .polygonAltitude(0.004)
    .polygonSideColor(() => "rgba(0,0,0,0)")
    .polygonStrokeColor(() => "rgba(150,180,210,0.22)")
    .polygonCapColor((f) => "rgba(28,40,54,0.55)")
    .polygonLabel((f) => polygonLabel(f))
    .onPolygonClick((f) => selectCountry(f.properties.iso3, true))
    .polygonsTransitionDuration(600)
    .pointOfView({ lat: 28, lng: 42, altitude: 2.35 }, 0);
  const mat = globe.globeMaterial();
  mat.color = new THREE.Color("#0a1420");
  mat.emissive = new THREE.Color("#050c16");
  if ("shininess" in mat) mat.shininess = 6;
  const ctl = globe.controls();
  ctl.autoRotate = true; ctl.autoRotateSpeed = 0.22; ctl.minDistance = R * 1.06; ctl.maxDistance = R * 6;
  ctl.addEventListener("start", () => { if (S.layers.rotate) { S.layers.rotate = false; $("#t-rotate").checked = false; ctl.autoRotate = false; } });
  window.addEventListener("resize", () => globe.width(window.innerWidth).height(window.innerHeight));
}

function buildChokepoints() {
  globe.htmlElementsData(S.layers.choke ? CHOKEPOINTS : [])
    .htmlLat((d) => d.lat).htmlLng((d) => d.lng).htmlAltitude(0.012)
    .htmlElement((d) => {
      const el = document.createElement("div");
      el.className = "choke";
      el.innerHTML = `<i></i><span>${esc(d.name)}</span>`;
      el.title = `${d.name}：${d.role}（事实）`;
      return el;
    });
}

// 因素节点放在哪里：静态规则来自 places.json；冲突、气象、灾害优先用本国最新事件的真实坐标
const WEATHER = new Set(["natural:TC", "natural:FL", "natural:DR", "natural:WF", "natural:SS"]);
function placeOf(iso, code) {
  const P = S.places, c = P.countries[iso], rule = P.rules[code] || { why: "" };
  const dyn = (test, why) => {
    const ev = (S.data.events || []).filter((e) => e.iso3 === iso && test(e.family || "")).sort((a, b) => b.impact - a.impact)[0];
    return ev ? { lat: ev.lat, lng: ev.lon, name: `事件：${ev.title}`, src: { name: `实时事件（${ev.sources || "新闻"}）`, license: "" }, exact: true, why } : null;
  };
  let pl = null;
  if (code === "CON") pl = dyn((f) => f === "violence" || f === "mass_violence", "本国影响最大的暴力事件发生地");
  else if (code === "CLIM") pl = dyn((f) => WEATHER.has(f), "本国影响最大的气象事件发生地");
  else if (code === "HAZ") pl = dyn((f) => f.startsWith("natural:"), "本国影响最大的自然灾害发生地");
  if (pl) return pl;
  if (!c || !c.nodes[code]) { const x = S.byIso.get(iso); return { lat: x.lat, lng: x.lng, name: x.name, src: P.sources.label, exact: false, why: "位置为示意" }; }
  const [pi, exact] = c.nodes[code], p = c.places[pi];
  return { lat: p[0], lng: p[1], name: p[2], src: P.sources[p[3]] || { name: p[3], license: "" }, exact: !!exact, why: rule.why };
}
function placeHTML(pl, short) {
  const src = `${esc(pl.src.name)}${pl.src.license ? `（${esc(pl.src.license)}）` : ""}`;
  if (!pl.exact) return `<span class="tag subj">位置为示意</span> ${short ? "" : esc(pl.why) + "。暂放在 " + esc(pl.name)}`;
  return `位置：${esc(pl.name)}${short ? "" : `<br><small>${esc(pl.why)} · 来源 ${src}</small>`}`;
}

function polygonLabel(f) {
  if (!S.data) return "";
  const c = S.byIso.get(f.properties.iso3);
  const p = c && typeof c.p[S.target] === "number" ? c.p[S.target] : null;
  const t = S.data.targets.find((t) => t.id === S.target);
  return `<div class="tooltip" style="position:static"><b>${esc(f.properties.name_zh)}</b><br>
    ${esc(t ? t.short : "")}：<span class="mono">${pct(p)}</span> <span class="tag infer">模型推断</span></div>`;
}

function applyFill() {
  globe.polygonCapColor((f) => {
    if (!S.layers.fill) return "rgba(20,32,44,0.45)";
    const c = S.byIso.get(f.properties.iso3);
    const p = c && typeof c.p[S.target] === "number" ? c.p[S.target] : null;
    if (S.view.kind === "country" && S.view.iso === f.properties.iso3) return "rgba(255,122,69,0.55)";
    return riskColor(p);
  });
}

// ------------------------------------------------------------------ 管状因素网
const TubeShader = {
  // 每条边是一个实例：模板是一条沿 t∈[0,1] 的细长三角带，曲线在着色器里算（平滑的拱形），CPU 每帧只更新两个端点
  vertex: `
    attribute float aT; attribute float aSide;
    attribute vec3 iA; attribute vec3 iB; attribute vec3 iColor;
    attribute float iWidth; attribute float iAlpha; attribute float iPulse; attribute float iPhase; attribute float iLift;
    uniform vec2 uRes; uniform float uMinPx; uniform float uMaxPx; uniform float uTime; uniform float uLiftMax; uniform float uDT;
    varying float vAcross; varying vec3 vColor; varying float vAlpha; varying float vT; varying float vPulse; varying float vHead;
    vec3 curve(float t) {
      vec3 p = mix(iA, iB, t);
      float lift = min(uLiftMax, iLift * length(iB - iA));
      return normalize(p) * (mix(length(iA), length(iB), t) + lift * sin(3.14159265 * t));
    }
    vec2 toScreen(vec4 c) { return c.xy / c.w * uRes * 0.5; }
    void main() {
      mat4 m = projectionMatrix * modelViewMatrix;
      vec4 c = m * vec4(curve(aT), 1.0);
      vec2 s0 = toScreen(m * vec4(curve(max(aT - uDT, 0.0)), 1.0));
      vec2 s1 = toScreen(m * vec4(curve(min(aT + uDT, 1.0)), 1.0));
      vec2 dir = s1 - s0; float L = length(dir); dir = L > 1e-5 ? dir / L : vec2(1.0, 0.0);
      vec2 n = vec2(-dir.y, dir.x);
      float taper = mix(0.65, 1.0, sin(3.14159265 * aT));      // 两端略细，像血管汇入节点
      float px = iWidth * taper * projectionMatrix[1][1] * uRes.y * 0.5 / c.w;
      float fade = clamp(px / uMinPx, 0.0, 1.0);
      px = clamp(px, uMinPx, uMaxPx);
      c.xy += n * aSide * px * 0.5 / (uRes * 0.5) * c.w;
      gl_Position = iWidth > 0.0 ? c : vec4(2.0, 2.0, 2.0, 1.0);
      vAcross = aSide; vColor = iColor; vAlpha = iAlpha * (0.35 + 0.65 * fade);
      vT = aT; vPulse = iPulse;
      vHead = fract(iPhase + uTime * (0.25 + 0.35 * iPulse));   // 冲击沿管子从源因素流向目标因素
    }`,
  fragment: `
    varying float vAcross; varying vec3 vColor; varying float vAlpha; varying float vT; varying float vPulse; varying float vHead;
    void main() {
      float s = sqrt(max(0.0, 1.0 - vAcross * vAcross));      // 圆管截面
      float d = (vT - vHead) / 0.07;
      float band = vPulse * exp(-d * d) * step(vT, vHead + 0.02);   // 只亮在脉冲头后方
      float d2 = (vT - vHead) / 0.03; band += vPulse * 0.5 * exp(-d2 * d2);
      vec3 col = vColor * (0.28 + 0.72 * s + 1.4 * band) + vec3(1.0) * (pow(s, 14.0) * 0.35 + 0.5 * band * s);
      gl_FragColor = vec4(col, min(1.0, vAlpha * (0.45 + 0.55 * s) + band * 0.6 * vAlpha));
    }`,
};
const PointShader = {
  vertex: `
    attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
    uniform float uScale; varying vec3 vColor; varying float vAlpha;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(aSize * uScale / -mv.z, 1.0, 22.0);
      vColor = aColor; vAlpha = aAlpha;
    }`,
  fragment: `
    varying vec3 vColor; varying float vAlpha;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0; float r = dot(p, p);
      if (r > 1.0) discard;
      float core = exp(-r * 3.0);
      gl_FragColor = vec4(vColor * (0.6 + 0.6 * core) + vec3(0.4) * pow(core, 6.0), vAlpha * (0.25 + 0.75 * core));
    }`,
};

const Net = {
  build() {
    const d = S.data, K = S.codes.length;
    const isos = d.countries.map((c) => c.iso3).filter((iso) => S.places.countries[iso]);
    this.isos = isos;
    const N = isos.length * K;
    this.N = N; this.K = K;
    this.kick = new Float32Array(N); this.flights = [];
    this.u = new Float32Array(N * 3); this.P = new Float32Array(N * 3); this.V = new Float32Array(N * 3);
    this.anchor = new Float32Array(N * 3);
    this.act = new Float32Array(N); this.phase = new Float32Array(N); this.omega = new Float32Array(N);
    this.dim = new Uint8Array(N); this.country = new Uint16Array(N);
    S.nodeIdx = new Map();
    const dimOf = S.codes.map((c) => Math.max(0, DIM_ORDER.indexOf(S.nodeMeta.get(c).dimension)));
    this.dimOf = dimOf;
    this.place = new Array(N);
    isos.forEach((iso, ci) => {
      S.nodeIdx.set(iso, ci * K);
      // 同一地点的多个因素围成一小圈（约 20 公里），不叠在一点上
      const seen = new Map();
      for (let k = 0; k < K; k++) {
        const i = ci * K + k, pl = placeOf(iso, S.codes[k]);
        this.place[i] = pl;
        const key = pl.lat.toFixed(2) + "," + pl.lng.toFixed(2), n = seen.get(key) || 0; seen.set(key, n + 1);
        const r = n === 0 ? 0 : 0.16 * (1 + Math.floor((n - 1) / 7) * 0.9), th = n * 2.39996;
        const v = unitVec(pl.lat + r * Math.cos(th), pl.lng + r * Math.sin(th) / Math.max(0.2, Math.cos(pl.lat * Math.PI / 180)));
        this.u.set([v.x, v.y, v.z], i * 3);
        this.dim[i] = dimOf[k]; this.country[i] = ci;
        this.phase[i] = (ci * 1.7 + k * 0.13) % (Math.PI * 2);
      }
    });
    this.updateState(true);
    for (let i = 0; i < N * 3; i++) this.anchor[i] = this.u[i] * R * (1 + BASE_H);
    for (let i = 0; i < N * 3; i++) this.P[i] = this.anchor[i];
    this.buildEdges();
    this.buildMeshes();
    this.mid = new THREE.Vector3(); this.tmpA = new THREE.Vector3(); this.tmpB = new THREE.Vector3();
  },

  idx(iso, code) { const b = S.nodeIdx.get(iso); const k = S.codeIdx.get(code); return b == null || k == null ? -1 : b + k; },

  // 节点活跃度：国家状态值 + 国家紧张度 + 附近事件
  updateState(first) {
    const d = S.data, K = this.K;
    const evs = d.events || [];
    const evVec = evs.map((e) => ({ v: unitVec(e.lat, e.lon), w: Math.min(1.2, e.impact * 2.2), nat: !!e.natural }));
    const CONFLICT = new Set(["CON", "POS", "GRY", "UNR", "MIG", "PRX", "MISP", "NAT"]);
    const NATURE = new Set(["HAZ", "CLIM", "WAT", "HLTH", "FOOD", "GFOOD"]);
    const sig2 = Math.pow(5 * Math.PI / 180, 2);
    this.isos.forEach((iso, ci) => {
      const c = S.byIso.get(iso);
      const t = c ? c.tension : 0;
      for (let k = 0; k < K; k++) {
        const i = ci * K + k, code = S.codes[k];
        const x = c && c.x[code] != null ? Math.abs(c.x[code]) : 0;
        const u = new THREE.Vector3(this.u[i * 3], this.u[i * 3 + 1], this.u[i * 3 + 2]);
        let field = 0;
        for (const e of evVec) {
          const g = Math.exp(-angDist2(u, e.v) / sig2);
          if (g < 0.02) continue;
          const rel = e.nat ? (NATURE.has(code) ? 1 : 0.25) : (CONFLICT.has(code) ? 1 : 0.3);
          field += e.w * g * rel;
        }
        const tw = CONFLICT.has(code) ? 0.55 : 0.3;
        const a = clamp(x + tw * t + Math.min(0.9, field), 0, 1.6);
        this.act[i] = a;
        this.omega[i] = 0.55 + 2.4 * t;
      }
    });
    this.computeDormant();
    if (!first) this.refreshEdgeStyle();
  },

  // 休眠连线：按当前状态判断是否接通
  computeDormant() {
    const d = S.data, rules = d.network.dormant || [];
    const prev = this.dormantOn || new Set();
    const on = new Set(), list = [];
    const val = (iso, code) => { const c = S.byIso.get(iso); return c && c.x[code] != null ? c.x[code] : 0; };
    const test = (v, op, thr) => (op === ">" ? v > thr : v < thr);
    for (const r of rules) {
      if (r.cross === "alliance") {
        for (const rel of d.relations.filter((x) => x.type === "alliance" && x.label === "事实")) {
          for (const [a, b] of [[rel.a, rel.b], [rel.b, rel.a]]) {
            if (test(val(a, "CON"), ">", r.on[2])) { const key = `${r.id}|${a}|${b}`; on.add(key); list.push({ ...r, iso: b, from: a, key }); }
          }
        }
      } else if (r.cross === "sanction") {
        for (const rel of d.relations.filter((x) => x.type === "sanction")) {
          if (ENERGY_EXPORTERS.has(rel.b) && test(val(rel.b, "SANC"), ">", r.on[2])) {
            const key = `${r.id}|${rel.b}|${rel.a}`; on.add(key); list.push({ ...r, iso: rel.a, from: rel.b, key });
          }
        }
      } else {
        for (const c of d.countries) {
          if (r.needs === "nuclear" && !c.nuclear) continue;
          if (test(val(c.iso3, r.on[0]), r.on[1], r.on[2])) {
            const key = `${r.id}|${c.iso3}`; on.add(key); list.push({ ...r, iso: c.iso3, key });
          }
        }
      }
    }
    this.dormantOn = on; this.dormantList = list;
    this.snapTimes = this.snapTimes || new Map();
    const now = performance.now() / 1000;
    for (const k of on) if (!prev.has(k)) this.snapTimes.set(k, now + 1.5 + Math.random() * 2.5);   // 稍后「啪」地接通
  },

  buildEdges() {
    const d = S.data, E = [];
    const add = (i, j, w, kind, extra) => { if (i >= 0 && j >= 0 && i !== j) E.push({ i, j, w, kind, ...extra }); };
    // 1. 国内：权重矩阵的每条边
    for (const iso of this.isos) {
      for (const e of d.network.edges) add(this.idx(iso, e.s), this.idx(iso, e.t), e.w, "fcm", { eid: e.id });
    }
    // 2. 相邻国家之间：同一因素相连（空间连续），以及冲突外溢 T1
    for (const [a, b] of d.neighbors) {
      for (const code of SPATIAL) add(this.idx(a, code), this.idx(b, code), 0.12, "spatial");
      for (const [x, y] of [[a, b], [b, a]]) {
        add(this.idx(x, "CON"), this.idx(y, "UNR"), 0.15, "transmit", { rule: "T1" });
        add(this.idx(x, "CON"), this.idx(y, "MIG"), 0.15, "transmit", { rule: "T1" });
      }
    }
    // 3. 国家间关系
    for (const r of d.relations) {
      if (r.type === "alliance") add(this.idx(r.a, "ALL"), this.idx(r.b, "ALL"), 0.5 * r.strength, "relation", { rel: r });
      if (r.type === "rivalry") {
        add(this.idx(r.a, "POS"), this.idx(r.b, "POS"), 0.5 * r.strength, "relation", { rel: r });
        add(this.idx(r.a, "CON"), this.idx(r.b, "CON"), 0.4 * r.strength, "relation", { rel: r });
      }
      if (r.type === "sanction") add(this.idx(r.a, "DEC"), this.idx(r.b, "SANC"), 0.4 * r.strength, "relation", { rel: r });
    }
    // 4. 实时事件把两国的同一因素拉在一起
    for (const dy of d.dyads || []) {
      for (const [code, v] of Object.entries(dy.nodes)) add(this.idx(dy.a, code), this.idx(dy.b, code), Math.min(1, v), "event", { dyad: dy });
    }
    // 5. 休眠连线（全部预先建好，未接通时宽度为 0）
    for (const r of d.network.dormant || []) {
      if (r.cross === "alliance") {
        for (const rel of d.relations.filter((x) => x.type === "alliance" && x.label === "事实")) {
          for (const [a, b] of [[rel.a, rel.b], [rel.b, rel.a]]) add(this.idx(a, "CON"), this.idx(b, "CON"), r.w, "dormant", { key: `${r.id}|${a}|${b}`, rule: r });
        }
      } else if (r.cross === "sanction") {
        for (const rel of d.relations.filter((x) => x.type === "sanction")) add(this.idx(rel.b, "SANC"), this.idx(rel.a, "ENE"), r.w, "dormant", { key: `${r.id}|${rel.b}|${rel.a}`, rule: r });
      } else {
        for (const iso of this.isos) add(this.idx(iso, r.src), this.idx(iso, r.tgt), r.w, "dormant", { key: `${r.id}|${iso}`, rule: r });
      }
    }
    if (S.brief) Brief.edges(add, (iso, code) => this.idx(iso, code));
    // 短边（国内）用细分 10 段的模板，长边（跨国）用 36 段
    const counts = [0, 0];
    for (const e of E) {
      const ax = this.anchor, i = e.i * 3, j = e.j * 3;
      const dx = ax[i] - ax[j], dy = ax[i + 1] - ax[j + 1], dz = ax[i + 2] - ax[j + 2];
      e.len0 = Math.sqrt(dx * dx + dy * dy + dz * dz);
      e.mesh = e.len0 > 9 ? 1 : 0;
      e.inst = counts[e.mesh]++;
      e.dimIdx = this.dim[e.i];
    }
    this.E = E; this.counts = counts;
  },

  buildMeshes() {
    this.tubeMat = new THREE.ShaderMaterial({
      vertexShader: TubeShader.vertex, fragmentShader: TubeShader.fragment, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uRes: { value: new THREE.Vector2(innerWidth, innerHeight) }, uMinPx: { value: 0.9 }, uMaxPx: { value: 9 },
                  uTime: { value: 0 }, uLiftMax: { value: 0.22 * R }, uDT: { value: 0.02 } },
    });
    this.tubeSets = [10, 36].map((K, mi) => {
      const n = this.counts[mi];
      const g = new THREE.InstancedBufferGeometry();
      const tArr = new Float32Array(K * 2), side = new Float32Array(K * 2), idx = [];
      for (let k = 0; k < K; k++) { tArr[k * 2] = tArr[k * 2 + 1] = k / (K - 1); side[k * 2] = -1; side[k * 2 + 1] = 1; }
      for (let k = 0; k < K - 1; k++) { const v = k * 2; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(K * 2 * 3), 3));
      g.setAttribute("aT", new THREE.BufferAttribute(tArr, 1));
      g.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
      g.setIndex(idx);
      const ia = (arr, sz) => { const a = new THREE.InstancedBufferAttribute(arr, sz); a.setUsage(THREE.DynamicDrawUsage); return a; };
      const set = { K, n, g, iA: new Float32Array(n * 3), iB: new Float32Array(n * 3), iColor: new Float32Array(n * 3),
        iWidth: new Float32Array(n), iAlpha: new Float32Array(n), iPulse: new Float32Array(n), iPhase: new Float32Array(n), iLift: new Float32Array(n) };
      for (const k of ["iA", "iB", "iColor"]) g.setAttribute(k, ia(set[k], 3));
      for (const k of ["iWidth", "iAlpha", "iPulse", "iPhase", "iLift"]) g.setAttribute(k, ia(set[k], 1));
      g.instanceCount = n;
      set.mesh = new THREE.Mesh(g, this.tubeMat); set.mesh.frustumCulled = false; set.mesh.renderOrder = 2;
      return set;
    });
    for (const e of this.E) {
      const ts = this.tubeSets[e.mesh];
      ts.iPhase[e.inst] = Math.random();
      ts.iLift[e.inst] = e.mesh ? 0.16 : (e.kind === "fcm" ? 0.22 : 0.12);   // 国内的管子也微微拱起
    }
    for (const ts of this.tubeSets) ts.g.attributes.iPhase.needsUpdate = ts.g.attributes.iLift.needsUpdate = true;

    const pg = new THREE.BufferGeometry();
    this.pColor = new Float32Array(this.N * 3); this.pSize = new Float32Array(this.N); this.pAlpha = new Float32Array(this.N);
    pg.setAttribute("position", new THREE.BufferAttribute(this.P, 3));
    pg.setAttribute("aColor", new THREE.BufferAttribute(this.pColor, 3));
    pg.setAttribute("aSize", new THREE.BufferAttribute(this.pSize, 1));
    pg.setAttribute("aAlpha", new THREE.BufferAttribute(this.pAlpha, 1));
    this.pointMat = new THREE.ShaderMaterial({ vertexShader: PointShader.vertex, fragmentShader: PointShader.fragment,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uScale: { value: 300 } } });
    this.points = new THREE.Points(pg, this.pointMat); this.points.frustumCulled = false; this.points.renderOrder = 3;

    this.group = new THREE.Group(); for (const ts of this.tubeSets) this.group.add(ts.mesh); this.group.add(this.points);
    globe.scene().add(this.group);
    this.refreshEdgeStyle();
  },

  // 颜色、粗细、透明度：随类别筛选、缩放级别、选中国家变化
  refreshEdgeStyle() {
    const alt = globe ? globe.pointOfView().altitude : 2;
    const far = clamp((alt - 0.6) / 1.6, 0, 1);         // 0 = 很近，1 = 很远
    this.far = far;
    const selCi = S.view.iso ? this.isos.indexOf(S.view.iso) : -1;
    const col = new THREE.Color();
    const dimCol = DIM_ORDER.map((n) => new THREE.Color(DIM_COLORS[n]));
    const famOn = DIM_ORDER.map((n) => S.families.has(n));
    const now = performance.now() / 1000;
    for (const e of this.E) {
      const aw = Math.abs(e.w);
      let width, alpha;
      const actS = this.act[e.i], actT = this.act[e.j];
      const coupling = aw * (0.35 + 0.65 * Math.max(actS, actT * 0.5));
      e.coupling = coupling;
      if (e.kind === "fcm") {
        // 远看只留强耦合的主干，拉近展开全部
        const strong = coupling > 0.22;
        width = 0.03 + 0.7 * Math.min(1, coupling);
        alpha = (0.2 + 0.75 * Math.min(1, coupling * 2.2)) * (strong ? 1 - 0.3 * far : 1 - 0.93 * far);
      }
      else if (e.kind === "spatial") { width = 0.03 + 0.15 * Math.min(actS, actT); alpha = (0.08 + 0.3 * Math.min(actS, actT)) * (1 - 0.6 * far); }
      else if (e.kind === "transmit") { width = 0.08 + 0.4 * actS; alpha = 0.15 + 0.5 * actS; }
      else if (e.kind === "relation") { width = 0.12 + 0.8 * aw; alpha = 0.35 + 0.5 * aw; }
      else if (e.kind === "event") { width = 0.08 + 0.5 * aw; alpha = 0.4 + 0.5 * aw; }
      else if (e.kind === "brief") { [width, alpha] = Brief.style(e); }
      else {   // dormant
        const on = this.dormantOn.has(e.key) && (this.snapTimes.get(e.key) || 0) <= now;
        width = on ? 0.35 + 1.2 * aw : 0; alpha = on ? 0.95 : 0;
      }
      if (e.len0 > 40 && e.kind !== "dormant" && e.kind !== "brief") alpha *= 0.35 + 0.65 * far;   // 拉近时跨洋长弧会擦过镜头，减淡
      e._w = width; e._a = alpha;
    }
    // 远看只留主干：跨国连线里按 粗细×亮度 排名，前 220 条保留，其余随距离淡出
    const cross = this.E.filter((e) => e.mesh === 1 && e.kind !== "dormant" && e._w > 0).map((e) => e._w * e._a).sort((a, b) => b - a);
    const thr = cross.length > 220 ? cross[219] : 0;
    for (const e of this.E) {
      let width = e._w, alpha = e._a;
      const aw = Math.abs(e.w), actS = this.act[e.i];
      if (e.mesh === 1 && e.kind !== "dormant" && width * alpha < thr) alpha *= 1 - 0.9 * far;
      if (!famOn[e.dimIdx] && e.kind !== "dormant" && e.kind !== "brief") { width = 0; alpha = 0; }
      if (S.view.kind === "brief" && e.kind !== "brief" && !Brief.free) alpha *= 0.45;
      if (!S.layers.net) { width = 0; alpha = 0; }
      if (selCi >= 0 && e.kind !== "dormant") {
        const inSel = this.country[e.i] === selCi || this.country[e.j] === selCi;
        alpha *= inSel ? 1.25 : 0.35;
      }
      // 脉冲：只在因素真正被拉动的管子上流动（有向：源 → 目标）
      let pulse = width === 0 ? 0 : e.kind === "dormant" ? 1 : e.kind === "spatial" ? 0 : clamp((actS * aw - 0.04) * 3, 0, 1);
      col.copy(e.kind === "dormant" ? new THREE.Color("#fff1c9") : dimCol[e.dimIdx]);
      if (e.kind === "event") col.lerp(new THREE.Color("#ffffff"), 0.25);
      if (e.kind === "brief") { const bs = Brief.style(e); if (bs[2]) col.set(bs[2]); pulse = width ? 1 : 0; }
      // 级联：点事件后沿传导路径逐段点亮
      const cs = this.cascade && this.cascade.at.get(e);
      if (cs != null) {
        if (cs <= now) { width = Math.max(width, 0.25 + 0.6 * aw) * 1.6; alpha = 1; pulse = 1; col.lerp(new THREE.Color("#ffffff"), 0.35); }
        else alpha *= 0.3;
      } else if (this.cascade) alpha *= 0.25;
      if (Story.active) alpha *= e.mesh === 1 ? 0.12 : 0.35;
      const ts = this.tubeSets[e.mesh], k = e.inst;
      ts.iColor[k * 3] = col.r; ts.iColor[k * 3 + 1] = col.g; ts.iColor[k * 3 + 2] = col.b;
      ts.iWidth[k] = width; ts.iAlpha[k] = Math.min(1, alpha); ts.iPulse[k] = pulse;
    }
    for (const ts of this.tubeSets) {
      const a = ts.g.attributes;
      a.iColor.needsUpdate = a.iWidth.needsUpdate = a.iAlpha.needsUpdate = a.iPulse.needsUpdate = true;
    }
    for (let i = 0; i < this.N; i++) {
      const c = dimCol[this.dim[i]], on = famOn[this.dim[i]] && S.layers.net;
      this.pColor.set([c.r, c.g, c.b], i * 3);
      this.pSize[i] = on ? 2.5 + 9 * this.act[i] : 0;
      this.pAlpha[i] = on ? (0.35 + 0.6 * Math.min(1, this.act[i])) * (selCi >= 0 && this.country[i] !== selCi ? 0.5 : 1) : 0;
    }
    this.pSize0 = this.pSize.slice(); this.pAlpha0 = this.pAlpha.slice(); this.pColor0 = this.pColor.slice();
    const pg = this.points.geometry;
    pg.attributes.aColor.needsUpdate = pg.attributes.aSize.needsUpdate = pg.attributes.aAlpha.needsUpdate = true;
    const tn = performance.now() / 1000;
    for (const f of this.flights || []) if (f.started && !f.done) this.styleFlight(f, tn);
    this.ambientPool = this.E.filter((e) => e.kind === "fcm" && e.coupling > 0.1 && famOn[e.dimIdx] && S.layers.net);
    this.styleAlt = alt;
  },

  // 弹簧模拟一步
  step(t, dt) {
    const N = this.N, P = this.P, V = this.V, A = this.anchor, u = this.u;
    // 目标位置：节点被活跃度往外顶，随呼吸起伏
    for (let i = 0; i < N; i++) {
      const a = this.act[i];
      const breathe = 1 + 0.28 * Math.sin(t * this.omega[i] + this.phase[i]);
      const h = BASE_H + 0.085 * Math.pow(a, 1.35) * breathe + 0.16 * this.kick[i];   // 冲击到达时节点被顶起
      const r = R * (1 + h);
      A[i * 3] = u[i * 3] * r; A[i * 3 + 1] = u[i * 3 + 1] * r; A[i * 3 + 2] = u[i * 3 + 2] * r;
    }
    const F = this.F || (this.F = new Float32Array(N * 3));
    const kA = 1.6;
    for (let i = 0; i < N * 3; i++) F[i] = kA * (A[i] - P[i]);
    // 边：越强越想缩短；跨国长边弱一些，只是「拽」
    const now = performance.now() / 1000;
    for (const e of this.E) {
      let k, rest;
      if (e.kind === "dormant") {
        if (!this.dormantOn.has(e.key)) continue;
        const st = this.snapTimes.get(e.key) || 0;
        if (st > now) continue;
        const age = now - st;
        k = 0.15 + 1.2 * Math.exp(-age * 1.5); rest = e.len0 * 0.55;    // 接通瞬间猛拉一下再回弹
      } else {
        const c = Math.min(1, e.coupling || 0);
        if (e.len0 > 9) { k = 0.05 * c; rest = e.len0 * (1 - 0.25 * c); }
        else { k = 0.15 + 0.6 * c; rest = e.len0 * (1 - 0.3 * c); }
        // 被冲击的节点会把相连的节点一起拽起来
        const kk = Math.max(this.kick[e.i], this.kick[e.j]);
        if (kk > 0.02 && e.kind === "fcm") { k += 1.4 * kk; rest *= 1 - 0.35 * kk; }
      }
      const i = e.i * 3, j = e.j * 3;
      const dx = P[j] - P[i], dy = P[j + 1] - P[i + 1], dz = P[j + 2] - P[i + 2];
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
      const f = k * (L - rest) / L;
      F[i] += f * dx; F[i + 1] += f * dy; F[i + 2] += f * dz;
      F[j] -= f * dx; F[j + 1] -= f * dy; F[j + 2] -= f * dz;
    }
    const damp = Math.pow(0.04, dt);
    for (let i = 0; i < N * 3; i++) { V[i] = (V[i] + F[i] * dt) * damp; P[i] += V[i] * dt; }
    // 不能钻进地球
    for (let i = 0; i < N; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], r = Math.sqrt(x * x + y * y + z * z);
      const min = R * (1 + BASE_H * 0.6);
      if (r < min) { const s = min / r; P[i * 3] *= s; P[i * 3 + 1] *= s; P[i * 3 + 2] *= s; }
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.updateKick(dt);
    this.writeTubes();
  },

  // 冲击衰减；被冲击的节点变大、变亮
  updateKick(dt) {
    const K = this.kick, decay = Math.exp(-dt / 3.2);
    let any = false;
    for (let i = 0; i < this.N; i++) {
      if (K[i] < 0.004) { if (K[i] > 0) { K[i] = 0; any = true; this.restorePoint(i); } continue; }
      K[i] *= decay; any = true;
      if (!this.pSize0[i]) continue;
      this.pSize[i] = this.pSize0[i] + 26 * K[i];
      this.pAlpha[i] = Math.min(1, this.pAlpha0[i] + K[i]);
      const w = Math.min(0.6, K[i] * 0.6);
      for (let c = 0; c < 3; c++) this.pColor[i * 3 + c] = this.pColor0[i * 3 + c] * (1 - w) + w;
    }
    if (any) { const a = this.points.geometry.attributes; a.aSize.needsUpdate = a.aAlpha.needsUpdate = a.aColor.needsUpdate = true; }
  },
  restorePoint(i) {
    this.pSize[i] = this.pSize0[i]; this.pAlpha[i] = this.pAlpha0[i];
    for (let c = 0; c < 3; c++) this.pColor[i * 3 + c] = this.pColor0[i * 3 + c];
  },

  // 一次「冲击飞行」：亮光从源节点沿管子流到目标节点，到达时目标节点被顶起
  fly(e, t0, amt, opts = {}) {
    const f = { e, t0, dur: 1.6, to: opts.reverse ? e.i : e.j, amt, started: false, arrived: false, next: opts.next, tag: opts.tag };
    this.flights.push(f);
    return f;
  },
  styleFlight(f, t) {
    const e = f.e, ts = this.tubeSets[e.mesh], k = e.inst;
    const c = new THREE.Color(e.w < 0 ? "#7cc4ff" : DIM_COLORS[DIM_ORDER[e.dimIdx]]).lerp(new THREE.Color("#ffffff"), 0.3);
    ts.iColor[k * 3] = c.r; ts.iColor[k * 3 + 1] = c.g; ts.iColor[k * 3 + 2] = c.b;
    ts.iWidth[k] = Math.max(ts.iWidth[k], f.tag === "demo" ? 0.9 : 0.5);
    ts.iAlpha[k] = 1; ts.iPulse[k] = 1;
    ts.iPhase[k] = (((-f.t0 * 0.6) % 1) + 1) % 1;    // 着色器里脉冲速度 0.25+0.35×1 = 0.6，这样光头在 t0 时刚好在源端
    const a = ts.g.attributes;
    a.iColor.needsUpdate = a.iWidth.needsUpdate = a.iAlpha.needsUpdate = a.iPulse.needsUpdate = a.iPhase.needsUpdate = true;
  },
  tickFlights(t) {
    let restore = false;
    for (const f of this.flights) {
      if (!f.started && t >= f.t0) { f.started = true; this.styleFlight(f, t); }
      if (f.started && !f.arrived && t >= f.t0 + f.dur) {
        f.arrived = true;
        this.kick[f.to] = Math.min(1.3, this.kick[f.to] + f.amt);
        if (f.next) f.next(f, t);
      }
      if (t > f.t0 + f.dur + 1.2) { f.done = true; restore = true; }
    }
    if (restore) { this.flights = this.flights.filter((f) => !f.done); this.refreshEdgeStyle(); }
  },
  outEdges(n) {
    if (!this.out) {
      this.out = new Map();
      for (const e of this.E) {
        if (e.kind === "dormant" && !this.dormantOn.has(e.key)) continue;
        if (!this.out.has(e.i)) this.out.set(e.i, []);
        this.out.get(e.i).push(e);
        if (e.kind !== "fcm" && e.kind !== "transmit") { if (!this.out.has(e.j)) this.out.set(e.j, []); this.out.get(e.j).push({ ...e, i: e.j, j: e.i, ref: e }); }
      }
    }
    return this.out.get(n) || [];
  },

  writeTubes() {
    const P = this.P;
    for (const e of this.E) {
      const ts = this.tubeSets[e.mesh], k = e.inst * 3;
      if (ts.iWidth[e.inst] === 0) continue;
      const i = e.i * 3, j = e.j * 3;
      ts.iA[k] = P[i]; ts.iA[k + 1] = P[i + 1]; ts.iA[k + 2] = P[i + 2];
      ts.iB[k] = P[j]; ts.iB[k + 1] = P[j + 1]; ts.iB[k + 2] = P[j + 2];
    }
    for (const ts of this.tubeSets) ts.g.attributes.iA.needsUpdate = ts.g.attributes.iB.needsUpdate = true;
  },

  // 屏幕上离鼠标最近的节点
  pick(mx, my, maxPx) {
    const cam = globe.camera(), v = new THREE.Vector3(), camPos = cam.position;
    let best = -1, bd = maxPx * maxPx;
    for (let i = 0; i < this.N; i++) {
      if (this.pAlpha[i] === 0) continue;
      v.set(this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2]);
      if (v.dot(camPos) / v.length() < R * 0.9) continue;           // 背面
      v.project(cam);
      const sx = (v.x + 1) / 2 * innerWidth, sy = (1 - v.y) / 2 * innerHeight;
      const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d2 < bd) { bd = d2; best = i; }
    }
    return best;
  },
  nodeInfo(i) { const ci = Math.floor(i / this.K); return { iso: this.isos[ci], code: S.codes[i % this.K] }; },

  // 从事件所在国的对应因素出发，沿权重网向外传导，逐段点亮（解释用，不是推演结果）
  startCascade(ev) {
    const seedCode = seedNode(ev.family);
    const iso = ev.iso3 || ev.actor2 || ev.actor1;
    const seed = this.idx(iso, seedCode);
    if (seed < 0) { this.cascade = null; return null; }
    this.outEdges(seed);
    const t0 = performance.now() / 1000 + 0.3, HOP = 0.9, at = new Map(), steps = [];
    let frontier = [{ n: seed, s: 1 }]; const seen = new Set([seed]);
    for (let hop = 0; hop < 4 && frontier.length; hop++) {
      const next = [];
      for (const f of frontier) {
        const cand = (this.out.get(f.n) || []).map((e) => ({ e, s: f.s * Math.abs(e.w) })).filter((c) => c.s > 0.03)
          .sort((a, b) => b.s - a.s).slice(0, hop === 0 ? 5 : 3);
        for (const c of cand) {
          const real = c.e.ref || c.e;
          if (!at.has(real)) at.set(real, t0 + hop * HOP);
          if (!seen.has(c.e.j)) { seen.add(c.e.j); next.push({ n: c.e.j, s: c.s }); steps.push({ hop, from: c.e.i, to: c.e.j, w: c.e.w, s: c.s, kind: c.e.kind }); }
        }
      }
      frontier = next.sort((a, b) => b.s - a.s).slice(0, 6);
    }
    this.cascade = { at, until: t0 + 4 * HOP + 6, times: [...new Set(at.values())].sort() };
    this.refreshEdgeStyle();
    return { seed, steps };
  },
  stopCascade() { if (this.cascade) { this.cascade = null; this.refreshEdgeStyle(); } },
};

// ------------------------------------------------------------------ 平时的冲击流动
// 不用点：每隔一会儿从活跃的因素里挑一条耦合强的管子放出一道冲击，到达后有一定概率继续往下游走，
// 这样随时能看到「一个因素拉动另一个」的链条。强度按 耦合×活跃度 抽样，只是示意。
const Ambient = {
  nextAt: 0,
  tick(t) {
    if (Story.active || Net.cascade || !S.layers.net || document.hidden) return;
    if (t < this.nextAt || Net.flights.length > 14) return;
    this.nextAt = t + 0.55 + Math.random() * 0.5;
    const pool = Net.ambientPool || [];
    if (!pool.length) return;
    let tot = 0; for (const e of pool) tot += e.coupling * (0.3 + Net.act[e.i]);
    let r = Math.random() * tot, pick = pool[0];
    for (const e of pool) { r -= e.coupling * (0.3 + Net.act[e.i]); if (r <= 0) { pick = e; break; } }
    this.launch(pick, t, 0, 0.55);
  },
  launch(e, t, depth, amt) {
    Net.fly(e, t, amt, { next: (f, ta) => {
      if (depth >= 3 || Math.random() > 0.7) return;
      const outs = Net.outEdges(f.to).filter((x) => x.kind === "fcm" && Math.abs(x.w) * (0.3 + Net.act[x.i]) > 0.05);
      if (!outs.length) return;
      outs.sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
      const nx = outs[Math.floor(Math.random() * Math.min(3, outs.length))];
      this.launch(nx, ta + 0.1, depth + 1, amt * 0.8);
    } });
  },
};

// ------------------------------------------------------------------ 传导演示（打开页面自动播放一次）
// 假设情景，用来说明网是怎么连的：每一步都用因素清单里真实存在的一条边，字幕里的依据取自 edges.csv。
const STORY = {
  iso: "EGY",
  head: "演示：假设埃及遭遇严重干旱，看冲击怎样沿因素网一步步传开（示意，不是预测）",
  steps: [
    { at: 2.2, hops: [["CLIM", "FOOD"]] },
    { at: 5.0, hops: [["CLIM", "LOG"]] },
    { at: 7.8, hops: [["LOG", "TRD"], ["LOG", "FOOD"]] },
    { at: 10.6, hops: [["LOG", "FX"], ["FOOD", "FX"]] },
    { at: 13.4, hops: [["FX", "FOOD"], ["FOOD", "UNR"], ["FX", "DEBT"]], note: "回路：本币贬值又推高进口粮价，粮价再消耗外汇，越拉越紧" },
    { at: 16.4, spill: ["FX", "FOOD", "LOG", "UNR"], note: "压力沿地理和贸易关系传到邻国的同类因素" },
  ],
  end: 22,
};
const Story = {
  active: false,
  start() {
    if (!S.data || Net.idx(STORY.iso, "CLIM") < 0) return;
    Net.stopCascade();
    this.active = true; this.t0 = performance.now() / 1000; this.k = 0;
    const c = S.byIso.get(STORY.iso);
    globe.controls().autoRotate = false;
    // 镜头对准演示涉及的因素实际所在的地方
    const codes = ["CLIM", "FOOD", "LOG", "TRD", "FX", "UNR", "DEBT"].map((k) => Net.place[Net.idx(STORY.iso, k)]).filter(Boolean);
    const lat = codes.reduce((s, p) => s + p.lat, 0) / codes.length, lng = codes.reduce((s, p) => s + p.lng, 0) / codes.length;
    const span = Math.max(...codes.map((p) => Math.hypot(p.lat - lat, p.lng - lng)));
    globe.pointOfView({ lat: lat - span * 0.35, lng, altitude: Math.min(0.9, Math.max(0.22, span / 22)) }, 1600);
    $("#story").hidden = false; $("#story-head").textContent = STORY.head; $("#story-steps").innerHTML = "";
    Net.refreshEdgeStyle();
    setTimeout(() => { if (this.active) Net.kick[Net.idx(STORY.iso, "CLIM")] = 1.2; }, 1200);
  },
  stop() {
    if (!this.active) return;
    this.active = false; $("#story").hidden = true;
    globe.controls().autoRotate = S.layers.rotate;
    Net.refreshEdgeStyle();
  },
  edgeMeta(sCode, tCode) { return S.data.network.edges.find((e) => e.s === sCode && e.t === tCode); },
  tick(t) {
    if (!this.active) return;
    const el = t - this.t0;
    while (this.k < STORY.steps.length && el >= STORY.steps[this.k].at) { this.run(STORY.steps[this.k], this.k, t); this.k++; }
    if (el > STORY.end) this.stop();
  },
  run(step, k, t) {
    const lines = [];
    if (step.hops) for (const [a, b] of step.hops) {
      const i = Net.idx(STORY.iso, a), j = Net.idx(STORY.iso, b);
      const e = Net.E.find((x) => x.kind === "fcm" && x.i === i && x.j === j);
      const m = this.edgeMeta(a, b);
      if (!e || !m) continue;
      Net.fly(e, t, 0.9, { tag: "demo" });
      const tag = m.label.startsWith("事实") ? "fact" : m.label === "主观" ? "subj" : "infer";
      lines.push(`<b>${esc(S.nodeMeta.get(a).name)} → ${esc(S.nodeMeta.get(b).name)}</b>
        <span class="mono ${m.w < 0 ? "neg" : "pos"}">${m.w > 0 ? "+" : ""}${m.w.toFixed(2)}</span>
        <span class="tag ${tag}">${esc(m.label)}</span><br><small>${esc(m.basis.split(/[；。]/)[0])}</small>`);
    }
    if (step.spill) {
      for (const code of step.spill) {
        const i = Net.idx(STORY.iso, code);
        for (const e of Net.E) if (e.kind === "spatial" && (e.i === i || e.j === i)) Net.fly(e, t + Math.random() * 0.6, 0.7, { tag: "demo", reverse: e.j === i });
      }
      const c = S.byIso.get(STORY.iso);
      globe.pointOfView({ lat: c.lat - 4, lng: c.lng + 4, altitude: 0.95 }, 2200);
    }
    const li = document.createElement("li");
    li.innerHTML = (step.note ? `<p class="story-note">${esc(step.note)}</p>` : "") + lines.join("<br>");
    const box = $("#story-steps"); box.appendChild(li);
    while (box.children.length > 1) box.removeChild(box.firstChild);
  },
};

// ------------------------------------------------------------------ 事件
const Events = {
  build() {
    const evs = (S.data.events || []).slice(0, 500);
    this.evs = evs;
    if (!this.points) {
      const g = new THREE.BufferGeometry();
      this.mat = new THREE.ShaderMaterial({ vertexShader: PointShader.vertex, fragmentShader: PointShader.fragment,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uScale: { value: 300 } } });
      this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; this.points.renderOrder = 4;
      globe.scene().add(this.points);
    }
    const n = evs.length, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), al = new Float32Array(n);
    const c = new THREE.Color();
    evs.forEach((e, k) => {
      const v = unitVec(e.lat, e.lon).multiplyScalar(R * 1.006);
      pos.set([v.x, v.y, v.z], k * 3);
      c.set(FAMILY_COLORS[e.family] || FAMILY_COLORS[e.family.split(":")[0]] || "#dddddd");
      col.set([c.r, c.g, c.b], k * 3);
      size[k] = 6 + 22 * Math.sqrt(e.impact); al[k] = 0.95;
    });
    const g = this.points.geometry;
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(al, 1));
    this.pos = pos;
    this.applyVisibility();
  },
  applyVisibility() {
    this.points.visible = S.layers.events;
    const top = S.layers.events ? this.evs.slice(0, 18) : [];
    globe.ringsData(top).ringLat((e) => e.lat).ringLng((e) => e.lon).ringAltitude(0.007)
      .ringColor((e) => () => (FAMILY_COLORS[e.family] || FAMILY_COLORS[e.family.split(":")[0]] || "#ffffff") + "aa")
      .ringMaxRadius((e) => 1.5 + 6 * Math.sqrt(e.impact)).ringPropagationSpeed(1.2).ringRepeatPeriod(1800);
  },
  pick(mx, my, maxPx) {
    if (!S.layers.events) return -1;
    const cam = globe.camera(), v = new THREE.Vector3();
    let best = -1, bd = maxPx * maxPx;
    this.evs.forEach((e, k) => {
      v.set(this.pos[k * 3], this.pos[k * 3 + 1], this.pos[k * 3 + 2]);
      if (v.dot(cam.position) / v.length() < R * 0.9) return;
      v.project(cam);
      const sx = (v.x + 1) / 2 * innerWidth, sy = (1 - v.y) / 2 * innerHeight;
      const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d2 < bd) { bd = d2; best = k; }
    });
    return best;
  },
};

// ------------------------------------------------------------------ 动画循环、标签、悬停
let lastT = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  const t = now / 1000;
  const alt = globe.pointOfView().altitude;
  const cz = Net.cascade;
  const hopDue = cz && cz.times.length && cz.times[0] <= t;
  if (hopDue) cz.times.shift();
  if (cz && t > cz.until) Net.cascade = null;
  if (hopDue || Math.abs(alt - (Net.styleAlt ?? alt)) > 0.08 || (Net.pendingSnap && Net.pendingSnap <= t)) Net.refreshEdgeStyle();
  // 接通时刻到了就刷新一次样式
  if (Net.snapTimes) {
    let next = Infinity;
    for (const v of Net.snapTimes.values()) if (v > t && v < next) next = v;
    Net.pendingSnap = next === Infinity ? 0 : next;
  }
  Net.tubeMat.uniforms.uRes.value.set(innerWidth, innerHeight);
  Net.tubeMat.uniforms.uTime.value = t;
  const scale = innerHeight * 0.5 * globe.camera().projectionMatrix.elements[5] * 0.06;
  Net.pointMat.uniforms.uScale.value = scale;
  if (Events.mat) Events.mat.uniforms.uScale.value = scale * 0.8;
  Story.tick(t); Ambient.tick(t); if (S.brief) Brief.tick(t); Net.tickFlights(t);
  Net.step(t, dt);
  if (S.flat) globe.render(Net, S);
  updateLabels(alt);
  document.body.classList.toggle("globe-far", alt > 1.4);   // 远看时要道只留菱形，不写名字
  requestAnimationFrame(loop);
}

const labelBox = $("#node-labels");
let labelIso = null, labelEls = [];
function updateLabels(alt) {
  let iso = null;
  if (Story.active && alt < 0.8) iso = STORY.iso;
  else if (alt < 0.75 && S.layers.net) {
    if (S.view.iso) iso = S.view.iso;
    else {
      const pov = globe.pointOfView(), c = unitVec(pov.lat, pov.lng);
      let bd = Infinity;
      for (const ci of Net.isos) { const x = S.byIso.get(ci); if (!x) continue; const d = angDist2(c, unitVec(x.lat, x.lng)); if (d < bd) { bd = d; iso = ci; } }
    }
  }
  if (iso !== labelIso) {
    labelBox.innerHTML = ""; labelEls = [];
    labelIso = iso;
    if (iso) S.codes.forEach((code, k) => { const sp = document.createElement("span"); sp.textContent = S.nodeMeta.get(code).name; labelBox.appendChild(sp); labelEls.push(sp); });
  }
  if (!iso) return;
  // 标签去重叠：按节点活跃度从高到低摆放，和已摆好的标签相撞就不显示
  const base = S.nodeIdx.get(iso), cam = globe.camera(), v = new THREE.Vector3();
  const score = (k) => Net.act[base + k] + 4 * Net.kick[base + k];
  const order = labelEls.map((_, k) => k).sort((a, b) => score(b) - score(a));
  const placed = [];
  for (const k of order) {
    const sp = labelEls[k], i = base + k;
    const on = S.families.has(DIM_ORDER[Net.dim[i]]);
    v.set(Net.P[i * 3], Net.P[i * 3 + 1], Net.P[i * 3 + 2]);
    const front = v.dot(cam.position) / v.length() > R * 0.95;
    if (!on || !front) { sp.style.display = "none"; continue; }
    v.project(cam);
    const x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight;
    const w = sp.textContent.length * 11 + 6, h = 15, bx = x - w / 2, by = y - h * 1.3;
    if (placed.some((b) => bx < b[0] + b[2] && b[0] < bx + w && by < b[1] + b[3] && b[1] < by + h)) { sp.style.display = "none"; continue; }
    placed.push([bx, by, w, h]);
    sp.style.display = ""; sp.style.left = x + "px"; sp.style.top = y + "px";
    sp.style.color = DIM_COLORS[DIM_ORDER[Net.dim[i]]];
    const kk = Net.kick[i];
    sp.classList.toggle("hit", kk > 0.15);
  }
}

const tip = $("#tooltip");
let hoverRaf = 0;
document.addEventListener("pointermove", (ev) => {
  if (ev.target.closest && ev.target.closest(".panel")) { tip.hidden = true; return; }
  cancelAnimationFrame(hoverRaf);
  hoverRaf = requestAnimationFrame(() => hover(ev.clientX, ev.clientY));
});
function hover(mx, my) {
  if (!S.data || !Net.N) return;
  const k = Events.pick(mx, my, 9);
  let html = "";
  if (k >= 0) {
    const e = Events.evs[k];
    html = `<b>${esc(e.kind)}</b> · ${esc(fmtTime(e.last_seen || e.first_seen))}<br>${esc(e.title).slice(0, 140)}<br>
      <span class="mono">影响分 ${e.impact.toFixed(3)}</span>`;
  } else if (globe.pointOfView().altitude < 1.3) {
    const i = Net.pick(mx, my, 8);
    if (i >= 0) {
      const { iso, code } = Net.nodeInfo(i), c = S.byIso.get(iso), m = S.nodeMeta.get(code);
      const x = c && c.x[code] != null ? c.x[code] : null;
      html = `<b>${esc(m.name)}</b> · ${esc(c ? c.name : iso)}<br><span class="mono">活跃度 ${Net.act[i].toFixed(2)}${x != null ? `，压力指数 ${x.toFixed(2)}` : ""}</span><br>
        ${placeHTML(Net.place[i], true)}<br><span style="color:var(--ink-2)">${esc(m.dimension)} · 点击看它的连线</span>`;
    }
  }
  if (!html) { tip.hidden = true; document.body.style.cursor = ""; return; }
  tip.innerHTML = html; tip.hidden = false; document.body.style.cursor = "pointer";
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(innerWidth - w - 8, mx + 14) + "px"; tip.style.top = Math.min(innerHeight - h - 8, my + 14) + "px";
}
$("#globe").addEventListener("click", (ev) => {
  if (!S.data) return;
  const k = Events.pick(ev.clientX, ev.clientY, 9);
  if (k >= 0) { openEvent(Events.evs[k], false); return; }
  if (globe.pointOfView().altitude < 1.3) {
    const i = Net.pick(ev.clientX, ev.clientY, 8);
    if (i >= 0) { const n = Net.nodeInfo(i); S.view = { kind: "node", iso: n.iso, code: n.code }; Net.refreshEdgeStyle(); renderDetail(); }
  }
}, true);

// ------------------------------------------------------------------ 面板
function buildUI() {
  const sel = $("#target-select");
  sel.innerHTML = S.data.targets.map((t) => `<option value="${t.id}">${esc(t.short)}</option>`).join("");
  sel.value = S.target;
  const setPlain = () => { const t = S.data.targets.find((t) => t.id === S.target); $("#target-plain").textContent = t ? t.plain : ""; };
  setPlain();
  sel.addEventListener("change", () => { S.target = sel.value; setPlain(); applyFill(); renderDetail(); });
  const counts = {};
  S.data.network.nodes.forEach((n) => { counts[n.dimension] = (counts[n.dimension] || 0) + 1; });
  const chips = $("#family-chips");
  chips.innerHTML = DIM_ORDER.filter((d) => counts[d]).map((d) =>
    `<button type="button" class="chip" aria-pressed="true" data-dim="${d}" style="--c:${DIM_COLORS[d]}"><i></i>${d}<small>${counts[d]}</small></button>`).join("");
  chips.addEventListener("click", (ev) => {
    const b = ev.target.closest(".chip"); if (!b) return;
    const d = b.dataset.dim;
    if (S.families.has(d)) S.families.delete(d); else S.families.add(d);
    b.setAttribute("aria-pressed", S.families.has(d)); Net.refreshEdgeStyle();
  });
  const setAll = (on) => { S.families = new Set(on ? DIM_ORDER : []); chips.querySelectorAll(".chip").forEach((b) => b.setAttribute("aria-pressed", on)); Net.refreshEdgeStyle(); };
  $("#family-all").onclick = () => setAll(true); $("#family-none").onclick = () => setAll(false);
  const bind = (id, key, fn) => { const el = $(id); el.checked = S.layers[key]; el.onchange = () => { S.layers[key] = el.checked; fn(); }; };
  bind("#t-fill", "fill", applyFill);
  bind("#t-net", "net", () => Net.refreshEdgeStyle());
  bind("#t-events", "events", () => Events.applyVisibility());
  bind("#t-choke", "choke", buildChokepoints);
  $("#story-play").onclick = () => Story.start();
  $("#story-skip").onclick = () => Story.stop();
  bind("#t-rotate", "rotate", () => { globe.controls().autoRotate = S.layers.rotate; });
  const ctl = $("#controls");
  if (innerWidth < 760) ctl.classList.add("collapsed");
  $("#controls-toggle").onclick = () => { ctl.classList.toggle("collapsed"); $("#controls-toggle").setAttribute("aria-expanded", !ctl.classList.contains("collapsed")); };
  $("#detail").addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-go]"); if (!a) return;
    const [kind, v1, v2] = a.dataset.go.split("|");
    Net.stopCascade();
    if (kind === "overview") { S.view = { kind: "overview" }; Net.refreshEdgeStyle(); applyFill(); }
    else if (kind === "country") { selectCountry(v1, true); return; }
    else if (kind === "event") { const e = S.data.events.find((x) => x.id === v1); if (e) { openEvent(e, true); return; } }
    else if (kind === "node") { S.view = { kind: "node", iso: v1, code: v2 }; Net.refreshEdgeStyle(); }
    renderDetail();
  });
}

function openEvent(e, fly) {
  if (e.briefId) { Brief.open(e.briefId, fly); return; }
  Story.stop();
  const path = Net.startCascade(e);
  S.view = { kind: "event", ev: e, iso: S.view.iso, path };
  if (fly) globe.pointOfView({ lat: e.lat, lng: e.lon, altitude: 0.7 }, 1200);
  globe.controls().autoRotate = false; S.layers.rotate = false; $("#t-rotate").checked = false;
  renderDetail();
}

function selectCountry(iso, fly) {
  Story.stop();
  Net.stopCascade();
  const c = S.byIso.get(iso); if (!c) return;
  S.view = { kind: "country", iso };
  if (fly) globe.pointOfView({ lat: c.lat, lng: c.lng, altitude: 0.75 }, 1300);
  globe.controls().autoRotate = false; S.layers.rotate = false; $("#t-rotate").checked = false;
  applyFill(); Net.refreshEdgeStyle(); renderDetail();
}

function seedNode(family) {
  const f = family || "";
  if (f === "violence" || f === "mass_violence") return "CON";
  if (f === "posture") return "POS";
  if (f === "threat" || f === "coercion") return "GRY";
  if (f === "protest") return "UNR";
  if (f === "sanction") return "SANC";
  if (f === "agreement" || f === "cooperation") return "DIP";
  if (f === "natural:DR") return "CLIM";
  if (f.startsWith("natural")) return "HAZ";
  return "CON";
}

function targetOf(id) { return S.data.targets.find((t) => t.id === id); }

function renderDetail() {
  const box = $("#detail-body"), v = S.view, d = S.data;
  $("#detail").classList.toggle("hidden-mobile", v.kind === "overview");
  if (v.kind === "brief") { box.innerHTML = Brief.html(); $("#detail").classList.remove("hidden-mobile"); return; }
  if (v.kind === "country") box.innerHTML = countryHTML(S.byIso.get(v.iso));
  else if (v.kind === "event") box.innerHTML = eventHTML(v.ev);
  else if (v.kind === "node") box.innerHTML = nodeHTML(v.iso, v.code);
  else box.innerHTML = overviewHTML();
}

function overviewHTML() {
  const d = S.data, t = targetOf(S.target);
  const ranked = d.countries.filter((c) => typeof c.p[S.target] === "number").sort((a, b) => b.p[S.target] - a.p[S.target]).slice(0, 10);
  const f = d.status.forecast;
  let h = `<h3>全球态势</h3><p class="sub">${esc(t.short)}：概率最高的 10 个国家</p>`;
  if (ranked.length) {
    h += `<div class="bars" style="margin-top:10px">` + ranked.map((c) =>
      `<div class="bar" data-go="country|${c.iso3}" style="cursor:pointer"><span>${esc(c.name)}</span><i style="--w:${(c.p[S.target] * 100).toFixed(1)}%"></i><span>${pct(c.p[S.target])}</span></div>`).join("") + `</div>
      <p class="note"><span class="tag infer">模型推断</span> ${esc(t.skill)}</p>`;
  } else h += `<p class="note">还没有统计层的预测。在 Mac 上运行 <code>python -m geosponge.model issue</code> 后重建。</p>`;
  const evs = (d.events || []).slice(0, 8);
  h += `<h4>影响最大的事件</h4>` + (evs.length ? evs.map(evRow).join("") : `<p class="note">还没有事件快照。运行抓取管道后重建。</p>`);
  const act = Net.dormantList ? Net.dormantList.length : 0;
  h += `<h4>网络状态</h4><p class="note">已接通的休眠连线 ${act} 条。${d.status.fcm_engine ? "" : "节点上的「压力指数」目前由冲突概率和事件冲击拼出，不是概率；概率只看地面颜色。完整推演要等第 2 期 FCM 引擎上线。"}</p>`;
  if (f) h += `<p class="note">预测批次 ${esc(f.run_id)}，模型 ${esc(f.model)} ${esc(f.model_version || "")}，共 ${f.n} 条，全部留档可复盘。</p>`;
  if (d.status.events && d.status.events.attribution) h += `<p class="note">事件数据来源：${esc(d.status.events.attribution)}</p>`;
  return h;
}

function evRow(e) {
  return `<div class="ev" data-go="event|${esc(e.id)}"><div class="ev-meta"><span style="color:${FAMILY_COLORS[e.family] || FAMILY_COLORS[e.family.split(":")[0]] || "#ccc"}">● ${esc(e.kind)}</span>
    <span>${esc(fmtTime(e.last_seen || e.first_seen))}</span><span>影响 ${e.impact.toFixed(3)}</span></div><div class="ev-title">${esc(e.title).slice(0, 120)}</div></div>`;
}

function countryHTML(c) {
  if (!c) return overviewHTML();
  const t = targetOf(S.target), p = c.p[S.target];
  let h = `<button class="back" data-go="overview" type="button">← 全球</button>
    <h3 style="margin-top:8px">${esc(c.name)}</h3><p class="sub">${esc(c.name_en)}${c.nuclear ? " · 拥有核武器" : ""}</p>`;
  if (typeof p === "number") {
    h += `<div class="big"><b>${pct(p)}</b><span>${esc(t.short)}</span></div>
      <p class="note">${esc(t.plain)}。<span class="tag infer">模型推断</span></p><p class="note">${esc(t.skill)}</p>`;
    h += `<h4>其他问题</h4><div class="kv">` + S.data.targets.filter((x) => x.id !== S.target && typeof c.p[x.id] === "number")
      .map((x) => `<span>${esc(x.short)}</span><span>${pct(c.p[x.id])}</span>`).join("") + `</div>`;
    const t05 = c.p.T05_intensity_3m, cls = S.data.status.forecast && S.data.status.forecast.t05_classes;
    if (Array.isArray(t05) && cls) {
      h += `<h4>未来 3 个月死亡人数分布</h4><div class="bars">` + t05.map((q, i) =>
        `<div class="bar"><span>${esc(cls[i])} 人</span><i style="--w:${(q * 100).toFixed(1)}%;--c:${i >= 3 ? "#ff5a3c" : i >= 2 ? "#e07a3a" : "#7f8c99"}"></i><span>${pct(q)}</span></div>`).join("") + `</div>`;
    }
  } else h += `<p class="note">这个国家暂无统计层预测。</p>`;
  const xs = Object.entries(c.x).filter(([k, v]) => Math.abs(v) > 0.01).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 10);
  if (xs.length) {
    h += `<h4>被拉动的因素</h4><div class="factor-list">` + xs.map(([k, v]) => {
      const m = S.nodeMeta.get(k); if (!m) return "";
      return `<div class="factor" data-go="node|${c.iso3}|${k}" style="cursor:pointer;--c:${DIM_COLORS[m.dimension]}"><i></i><span>${esc(m.name)}</span><span>${v > 0 ? "+" : ""}${v.toFixed(2)}</span></div>`;
    }).join("") + `</div><p class="note">冲突烈度、政权稳定由统计层概率换算，其余来自近期事件的冲击。点因素看它的连线和权重。</p>`;
  }
  const dl = (Net.dormantList || []).filter((x) => x.iso === c.iso3);
  if (dl.length) h += `<h4>已接通的休眠连线</h4><div style="display:grid;gap:6px">` + dl.map((x) =>
    `<div class="dorm"><b>${esc(x.id)} ${esc(x.edge)}${x.from ? `（来自 ${esc((S.byIso.get(x.from) || {}).name || x.from)}）` : ""}</b>${esc(x.meaning)} <span class="tag ${tagCls(x.label)}">${esc(x.label)}</span></div>`).join("") + `</div>`;
  const evs = (S.data.events || []).filter((e) => e.iso3 === c.iso3 || e.actor1 === c.iso3 || e.actor2 === c.iso3).slice(0, 6);
  if (evs.length) h += `<h4>相关事件</h4>` + evs.map(evRow).join("");
  return h;
}

function tagCls(label) { return /事实/.test(label) ? "fact" : /主观/.test(label) ? "subj" : "infer"; }

function nodeHTML(iso, code) {
  const c = S.byIso.get(iso), m = S.nodeMeta.get(code); if (!m) return overviewHTML();
  const x = c && c.x[code] != null ? c.x[code] : null;
  const edges = S.data.network.edges;
  const out = edges.filter((e) => e.s === code).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  const inc = edges.filter((e) => e.t === code).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  const row = (e, other) => { const o = S.nodeMeta.get(other);
    return `<div class="edge-row" data-go="node|${iso}|${other}" style="cursor:pointer" title="${esc(e.basis)}"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${DIM_COLORS[o.dimension]}"></i> ${esc(o.name)}
      <span class="tag ${tagCls(e.label)}">${esc(e.label)}</span>${e.sd ? ` <span class="tag subj">随状态变 ${esc(e.sd)}</span>` : ""}</span>
      <b class="${e.w >= 0 ? "pos" : "neg"}">${e.w >= 0 ? "+" : ""}${e.w.toFixed(2)}</b></div>`; };
  let h = `<button class="back" data-go="country|${iso}" type="button">← ${esc(c ? c.name : iso)}</button>
    <h3 style="margin-top:8px"><span style="color:${DIM_COLORS[m.dimension]}">●</span> ${esc(m.name)}</h3>
    <p class="sub">${esc(m.dimension)} · ${esc(c ? c.name : iso)}${x != null ? ` · 压力指数 ${x.toFixed(2)}` : ""}</p>
    <p class="note">${Net.idx(iso, code) >= 0 ? placeHTML(Net.place[Net.idx(iso, code)]) : ""}</p>
    ${m.definition ? `<p class="note">${esc(m.definition)}${m.positive_means ? `。${esc(m.positive_means)}` : ""}</p>` : ""}
    <p class="note">管子越粗权重越大；<span class="pos">正号</span>表示推高，<span class="neg">负号</span>表示压低。数值是专家初值，尚未回测校准 <span class="tag subj">主观</span></p>
    <h4>它影响谁（${out.length}）</h4>${out.map((e) => row(e, e.t)).join("") || `<p class="note">无</p>`}
    <h4>谁影响它（${inc.length}）</h4>${inc.map((e) => row(e, e.s)).join("") || `<p class="note">无</p>`}`;
  return h;
}

function eventHTML(e) {
  const f = e.factors || {};
  const names = { severity: "严重度", actor_weight: "当事方分量", geo_criticality: "地理关键度", credibility: "可信度", time_decay: "时间衰减", anomaly: "异常度" };
  const nm = (iso) => (S.byIso.get(iso) || {}).name || iso || "";
  let h = `<button class="back" data-go="${S.view.iso ? "country|" + S.view.iso : "overview"}" type="button">← 返回</button>
    <h3 style="margin-top:8px;font-size:18px">${esc(e.title)}</h3>
    <p class="sub">${esc(e.kind)} · ${esc(fmtTime(e.first_seen))}${e.last_seen && e.last_seen !== e.first_seen ? " 至 " + esc(fmtTime(e.last_seen)) : ""}</p>
    <p class="note">${[e.actor1, e.actor2].filter(Boolean).map(nm).join(" → ")}${e.chokepoint ? ` · 涉及要道 ${esc(e.chokepoint)}` : ""}${e.fatalities ? ` · 死亡 ${e.fatalities}` : ""}</p>
    <p class="note"><span class="tag fact">事实</span> 有媒体或机构报道 · <span class="tag infer">模型推断</span> 影响分</p>
    <div class="big"><b style="font-size:32px">${e.impact.toFixed(3)}</b><span>影响分 = 下面六项相乘</span></div>
    <div class="kv" style="margin-top:8px">` + Object.entries(names).map(([k, n]) => `<span>${n}</span><span>${f[k] == null ? "—" : Number(f[k]).toFixed(2)}</span>`).join("") + `</div>
    <p class="note">来源：${esc(e.sources || "")}${e.n_outlets ? `，${e.n_outlets} 家媒体` : ""}</p>`;
  if (e.url && /^https?:\/\//.test(e.url)) h += `<p class="note"><a href="${esc(e.url)}" target="_blank" rel="noopener">打开原始报道</a></p>`;
  const path = S.view.path;
  if (path && path.steps.length) {
    const lab = (i) => { const n = Net.nodeInfo(i), c = S.byIso.get(n.iso); return `${esc(S.nodeMeta.get(n.code).name)}<small style="color:var(--ink-3)">·${esc(c ? c.name : n.iso)}</small>`; };
    h += `<h4>可能的传导路径（地球上正在逐段点亮）</h4><div>` + path.steps.slice(0, 12).map((st) =>
      `<div class="edge-row"><span>${"　".repeat(st.hop)}${lab(st.from)} → ${lab(st.to)}</span><b class="${st.w >= 0 ? "pos" : "neg"}">${st.w >= 0 ? "+" : ""}${st.w.toFixed(2)}</b></div>`).join("") +
      `</div><p class="note">按权重从强到弱沿网络展开四步，用来说明冲击可能往哪里走，不是推演结果 <span class="tag subj">解释用</span></p>`;
  }
  return h;
}

// ------------------------------------------------------------------ 首页「此刻」模式：事件 → 影响链 → 观察信号
// 有 data/brief.json 时启用。每件事的影响链逐跳映射到因素网节点（国家 × 因素），冲击亮光沿链飞行。
const TYPE_COL = { "事实": "#ffffff", "推断": "#6cc3ff", "判断": "#ff8fb1" };
const Brief = {
  free: false, playT: 0, cur: null, lit: -1,
  score: (f) => f.sev * f.actor * f.geo * f.cred * f.decay * f.anom,
  prepare() {
    const B = S.brief;
    B.events.forEach((e) => { e.score = this.score(e.factors); });
    B.events.sort((a, b) => b.score - a.score);
    this.max = B.events[0].score;
    // 让事件出现在地球上（光点、波纹），并把链上的因素「激活」，网在热点处鼓起来
    S.data.events = B.events.map((e) => ({
      id: "brief:" + e.id, briefId: e.id, title: e.title, lat: e.lat, lon: e.lng, family: e.family || "violence",
      natural: (e.family || "").startsWith("natural"), impact: 0.15 + 0.85 * e.score / this.max, kind: e.kind,
      iso3: e.iso, first_seen: e.when, last_seen: e.when, sources: e.sources.map((s) => s.name).join("；"), factors: {},
    }));
    S.data.status.events = { as_of: B.as_of, attribution: "人工整理的公开报道，见每条来源" };
    for (const e of B.events) {
      const r = e.score / this.max;
      e.chain.forEach((n, i) => {
        const c = S.byIso.get(n.iso); if (!c) return;
        const v = i ? 0.2 + 0.6 * (n.s || 0.3) * (0.5 + 0.5 * r) : 0.45 + 0.55 * r;
        c.x[n.code] = Math.max(Math.abs(c.x[n.code] || 0), v);
        if (!i) c.tension = Math.max(c.tension || 0, 0.15 + 0.55 * r);
      });
    }
  },
  edges(add, idx) {
    for (const e of S.brief.events) e.chain.forEach((n, i) => {
      if (!i) return;
      const a = e.chain[n.from ?? i - 1];
      add(idx(a.iso, a.code), idx(n.iso, n.code), n.s || 0.3, "brief", { bev: e.id, hop: i });
    });
  },
  style(e) {   // 返回 [宽, 透明度, 颜色]；只画当前选中事件的链
    const on = S.view.kind === "brief" && !this.free && e.bev === S.view.id;
    if (!on) return [0, 0, null];
    const n = this.cur.chain[e.hop];
    return [0.55 + 1.1 * Math.abs(e.w), 1, TYPE_COL[n.t] || "#6cc3ff"];
  },
  ui() {
    document.body.classList.add("brief-mode");
    $("#status-line").textContent = `数据截至 ${S.brief.as_of} · 人工整理快照 · ${S.brief.events.length} 件事`;
    const box = document.createElement("aside");
    box.id = "brief-list"; box.className = "panel brief-list"; box.setAttribute("aria-label", "事件列表");
    box.innerHTML = `<button class="sheet-toggle" id="bl-toggle" type="button" aria-expanded="true">现在哪里出了事 · ${S.brief.events.length} 件</button>
      <div class="bl-body"><div class="bl-head"><h2>现在哪里出了事</h2><span class="tier free">第 1 层 · 免费</span></div><div id="bl-items"></div></div>`;
    document.body.appendChild(box);
    if (innerWidth < 760) box.classList.add("collapsed");
    $("#bl-toggle").onclick = () => { box.classList.toggle("collapsed"); $("#bl-toggle").setAttribute("aria-expanded", !box.classList.contains("collapsed")); };
    $("#bl-items").addEventListener("click", (ev) => { const b = ev.target.closest("[data-bid]"); if (b) { this.open(b.dataset.bid, true); if (innerWidth < 760) box.classList.add("collapsed"); } });
    const lab = document.createElement("div"); lab.id = "brief-labels"; lab.setAttribute("aria-hidden", "true"); document.body.appendChild(lab);
    $("#detail").addEventListener("click", (ev) => {
      const m = ev.target.closest("[data-mode]"); if (m) { this.setFree(m.dataset.mode === "free"); return; }
      if (ev.target.closest("[data-replay]")) this.play();
    });
    addEventListener("hashchange", () => { const id = location.hash.slice(1); if (id && id !== S.view.id) this.open(id, true); });
    this.renderList();
  },
  renderList() {
    $("#bl-items").innerHTML = S.brief.events.map((e, k) => `<button type="button" class="bl-ev" data-bid="${esc(e.id)}" aria-current="${S.view.id === e.id}">
      <span class="rk">${k + 1}</span><span class="t">${esc(e.title)}</span>
      <span class="m"><i class="${e.tone === "better" ? "better" : ""}"></i>${esc(e.kind)} · ${esc(e.place)} · ${esc(e.when)}</span>
      <span class="sc"><i class="${e.tone === "better" ? "better" : ""}" style="width:${(e.score / this.max * 100).toFixed(0)}%"></i></span></button>`).join("");
  },
  open(id, fly) {
    const e = S.brief.events.find((x) => x.id === id); if (!e) return;
    Story.stop(); Net.stopCascade();
    this.cur = e; S.view = { kind: "brief", id };
    try { history.replaceState(null, "", "#" + id); } catch (_) {}
    globe.controls().autoRotate = false; S.layers.rotate = false;
    if (fly) {
      const pts = (this.free ? [e.chain[0]] : e.chain).map((n) => { const i = Net.idx(n.iso, n.code); return i >= 0 ? Net.place[i] : { lat: n.lat, lng: n.lng }; });
      const vs = pts.map((p) => unitVec(p.lat, p.lng)), m = vs.reduce((s, v) => s.add(v), new THREE.Vector3()).normalize();
      const lat = 90 - Math.acos(clamp(m.y, -1, 1)) * 180 / Math.PI, lng = 90 - Math.atan2(m.z, m.x) * 180 / Math.PI;
      const span = Math.max(...vs.map((v) => Math.acos(clamp(v.dot(m), -1, 1)))) * 180 / Math.PI;
      const wide = innerWidth > 1100 ? 1 : innerWidth < 760 ? 1.7 : 1.25;
      globe.pointOfView({ lat: lat - (innerWidth < 760 ? Math.max(10, span * 0.6) : span * 0.12), lng: ((lng + 540) % 360) - 180, altitude: clamp(span / 26 * wide, 0.32, 2.3) }, 1500);
    }
    this.renderList(); Net.refreshEdgeStyle(); renderDetail(); this.play(1.4);
  },
  setFree(f) { this.free = f; if (this.cur) this.open(this.cur.id, true); },
  play(delay = 0.2) {
    const e = this.cur; if (!e || this.free) { this.sched = null; return; }
    const t0 = performance.now() / 1000 + delay, arrive = [t0], sched = [];
    e.chain.forEach((n, i) => {
      if (!i) return;
      const st = arrive[n.from ?? i - 1];
      arrive[i] = st + 1.6;
      sched.push({ i, st });
    });
    this.sched = { t0, arrive, jobs: sched, end: Math.max(...arrive) + 3.5, kicked: false };
    this.lit = -1;
  },
  tick(t) {
    const sc = this.sched, e = this.cur;
    if (sc && e && S.view.kind === "brief") {
      if (!sc.kicked && t >= sc.t0) { sc.kicked = true; const i0 = Net.idx(e.chain[0].iso, e.chain[0].code); if (i0 >= 0) Net.kick[i0] = 1.2; }
      for (const j of sc.jobs) {
        if (j.done || t < j.st) continue;
        j.done = true;
        const edge = Net.E.find((x) => x.kind === "brief" && x.bev === e.id && x.hop === j.i);
        if (edge) Net.fly(edge, t, 0.6 + 0.6 * (e.chain[j.i].s || 0.3), { tag: "demo" });
      }
      const reached = sc.arrive.reduce((k, a, i) => (t >= a ? Math.max(k, i) : k), -1);
      const litNow = sc.arrive.map((a, i) => t >= a).lastIndexOf(true);
      if (litNow !== this.lit) {
        this.lit = litNow;
        document.querySelectorAll("#detail [data-hop]").forEach((el) => el.classList.toggle("lit", t >= sc.arrive[+el.dataset.hop]));
      }
      if (t > sc.end && !RM()) this.play(0.5);
    }
    this.labels(t);
  },
  labels(t) {
    const box = $("#brief-labels"); if (!box) return;
    const e = this.cur;
    if (!e || this.free || S.view.kind !== "brief") { if (box.childElementCount) box.innerHTML = ""; return; }
    if (box.dataset.ev !== e.id) {
      box.dataset.ev = e.id;
      box.innerHTML = e.chain.map((n, i) => `<span><b>${i + 1}</b>${esc(n.name)}</span>`).join("");
    }
    const cam = globe.camera(), v = new THREE.Vector3(), placed = [];
    [...box.children].forEach((sp, i) => {
      const n = e.chain[i], k = Net.idx(n.iso, n.code);
      if (k < 0) { sp.style.display = "none"; return; }
      v.set(Net.P[k * 3], Net.P[k * 3 + 1], Net.P[k * 3 + 2]);
      if (v.dot(cam.position) / v.length() < R * 0.92) { sp.style.display = "none"; return; }
      v.project(cam);
      let x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight, g = 0;
      while (placed.some((p) => Math.abs(p[0] - x) < 150 && Math.abs(p[1] - y) < 24) && g < 6) { y += 26; g++; }
      placed.push([x, y]);
      sp.style.display = ""; sp.style.transform = `translate(${x}px, ${y}px)`;
      sp.classList.toggle("lit", !!this.sched && t >= this.sched.arrive[i]);
    });
  },
  html() {
    const e = this.cur, f = e.factors, hops = e.chain.length - 1;
    const fx = [["严重度", f.sev], ["当事方", f.actor], ["地理", f.geo], ["可信度", f.cred], ["时效", f.decay], ["异常度", f.anom]];
    const modes = `<div class="bmodes" role="group" aria-label="查看方式"><button type="button" data-mode="full" aria-pressed="${!this.free}">完整版</button><button type="button" data-mode="free" aria-pressed="${this.free}">免费版预览</button></div>`;
    let h = `${modes}<p class="sub">${esc(e.kind)} · ${esc(e.place)} · ${esc(e.when)} <span class="tier free">第 1 层 · 免费</span></p>
      <h3 style="margin-top:6px;font-size:19px">${esc(e.title)}</h3><p class="bsum">${esc(e.summary)}</p>
      <div class="formula">${fx.map((x) => `<span>${x[0]} <b>${x[1]}</b></span>`).join("<span>×</span>")}<span>=</span><b class="tot">影响分 ${e.score.toFixed(1)}</b></div>
      <ol class="bsrc">${e.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a></li>`).join("")}</ol>`;
    if (this.free) {
      return h + `<div class="lock"><b>付费版解锁这件事的完整分析</b><ul><li>${hops} 跳影响链，地球上逐跳播放，每跳标强弱、置信度和依据</li>
        ${e.outlook ? `<li>7 天和 30 天升级概率区间，写明“升级”的定义</li><li>${e.outlook.signals.length} 个“出现就说明在恶化”的信号</li>` : "<li>相关热点的升级概率和观察信号</li>"}</ul>
        <button type="button" class="cta" data-mode="full">切回完整版看看</button></div>`;
    }
    const tag = (t) => (t === "事实" ? "fact" : t === "判断" ? "subj" : "infer");
    h += `<h4 class="bh">它会波及谁 · ${hops} 跳 <span class="tier paid">第 2 层 · 付费</span><button type="button" class="link" data-replay>▶ 重播</button></h4><ol class="chain">` +
      e.chain.map((n, i) => `<li data-hop="${i}">${i ? `<div class="lk ${n.t === "判断" ? "judg" : ""}"><span class="sbar"><i style="width:${(n.s * 100).toFixed(0)}%;background:${TYPE_COL[n.t]}"></i></span>
        <span>强度 ${n.s}</span><span class="tag ${tag(n.t)}">${esc(n.t)}</span><span>置信度 ${esc(n.c)}</span>${n.from != null && n.from !== i - 1 ? `<span class="from">接第 ${n.from + 1} 步</span>` : ""}
        <div class="why">${esc(n.why)}</div></div>` : ""}<div class="nd"><b>${i + 1}</b><div><div class="nn">${esc(n.name)}</div><div class="ns">${esc(n.sub)} · <span style="color:${DIM_COLORS[(S.nodeMeta.get(n.code) || {}).dimension] || "#9aa7b4"}">${esc((S.nodeMeta.get(n.code) || {}).name || n.code)}</span></div></div></div></li>`).join("") + `</ol>`;
    const o = e.outlook;
    h += `<h4 class="bh">接下来盯什么 <span class="tier paid">第 3 层 · 付费</span></h4>`;
    if (!o) return h + `<p class="note">这件事不是冲突或封锁热点，不给升级概率，避免把没有回测依据的数字当成预测。</p>`;
    const bar = (lab, p) => `<div class="pr"><span>${lab}</span><span class="track"><i style="left:${p[0]}%;width:${p[1] - p[0]}%"></i></span><b>${p[0]}–${p[1]}%</b></div>`;
    const st = (s) => (s === "已出现" ? "s2" : s === "部分出现" ? "s1" : "s0");
    return h + `<p class="def"><b>“升级”指：</b>${esc(o.def)}</p>${bar("7 天", o.p7)}${bar("30 天", o.p30)}
      <ul class="sig">${o.signals.map((s) => `<li><span>${esc(s.text)}</span><span class="st ${st(s.state)}">${esc(s.state)}</span></li>`).join("")}</ul>
      <p class="note"><span class="tag subj">主观</span> 概率区间是分析员判断，模型尚未回测。到期会按“升级”定义对账。</p>`;
  },
};
const RM = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

window.GeoSponge = { globe: () => globe, select: selectCountry, state: S, net: Net, events: () => Events,
  hit: (mx, my) => Events.pick(mx, my, 9) >= 0 || (globe.pointOfView().altitude < 1.3 && Net.pick(mx, my, 8) >= 0) };
main();
})();
