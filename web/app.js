// 预印本雷达 — UI. Talks to the local server (src/server.ts); no build step.
// deno-lint-ignore-file no-window no-window-prefix -- browser code: `window` is right here
import { citationText, filterSaved, latestRevision, mergeSearch, publicLink } from "./library.js";
import { mountTopicTransfer, saveText } from "./topic-transfer.js";

// ---------------------------------------------------------------- helpers

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const main = $("#main");
const modal = $("#modal");
/** The web version (radar-web.js) answers the same /api/* requests inside the browser. */
const WEB = !!window.radarWeb;

async function api(path, { method = "GET", body, raw } = {}) {
  if (WEB) {
    try {
      return await window.radarWeb.request(path, { method, body: raw ? undefined : body });
    } catch (e) {
      throw new Error(e?.message || String(e));
    }
  }
  const headers = { "X-Radar": "1" };
  if (window.radarSession) headers["X-Radar-Session"] = window.radarSession;
  if (body !== undefined && !raw) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await res.json();
  } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement("div");
  el.className = "toast" + (err ? " err" : "");
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), err ? 6500 : 3200);
}
const fail = (e) => toast(e?.message || String(e), true);

const ICONS = {
  feed: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="m12 12 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3-8.7 8.7z"/><circle cx="8" cy="8" r="1.4"/>',
  star: '<path d="m12 3.2 2.7 5.5 6 .9-4.4 4.3 1 6-5.3-2.8-5.4 2.8 1-6L3.3 9.6l6-.9z"/>',
  download: '<path d="M12 3.5v11.5"/><path d="m7 10.5 5 5 5-5"/><path d="M4.5 20.5h15"/>',
  sliders:
    '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2.2h7.2a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M14 3.5v5h5"/>',
  up: '<path d="M7 10.5v9.5H4v-9.5z"/><path d="m7 10.5 4-7.5a2 2 0 0 1 3 2.1l-.9 4.4h5.6a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7"/>',
  down: '<g transform="rotate(180 12 12)"><path d="M7 10.5v9.5H4v-9.5z"/><path d="m7 10.5 4-7.5a2 2 0 0 1 3 2.1l-.9 4.4h5.6a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7"/></g>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1L20.5 8.5"/><path d="M20.5 3.5v5h-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  checks: '<path d="m2.5 12.5 4.5 4.5 9.5-10"/><path d="m12.5 16 1.5 1.5 8-9"/>',
  chev: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 6.5 2.5 8.5 2.5 8.5h-17S6 15.5 6 9"/><path d="M10.3 20.5a1.9 1.9 0 0 0 3.4 0"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6"/><path d="M12 17h.01"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4v4.5H8"/><path d="M12 7.5V12l3 2"/>',
};
const I = (name) => `<svg class="i" viewBox="0 0 24 24">${ICONS[name] ?? ""}</svg>`;

const pad = (n) => String(n).padStart(2, "0");
const WEEK = "日一二三四五六";
function fmtDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function dayLabel(d) {
  const a = new Date(d);
  a.setHours(0, 0, 0, 0);
  const b = new Date();
  b.setHours(0, 0, 0, 0);
  const diff = Math.round((a - b) / 864e5);
  if (diff === 0) return "今天";
  if (diff === -1) return "昨天";
  if (diff === 1) return "明天";
  return `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]}`;
}
const fmtWhen = (ts) => {
  const d = new Date(ts);
  return `${dayLabel(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function fmtIn(ts) {
  const m = Math.round((ts - Date.now()) / 60000);
  if (m <= 1) return "马上开始";
  if (m < 60) return `${m} 分钟后`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} 小时 ${m % 60} 分钟后` : `${h} 小时后`;
  return `${Math.round(h / 24)} 天后`;
}
const scheduleText = (s) =>
  !s.scheduleEnabled
    ? "已暂停"
    : s.scheduleMode === "daily"
    ? `每天 ${s.dailyTime}`
    : s.intervalUnit === "minutes"
    ? `每 ${s.intervalValue} 分钟`
    : s.intervalUnit === "days"
    ? `每 ${s.intervalValue} 天`
    : `每 ${s.intervalValue} 小时`;
const TRIGGER = { schedule: "自动推荐", manual: "手动推荐", tray: "从托盘推荐" };
const MODE = { merged: "合并PDF", separate: "逐篇PDF", digest: "摘要清单", brief: "每日简报" };

// preprint servers come from the backend (src/sources/registry.ts)
const sources = () => state.app?.sources ?? [];
const srcName = (id) => sources().find((s) => s.id === id)?.name ?? id;
const defaultSources = () => sources().filter((s) => s.default).map((s) => s.id);
const sourceGroups = () => state.app?.sourceGroups ?? [["multi", "综合"]];

function ensureSourceStyles() {
  if ($("#src-colors") || !sources().length) return;
  const el = document.createElement("style");
  el.id = "src-colors";
  el.textContent = sources().map((s) => `.src.${s.id}{--c:${s.color}}`).join("") +
    `@media (prefers-color-scheme: dark){${sources().map((s) => `.src.${s.id}{--c:${s.dark}}`).join("")}}`;
  document.head.append(el);
}

/** Toggleable chips for choosing preprint servers, one row per discipline; `id` names the container. */
function sourceChips(id, selected) {
  const chip = (s) =>
    `<button type="button" class="chip src-chip${selected.includes(s.id) ? " on" : ""}" data-src="${s.id}" aria-pressed="${selected.includes(s.id)}" title="${esc(s.field)}${
      s.pdf === "browser" ? "（PDF 需在浏览器中下载）" : ""
    }">${esc(s.name)}</button>`;
  const rows = sourceGroups()
    .map(([g, label]) => [g, label, sources().filter((s) => (s.group ?? "multi") === g)])
    .filter(([, , list]) => list.length)
    .map(([g, label, list]) =>
      `<div class="src-group"><button type="button" class="src-group-name" data-src-group="${g}" title="全选或取消这一组">${label}</button><div class="chips">${
        list.map(chip).join("")
      }</div></div>`
    );
  return `<div class="src-groups" id="${id}">${rows.join("")}<div class="chips src-presets"><button type="button" class="chip ghost-chip" data-src-preset="default" title="arXiv、ChemRxiv、bioRxiv 等常用来源">常用</button><button type="button" class="chip ghost-chip" data-src-preset="all">全部</button><button type="button" class="chip ghost-chip" data-src-preset="none">清空</button></div></div>`;
}

function toggleChip(chip, active) {
  chip.classList.toggle("on", active);
  chip.setAttribute("aria-pressed", String(active));
}

function chipClick(e) {
  const chip = e.target.closest("[data-src]");
  if (chip) {
    toggleChip(chip, !chip.classList.contains("on"));
    return true;
  }
  const group = e.target.closest("[data-src-group]");
  if (group) {
    const chips = $$("[data-src]", group.parentElement);
    const on = !chips.every((c) => c.classList.contains("on"));
    for (const c of chips) toggleChip(c, on);
    return true;
  }
  const preset = e.target.closest("[data-src-preset]");
  if (!preset) return false;
  const p = preset.dataset.srcPreset;
  const want = p === "all" ? sources().map((s) => s.id) : p === "none" ? [] : defaultSources();
  for (const c of $$("[data-src]", preset.closest(".src-groups") ?? preset.parentElement)) toggleChip(c, want.includes(c.dataset.src));
  return true;
}
const chosenSources = (id) => $$(`#${id} .chip.on[data-src]`).map((c) => c.dataset.src);

function rememberSearchSources(list) {
  try {
    localStorage.setItem("radar.searchSources", JSON.stringify(list));
  } catch { /* private mode */ }
}
function rememberedSearchSources() {
  try {
    const v = JSON.parse(localStorage.getItem("radar.searchSources") ?? "null");
    if (Array.isArray(v) && v.length) return v;
  } catch { /* ignore */ }
  return null;
}

const ARXIV_CATS = [
  ["physics.chem-ph", "化学物理"],
  ["cond-mat.mtrl-sci", "材料科学"],
  ["cond-mat.soft", "软物质"],
  ["physics.comp-ph", "计算物理"],
  ["physics.bio-ph", "生物物理"],
  ["q-bio.BM", "生物分子"],
  ["q-bio.QM", "定量生物方法"],
  ["cs.LG", "机器学习"],
  ["cs.AI", "人工智能"],
  ["stat.ML", "统计学习"],
  ["quant-ph", "量子物理"],
  ["cond-mat.stat-mech", "统计力学"],
  ["physics.atom-ph", "原子分子物理"],
  ["physics.app-ph", "应用物理"],
];

/** Every arXiv category (cross-listed aliases such as math.IT = cs.IT left out), by archive. */
const ARXIV_ALL = [
  ["物理", [
    ["astro-ph.CO", "宇宙学与非星系天体物理"], ["astro-ph.EP", "地球与行星天体物理"], ["astro-ph.GA", "星系天体物理"],
    ["astro-ph.HE", "高能天体物理"], ["astro-ph.IM", "天体物理仪器与方法"], ["astro-ph.SR", "太阳与恒星天体物理"],
    ["cond-mat.dis-nn", "无序系统与神经网络"], ["cond-mat.mes-hall", "介观与纳米尺度物理"], ["cond-mat.mtrl-sci", "材料科学"],
    ["cond-mat.other", "其他凝聚态物理"], ["cond-mat.quant-gas", "量子气体"], ["cond-mat.soft", "软物质"],
    ["cond-mat.stat-mech", "统计力学"], ["cond-mat.str-el", "强关联电子"], ["cond-mat.supr-con", "超导"],
    ["gr-qc", "广义相对论与量子宇宙学"], ["hep-ex", "高能物理实验"], ["hep-lat", "格点场论"], ["hep-ph", "高能物理唯象"],
    ["hep-th", "高能物理理论"], ["math-ph", "数学物理"], ["nlin.AO", "适应与自组织系统"], ["nlin.CG", "元胞自动机与格气"],
    ["nlin.CD", "混沌动力学"], ["nlin.SI", "可积系统"], ["nlin.PS", "斑图与孤子"], ["nucl-ex", "核物理实验"], ["nucl-th", "核物理理论"],
    ["physics.acc-ph", "加速器物理"], ["physics.ao-ph", "大气与海洋物理"], ["physics.app-ph", "应用物理"],
    ["physics.atm-clus", "原子与分子团簇"], ["physics.atom-ph", "原子物理"], ["physics.bio-ph", "生物物理"],
    ["physics.chem-ph", "化学物理"], ["physics.class-ph", "经典物理"], ["physics.comp-ph", "计算物理"],
    ["physics.data-an", "数据分析、统计与概率"], ["physics.ed-ph", "物理教育"], ["physics.flu-dyn", "流体力学"],
    ["physics.gen-ph", "普通物理"], ["physics.geo-ph", "地球物理"], ["physics.hist-ph", "物理学史与物理哲学"],
    ["physics.ins-det", "仪器与探测器"], ["physics.med-ph", "医学物理"], ["physics.optics", "光学"],
    ["physics.plasm-ph", "等离子体物理"], ["physics.pop-ph", "大众物理"], ["physics.soc-ph", "物理与社会"],
    ["physics.space-ph", "空间物理"], ["quant-ph", "量子物理"],
  ]],
  ["数学", [
    ["math.AC", "交换代数"], ["math.AG", "代数几何"], ["math.AP", "偏微分方程分析"], ["math.AT", "代数拓扑"],
    ["math.CA", "经典分析与常微分方程"], ["math.CO", "组合数学"], ["math.CT", "范畴论"], ["math.CV", "复变函数"],
    ["math.DG", "微分几何"], ["math.DS", "动力系统"], ["math.FA", "泛函分析"], ["math.GM", "一般数学"],
    ["math.GN", "一般拓扑"], ["math.GR", "群论"], ["math.GT", "几何拓扑"], ["math.HO", "数学史与综述"],
    ["math.KT", "K 理论与同调"], ["math.LO", "数理逻辑"], ["math.MG", "度量几何"], ["math.NA", "数值分析"],
    ["math.NT", "数论"], ["math.OA", "算子代数"], ["math.OC", "优化与控制"], ["math.PR", "概率论"],
    ["math.QA", "量子代数"], ["math.RA", "环与代数"], ["math.RT", "表示论"], ["math.SG", "辛几何"],
    ["math.SP", "谱理论"], ["math.ST", "统计理论"],
  ]],
  ["计算机科学", [
    ["cs.AI", "人工智能"], ["cs.AR", "硬件体系结构"], ["cs.CC", "计算复杂性"], ["cs.CE", "计算工程、金融与科学"],
    ["cs.CG", "计算几何"], ["cs.CL", "计算与语言"], ["cs.CR", "密码学与安全"], ["cs.CV", "计算机视觉与模式识别"],
    ["cs.CY", "计算机与社会"], ["cs.DB", "数据库"], ["cs.DC", "分布式、并行与集群计算"], ["cs.DL", "数字图书馆"],
    ["cs.DM", "离散数学"], ["cs.DS", "数据结构与算法"], ["cs.ET", "新兴技术"], ["cs.FL", "形式语言与自动机"],
    ["cs.GL", "一般文献"], ["cs.GR", "图形学"], ["cs.GT", "计算机科学与博弈论"], ["cs.HC", "人机交互"],
    ["cs.IR", "信息检索"], ["cs.IT", "信息论"], ["cs.LG", "机器学习"], ["cs.LO", "计算机科学中的逻辑"],
    ["cs.MA", "多智能体系统"], ["cs.MM", "多媒体"], ["cs.MS", "数学软件"], ["cs.NE", "神经与进化计算"],
    ["cs.NI", "网络与互联网体系结构"], ["cs.OH", "其他计算机科学"], ["cs.OS", "操作系统"], ["cs.PF", "性能"],
    ["cs.PL", "程序设计语言"], ["cs.RO", "机器人学"], ["cs.SC", "符号计算"], ["cs.SD", "声音"],
    ["cs.SE", "软件工程"], ["cs.SI", "社会与信息网络"],
  ]],
  ["定量生物学", [
    ["q-bio.BM", "生物分子"], ["q-bio.CB", "细胞行为"], ["q-bio.GN", "基因组学"], ["q-bio.MN", "分子网络"],
    ["q-bio.NC", "神经元与认知"], ["q-bio.OT", "其他定量生物学"], ["q-bio.PE", "种群与演化"], ["q-bio.QM", "定量方法"],
    ["q-bio.SC", "亚细胞过程"], ["q-bio.TO", "组织与器官"],
  ]],
  ["定量金融", [
    ["q-fin.CP", "计算金融"], ["q-fin.GN", "一般金融"], ["q-fin.MF", "数理金融"], ["q-fin.PM", "投资组合管理"],
    ["q-fin.PR", "证券定价"], ["q-fin.RM", "风险管理"], ["q-fin.ST", "金融统计"], ["q-fin.TR", "交易与市场微观结构"],
  ]],
  ["统计学", [
    ["stat.AP", "应用统计"], ["stat.CO", "统计计算"], ["stat.ME", "统计方法"], ["stat.ML", "统计机器学习"],
    ["stat.OT", "其他统计"], ["stat.TH", "统计理论"],
  ]],
  ["电子工程与系统科学", [["eess.AS", "音频与语音处理"], ["eess.IV", "图像与视频处理"], ["eess.SP", "信号处理"], ["eess.SY", "系统与控制"]]],
  ["经济学", [["econ.EM", "计量经济学"], ["econ.GN", "一般经济学"], ["econ.TH", "理论经济学"]]],
];
const ARXIV_NAME = new Map(ARXIV_ALL.flatMap(([, list]) => list));

const TEMPLATES = [
  {
    name: "AI × 化学",
    query:
      '("machine learning", "deep learning", "neural network*", "language model*", "foundation model*", generative) (molecul*, chemi*, reaction*, catalys*, polymer*, crystal*, "drug discovery", "materials discovery", "materials design")',
    sources: ["arxiv", "chemrxiv", "biorxiv", "researchsquare", "preprints"],
    arxivCats: ["physics.chem-ph", "cond-mat.mtrl-sci", "cs.LG", "q-bio.BM"],
  },
  {
    name: "有机合成方法学",
    query:
      '"C-H activation", "C-H functionalization", photoredox, electrosynthesis, "asymmetric catalysis", "cross-coupling", "total synthesis"',
    sources: ["chemrxiv", "beilstein", "researchsquare", "preprints", "arxiv"],
    arxivCats: [],
  },
  {
    name: "有机反应机理",
    query:
      '"reaction mechanism*", "mechanistic stud*", "kinetic isotope effect*", "transition state*", Hammett, "radical clock*"',
    sources: ["chemrxiv", "beilstein", "researchsquare", "arxiv"],
    arxivCats: ["physics.chem-ph"],
  },
  {
    name: "催化与能源材料",
    query:
      'electrocatal*, photocatal*, "CO2 reduction", "oxygen evolution", "hydrogen evolution", "single-atom", "lithium-ion", "solid-state electrolyte*"',
    sources: ["arxiv", "chemrxiv", "researchsquare", "preprints"],
    arxivCats: ["cond-mat.mtrl-sci", "physics.chem-ph"],
  },
  {
    name: "计算化学 / DFT",
    query:
      'DFT, "density functional", "ab initio", "molecular dynamics", "force field*", "machine-learned potential*", "coupled cluster"',
    sources: ["arxiv", "chemrxiv", "researchsquare", "preprints"],
    arxivCats: ["physics.chem-ph", "physics.comp-ph", "cond-mat.mtrl-sci"],
  },
  {
    name: "化学生物学 / 药物发现",
    query:
      '"drug discovery", "chemical biology", "medicinal chemistry", "covalent inhibitor*", PROTAC*, "fragment-based", "binding affinity"',
    sources: ["biorxiv", "chemrxiv", "researchsquare", "medrxiv"],
    arxivCats: [],
  },
  {
    name: "文学与数字人文",
    query:
      '"digital humanities", "literary criticism", "comparative literature", "world literature", "literary theory", "literary history", "distant reading", poetry, fiction',
    sources: ["kcworks", "ssrn", "osf", "preprints", "mediarxiv", "qeios", "arxiv"],
    arxivCats: ["cs.CL", "cs.DL"],
  },
];

// ---------------------------------------------------------------- state

const state = {
  app: null,
  route: "feed",
  handlers: {},
  papers: new Map(), // uid → paper shown somewhere
  selection: new Map(), // uid → paper
  batches: new Map(), // run id → uids
  topicNames: new Map(),
  dismissed: new Set(),
  feedTopic: 0,
  unreadOnly: false,
  feedOffset: 0,
  saved: { query: "", source: "", year: "", order: "saved", rating: "", pdf: "" },
  search: { q: "", sources: null, days: "30", field: "all", sort: "date", results: [], page: 0 },
};

// ---------------------------------------------------------------- polling, sidebar, jobs

let pollTimer = 0;
let booted = false; // the first poll only learns the current state
async function poll() {
  clearTimeout(pollTimer);
  const before = state.app?.lastRun;
  try {
    state.app = await api("/api/state");
    ensureSourceStyles();
    for (const t of state.app.topics) state.topicNames.set(t.id, t.name);
    renderSide();
    renderJobs();
    // a run finished since the last poll (even one too short to be seen running)
    const last = state.app.lastRun;
    if (booted && last?.finishedAt && (!before || before.id !== last.id || !before.finishedAt)) runFinished();
    booted = true;
    if (state.route === "feed") renderStrip();
    if (state.route === "settings") renderNext();
  } catch { /* server restarting */ }
  const busy = state.app?.running || state.app?.jobs.some((j) => !["done", "error"].includes(j.status));
  pollTimer = setTimeout(poll, busy ? 1000 : 4000);
}

function runFinished() {
  const r = state.app.lastRun;
  if (r) {
    if (r.status === "error") toast(`推荐失败：${r.error || "未知原因"}`, true);
    else if (r.nNew) toast(`新推荐 ${r.nNew} 篇`);
    else toast("这次没有新的匹配文章");
  }
  if (state.route === "feed") loadFeed(false).catch(fail);
}

const NAV = [
  ["feed", "feed", "推荐"],
  ["search", "search", "搜索"],
  ["topics", "tag", "兴趣主题"],
  ["saved", "star", "收藏"],
  ["exports", "history", "导出记录"],
  ["settings", "sliders", "设置"],
];

function renderSide() {
  const a = state.app;
  $("#nav").innerHTML = NAV.filter(([r]) => !(WEB && r === "exports")).map(([r, icon, label]) =>
    `<a href="#/${r}" data-route="${r}" aria-label="${label}" ${state.route === r ? 'aria-current="page"' : ""} class="${state.route === r ? "active" : ""}">${I(icon)}<span>${label}</span>` +
    (r === "feed" && a?.unread ? `<span class="count">${a.unread}</span>` : "") + "</a>"
  ).join("");
  if (!a) return;
  const s = a.settings;
  let line;
  if (a.running) line = `<div class="row"><span class="dot busy"></span>正在推荐…</div>`;
  else if (!s.scheduleEnabled) line = `<div class="row"><span class="dot"></span>自动推荐已暂停</div>`;
  else if (!a.topics.some((t) => t.enabled)) line = `<div class="row"><span class="dot"></span>等待添加兴趣主题</div>`;
  else {
    line = `<div class="row"><span class="dot on"></span><span>自动推荐</span> · <span>${scheduleText(s)}</span></div>` +
      (a.nextRunAt ? `<div>下次：${fmtWhen(a.nextRunAt)}</div>` : "");
  }
  $("#side-foot").innerHTML = line + (WEB
    ? `<div class="web-links">网页版 · <a href="${esc(a.links.download)}" target="_blank" rel="noopener">下载桌面版</a> · ` +
      `<a href="${esc(a.links.repo)}" target="_blank" rel="noopener">GitHub</a></div>`
    : "");
}

function renderJobs() {
  // newest three; finished ones fade out after five minutes (they stay listed under 导出记录)
  const jobs = (state.app?.jobs ?? []).filter((j) =>
    !state.dismissed.has(j.id) && !(j.finishedAt && Date.now() - Date.parse(j.finishedAt) > 5 * 60_000)
  ).slice(0, 3);
  $("#jobs").innerHTML = jobs.map(jobCard).join("");
}

function jobCard(j) {
  const busy = !["done", "error"].includes(j.status);
  const pct = Math.round((100 * (j.ready + j.failed)) / Math.max(1, j.total));
  let msg = "";
  let cls = "";
  if (j.status === "running") msg = j.mode === "digest" ? "正在整理…" : `正在下载 PDF：${j.ready + j.failed}/${j.total}`;
  else if (j.status === "waiting") {
    cls = "warn";
    msg = `仍有 ${j.browser} 篇需要手动下载 PDF。程序最多自动打开前 10 篇。请把文件存到下载文件夹，` +
      `这里会自动收取（还会等 ${Math.max(1, Math.ceil(j.waitLeftMs / 60000))} 分钟）。`;
  } else if (j.status === "building") msg = "正在生成 PDF…";
  else if (j.status === "done") msg = j.message || "已导出";
  else {
    cls = "warn";
    msg = j.message || "导出失败";
  }
  const btns = [];
  if (j.status === "waiting") btns.push(`<button class="btn small" data-job="skip" data-id="${j.id}">不等了，先导出</button>`);
  if (j.status === "done" && j.output && WEB) {
    btns.push(
      j.openLabel
        ? `<a class="btn small primary" href="${esc(j.output)}" target="_blank" rel="noopener">${esc(j.openLabel)}</a>`
        : `<a class="btn small primary" href="${esc(j.output)}" download="${esc(j.filename ?? "")}">再次下载</a>`,
    );
  } else if (j.status === "done" && j.output) {
    btns.push(
      `<button class="btn small primary" data-job="open" data-path="${esc(j.output)}">${j.mode === "separate" ? "打开文件夹" : "打开 PDF"}</button>`,
      `<button class="btn small" data-job="reveal" data-path="${esc(j.output)}">在文件夹中显示</button>`,
    );
  }
  const icon = j.status === "done"
    ? `<span class="ok-ico">${I("check")}</span>`
    : j.status === "error"
    ? I("x")
    : '<span class="spinner"></span>';
  return `<div class="job"><div class="top">${icon}<b title="${esc(j.title)}">${esc(j.modeLabel)} · ${esc(j.title)}</b>` +
    (busy ? "" : `<button class="btn ghost small" data-job="dismiss" data-id="${j.id}" title="关闭">${I("x")}</button>`) +
    `</div>${busy && j.mode !== "digest" ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ""}` +
    `<div class="msg ${cls}">${esc(msg)}</div>${btns.length ? `<div class="btns">${btns.join("")}</div>` : ""}` +
    (j.links?.length
      ? `<div class="links">${j.links.filter((l) => publicLink(l.url)).map((l) => `<a href="${esc(publicLink(l.url))}" target="_blank" rel="noopener"><span>${esc(l.source)}</span>${esc(l.title)}</a>`).join("")}</div>`
      : "") + "</div>";
}

$("#jobs").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-job]");
  if (!b) return;
  try {
    if (b.dataset.job === "dismiss") {
      state.dismissed.add(b.dataset.id);
      renderJobs();
    } else if (b.dataset.job === "skip") await api(`/api/jobs/${b.dataset.id}/skip`, { method: "POST" });
    else await api("/api/open", { method: "POST", body: { kind: b.dataset.job === "reveal" ? "reveal" : "path", target: b.dataset.path } });
  } catch (e) {
    fail(e);
  }
});

// ---------------------------------------------------------------- paper cards

function authorsShort(a) {
  if (!a?.length) return "";
  return esc(a.length > 6 ? `${a.slice(0, 5).join(", ")} … ${a[a.length - 1]}（${a.length} 位作者）` : a.join(", "));
}
const scoreClass = (s) => (s >= 65 ? "high" : s >= 40 ? "mid" : "");

function card(p) {
  state.papers.set(p.uid, p);
  const sel = state.selection.has(p.uid);
  if (sel) state.selection.set(p.uid, latestRevision(state.selection.get(p.uid), p));
  const link = publicLink(p.url);
  const pdf = publicLink(p.pdfUrl);
  const topics = (p.topicIds ?? []).map((id) => state.topicNames.get(id)).filter(Boolean);
  const tags = topics.map((n) => `<span class="tag">${esc(n)}</span>`).join("") +
    (p.matched ?? []).slice(0, 6).map((k) => `<span class="tag kw">${esc(k)}</span>`).join("");
  const cls = ["paper", sel && "selected", p.isRec && !p.read && "unread", p.rating < 0 && "disliked"].filter(Boolean).join(" ");
  return `<article class="${cls}" data-uid="${esc(p.uid)}">
  <div class="pick"><input type="checkbox" data-act="select" ${sel ? "checked" : ""} aria-label="选择 ${esc(p.title)}" title="勾选后批量导出 PDF 或引用"></div>
  <div>
    <div class="meta">
      <span class="src ${esc(p.source)}">${esc(srcName(p.source))}</span>
      <span title="${esc(p.updated)}">${fmtDate(p.updated)}</span>
      ${p.version > 1 ? `<span class="ver">v${p.version}</span>` : ""}
      ${p.categories.slice(0, 3).map((c) => `<span class="cat">${esc(c)}</span>`).join("")}
      ${p.score != null ? `<span class="score ${scoreClass(p.score)}" title="相关度（0–100）">${p.score}</span>` : ""}
    </div>
    <h3 class="title" lang="en">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener" data-act="read">${p.titleHtml}</a>` : p.titleHtml}</h3>
    <div class="authors">${authorsShort(p.authors)}</div>
    ${tags ? `<div class="tags">${tags}</div>` : ""}
    <div class="abstract collapsed" lang="en" data-act="expand">${p.abstractHtml || "<p>（没有摘要）</p>"}</div>
    <div class="actions">
      <button class="btn ghost" data-act="toggle" aria-expanded="false">${I("chev")}<span>展开摘要</span></button>
      ${pdf ? `<a class="btn ghost" href="${esc(pdf)}" target="_blank" rel="noopener" data-act="read">${I("file")}PDF</a>` : ""}
      ${p.hasPdf ? `<button class="btn ghost" data-act="local" title="用本机的 PDF 阅读器打开已下载的文件">${I("folder")}本地PDF</button>` : ""}
      <button class="btn ghost${p.starred ? " on" : ""}" data-act="star">${I("star")}${p.starred ? "已收藏" : "收藏"}</button>
      <span class="sep"></span>
      <button class="btn ghost${p.rating > 0 ? " on" : ""}" data-act="like" title="相关：以后多推荐类似的">${I("up")}相关</button>
      <button class="btn ghost${p.rating < 0 ? " on bad" : ""}" data-act="dislike" title="不相关：以后少推荐类似的">${I("down")}不相关</button>
    </div>
  </div>
</article>`;
}

function rerender(p) {
  const art = $(`.paper[data-uid="${CSS.escape(p.uid)}"]`);
  if (!art) return;
  const open = !$(".abstract", art).classList.contains("collapsed");
  art.outerHTML = card(p);
  if (open) setExpanded($(`.paper[data-uid="${CSS.escape(p.uid)}"]`), true);
}

function setExpanded(art, open) {
  $(".abstract", art).classList.toggle("collapsed", !open);
  $('[data-act="toggle"]', art).setAttribute("aria-expanded", String(open));
  $('[data-act="toggle"] span', art).textContent = open ? "收起摘要" : "展开摘要";
}

// Search results survive navigation. Reflect edits from the feed and saved list in the cached cards.
function syncMarks(p) {
  const cached = state.search.results.find((item) => item.uid === p.uid);
  if (cached) Object.assign(cached, { starred: p.starred, rating: p.rating, read: p.read, hasPdf: p.hasPdf });
}

function markRead(p, art) {
  if (!p?.isRec || p.read) return;
  p.read = true;
  art?.classList.remove("unread");
  api("/api/mark", { method: "POST", body: { uid: p.uid, read: true } }).then(() => {
    syncMarks(p);
    if (state.app) state.app.unread = Math.max(0, state.app.unread - 1);
    renderSide();
  }).catch((e) => {
    p.read = false;
    art?.classList.add("unread");
    fail(e);
  });
}

async function paperAction(act, el, art) {
  const p = state.papers.get(art.dataset.uid);
  if (!p) return;
  switch (act) {
    case "select":
      if (el.checked) state.selection.set(p.uid, p);
      else state.selection.delete(p.uid);
      art.classList.toggle("selected", el.checked);
      renderSelbar();
      return;
    case "expand":
      if (!$(".abstract", art).classList.contains("collapsed")) return;
      setExpanded(art, true);
      markRead(p, art);
      return;
    case "toggle": {
      const open = $(".abstract", art).classList.contains("collapsed");
      setExpanded(art, open);
      if (open) markRead(p, art);
      return;
    }
    case "read":
      markRead(p, art);
      return;
    case "local":
      await api("/api/open", { method: "POST", body: { kind: "pdf", target: p.uid } });
      return;
    case "star": {
      const r = await api("/api/mark", { method: "POST", body: { uid: p.uid, starred: !p.starred } });
      p.starred = r.mark.starred;
      syncMarks(p);
      if (state.route === "saved" && !p.starred) state.handlers["refresh-saved"]?.();
      else rerender(p);
      toast(p.starred ? "已收藏" : "已取消收藏");
      return;
    }
    case "like":
    case "dislike": {
      const want = act === "like" ? 1 : -1;
      const rating = p.rating === want ? 0 : want;
      const r = await api("/api/mark", { method: "POST", body: { uid: p.uid, rating, read: true } });
      p.rating = r.mark.rating;
      if (p.isRec && !p.read) {
        p.read = true;
        if (state.app) state.app.unread = Math.max(0, state.app.unread - 1);
        renderSide();
      }
      syncMarks(p);
      if (state.route === "saved" && state.saved.rating) state.handlers["refresh-saved"]?.();
      else rerender(p);
      if (rating > 0) toast("记下了：以后会多推荐类似的文章");
      if (rating < 0) toast("记下了：以后会少推荐类似的文章");
      return;
    }
  }
}

main.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  const art = el.closest(".paper");
  try {
    if (art) await paperAction(act, el, art);
    else await state.handlers[act]?.(el, ev);
  } catch (e) {
    fail(e);
  }
});

main.addEventListener("change", (ev) => {
  const el = ev.target.closest("[data-change]");
  if (el) Promise.resolve(state.handlers[el.dataset.change]?.(el, ev)).catch(fail);
});

// drop a PDF on a card to attach it (e.g. a ChemRxiv PDF saved by hand)
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
main.addEventListener("dragover", (e) => {
  const art = e.target.closest(".paper");
  if (!WEB && art && e.dataTransfer?.types.includes("Files")) art.classList.add("drop");
});
main.addEventListener("dragleave", (e) => e.target.closest?.(".paper")?.classList.remove("drop"));
main.addEventListener("drop", async (e) => {
  const art = e.target.closest(".paper");
  if (!art || WEB) return;
  art.classList.remove("drop");
  const f = e.dataTransfer.files[0];
  if (!f || !/\.pdf$/i.test(f.name)) return toast("请拖入 PDF 文件", true);
  try {
    await api(`/api/pdf?uid=${encodeURIComponent(art.dataset.uid)}`, { method: "POST", body: f, raw: true });
    const p = state.papers.get(art.dataset.uid);
    p.hasPdf = true;
    syncMarks(p);
    if (state.route === "saved" && state.saved.pdf) state.handlers["refresh-saved"]?.();
    else rerender(p);
    toast("已关联这篇的 PDF，导出时会直接使用");
  } catch (err) {
    fail(err);
  }
});

// ---------------------------------------------------------------- selection & export

function renderSelbar() {
  const n = state.selection.size;
  const bar = $("#selbar");
  bar.hidden = !n;
  if (!n) return;
  bar.innerHTML = `<button class="btn ghost" data-exp="review" title="查看跨页选择">已选 <b>${n}</b> 篇</button>
    <div class="menu-wrap split">
      <button class="btn primary" data-exp="merged" title="目录 + 全文，带书签">${I("download")}合并 PDF</button>
      <button class="btn primary" data-exp="pdf-menu" aria-label="更多 PDF 导出选项">${I("chev")}</button>
    </div>
    <div class="menu-wrap"><button class="btn" data-exp="cite">引用${I("chev")}</button></div>
    <button class="btn ghost" data-exp="clear" aria-label="取消选择" title="取消选择">${I("x")}</button>`;
}

function reviewSelection() {
  modal.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="sel-title">
    <header><h2 id="sel-title">已选文献 · ${state.selection.size}</h2>
      <button class="btn ghost x" aria-label="关闭">${I("x")}</button></header>
    <div class="body">${[...state.selection.values()].map((p) =>
      `<div class="sel-item"><span class="src ${esc(p.source)}">${esc(srcName(p.source))}</span><span>${esc(p.title)}</span>` +
      `<button class="btn small ghost" data-remove="${esc(p.uid)}">移除</button></div>`
    ).join("")}</div></div>`;
  modal.hidden = false;
  $(".x", modal).focus();
  modal.onclick = (ev) => {
    if (ev.target.closest(".x")) return closeModal();
    const item = ev.target.closest("[data-remove]");
    if (!item) return;
    state.selection.delete(item.dataset.remove);
    item.closest(".sel-item").remove();
    const art = $(`.paper[data-uid="${CSS.escape(item.dataset.remove)}"]`);
    if (art) {
      art.classList.remove("selected");
      $('[data-act="select"]', art).checked = false;
    }
    renderSelbar();
    if (!state.selection.size) return closeModal();
    $("#sel-title").textContent = `已选文献 · ${state.selection.size}`;
  };
}

function downloadCitations(format) {
  const text = citationText([...state.selection.values()], format, srcName);
  const mime = { ris: "application/x-research-info-systems", bib: "application/x-bibtex", csv: "text/csv", md: "text/markdown" }[format];
  return saveText(`PreprintRadar-${fmtDate(Date.now())}.${format}`, text, mime);
}

function clearSelection() {
  state.selection.clear();
  $$(".paper.selected").forEach((a) => {
    a.classList.remove("selected");
    $('[data-act="select"]', a).checked = false;
  });
  renderSelbar();
}

function selectUids(uids) {
  for (const uid of uids) {
    const p = state.papers.get(uid);
    if (!p) continue;
    state.selection.set(uid, latestRevision(state.selection.get(uid), p));
    const art = $(`.paper[data-uid="${CSS.escape(uid)}"]`);
    if (art) {
      art.classList.add("selected");
      $('[data-act="select"]', art).checked = true;
    }
  }
  renderSelbar();
}

function selectionTitle() {
  if (state.route === "search" && state.search.q) return `搜索：${state.search.q}`.slice(0, 60);
  if (state.route === "saved") return "我的收藏";
  if (state.route === "feed") return "推荐精选";
  return "文献合集";
}

async function startExport(uids, mode, title) {
  if (!uids.length) throw new Error("请先选择文章");
  if (uids.length > 200) throw new Error("每次最多导出 200 篇 PDF，请分批选择。引用可一次导出全部。");
  const job = await api("/api/export", { method: "POST", body: { uids, mode, title } });
  toast(`开始导出 ${job.total} 篇（${job.modeLabel}）`);
  poll();
}

$("#selbar").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-exp]");
  if (!b) return;
  if (b.dataset.exp === "clear") return clearSelection();
  if (b.dataset.exp === "review") return reviewSelection();
  if (b.dataset.exp === "cite") return openMenu(b, [
    { label: "BibTeX (.bib)", sub: "LaTeX、Overleaf", run: () => downloadCitations("bib") },
    { label: "RIS (.ris)", sub: "Zotero、EndNote", run: () => downloadCitations("ris") },
    { label: "文献表格 (.csv)", sub: "含 DOI、链接和摘要", run: () => downloadCitations("csv") },
    { label: "阅读清单 (.md)", sub: "含摘要、待办和笔记栏", run: () => downloadCitations("md") },
  ]);
  const exportSelected = async (mode) => {
    const uids = [...state.selection.keys()];
    await startExport(uids, mode, selectionTitle());
    clearSelection();
  };
  if (b.dataset.exp === "pdf-menu") return openMenu(b, [
    { label: "逐篇 PDF", run: () => exportSelected("separate") },
    { label: "摘要清单 PDF", run: () => exportSelected("digest") },
  ]);
  exportSelected("merged").catch(fail);
});

// ---------------------------------------------------------------- menus & modal

function openMenu(anchor, items) {
  closeMenu();
  const m = document.createElement("div");
  m.className = "menu";
  m.id = "popmenu";
  m.innerHTML = items.map((it, i) => `<button data-i="${i}">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</button>`)
    .join("");
  m.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    closeMenu();
    Promise.resolve().then(() => items[Number(b.dataset.i)].run()).catch(fail);
  });
  (anchor.closest(".menu-wrap") ?? anchor.parentElement).append(m);
  setTimeout(() => document.addEventListener("click", () => m.remove(), { once: true }), 0);
}
const closeMenu = () => $("#popmenu")?.remove();

function closeModal() {
  modal.hidden = true;
  modal.innerHTML = "";
}
modal.addEventListener("mousedown", (e) => e.target === modal && closeModal());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeMenu();
    closeModal();
  }
});

// ---------------------------------------------------------------- feed

async function runNow() {
  const r = await api("/api/run?from=ui", { method: "POST" });
  if (!r.started) toast("已经在推荐中…");
  if (state.app) state.app.running = true;
  renderStrip();
  renderSide();
  poll();
}

function renderStrip() {
  const el = $("#strip");
  const a = state.app;
  if (!el || !a) return;
  if (!a.topics.length) {
    el.innerHTML = "";
    return;
  }
  if (a.running) {
    el.innerHTML = `<div class="banner"><span class="spinner"></span><div class="grow"><b>正在从各预印本平台获取新文章…</b>` +
      `<small>按你的兴趣主题筛选并打分，通常需要 10–60 秒</small></div></div>`;
    return;
  }
  const s = a.settings;
  const last = a.lastRun;
  const lastTxt = last
    ? `<span>上次推荐：${fmtWhen(Date.parse(last.startedAt))}</span> · <span>${
      last.status === "error" ? `失败（${esc(last.error || "")}）` : `新增 ${last.nNew} 篇`
    }</span>`
    : "<span>还没有推荐过</span>";
  const next = !s.scheduleEnabled
    ? `<span class="big">自动推荐已暂停</span>`
    : a.nextRunAt
    ? `<span class="big">下次自动推荐：${fmtWhen(a.nextRunAt)}</span> <span class="muted"><span>${fmtIn(a.nextRunAt)}</span> · <span>${scheduleText(s)}</span></span>`
    : `<span class="big">先启用一个兴趣主题</span>`;
  el.innerHTML = `<div class="strip">${I("bell")}<div class="grow">${next}<div class="muted">${lastTxt}${WEB ? " · <span>网页版只在本页开着时推荐，关掉后再打开会自动补上</span>" : ""}</div></div>` +
    `<a class="btn small ghost" href="#/settings">${I("sliders")}修改频率</a></div>` +
    (last?.notes?.length && last.status !== "error"
      ? `<div class="notes">${last.notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>`
      : "");
}

function renderTopicFilter() {
  const el = $("#topic-filter");
  const topics = state.app?.topics ?? [];
  if (!el || !topics.length) return el && (el.innerHTML = "");
  if (!topics.some((t) => t.id === state.feedTopic)) state.feedTopic = 0;
  const chips = [[0, "全部主题"], ...topics.map((t) => [t.id, t.name])]
    .map(([id, name]) => `<button class="chip${state.feedTopic === id ? " on" : ""}" aria-pressed="${state.feedTopic === id}" data-act="filter" data-id="${id}">${esc(name)}</button>`)
    .join("");
  el.innerHTML = `<label class="check"><input type="checkbox" data-change="unread" ${state.unreadOnly ? "checked" : ""}>只看未读</label>` +
    (topics.length > 1 ? chips : "");
}

function batchHtml({ run, papers }) {
  state.batches.set(run.id, papers.map((p) => p.uid));
  const unread = papers.filter((p) => !p.read).length;
  return `<section class="batch"><div class="batch-head"><h2>${fmtWhen(Date.parse(run.startedAt))}</h2>` +
    `<span class="muted"><span>${run.trigger === "tray" && state.app?.platform === "darwin" ? "从菜单栏推荐" : TRIGGER[run.trigger] ?? ""}</span> · <span>共 ${papers.length} 篇</span>${unread ? ` · <span>${unread} 篇未读</span>` : ""}</span>` +
    `<div class="tools"><button class="btn small ghost" data-act="batch-select" data-run="${run.id}">全选本批</button>` +
    `<div class="menu-wrap split"><button class="btn small" data-act="batch-export" data-run="${run.id}" title="目录 + 全文，带书签">` +
    `${I("download")}导出本批PDF</button><button class="btn small" data-act="batch-menu" data-run="${run.id}">${I("chev")}</button></div>` +
    `</div></div><div class="list">${papers.map(card).join("")}</div></section>`;
}

function onboarding() {
  return `<div class="empty"><img src="icon.svg" alt=""><h2>先告诉我你关注什么</h2>
    <p>选一个模板马上开始（之后可以改关键词），或者自己新建一个兴趣主题。</p></div>
    <div class="grid">${TEMPLATES.map((t, i) => tplCard(t, i)).join("")}</div>
    <div class="more"><button class="btn" data-act="new-topic">${I("plus")}自定义主题</button></div>`;
}

let feedRequest = 0;
async function loadFeed(more) {
  const feed = $("#feed");
  if (!feed) return;
  const request = ++feedRequest;
  if (!more) renderTopicFilter();
  if (!state.app.topics.length && !more) {
    feed.innerHTML = onboarding();
    $("#feed-more").innerHTML = "";
    return;
  }
  // Opening the last unread item in a batch removes that run from the server's unread window.
  const offset = !more ? 0 : state.unreadOnly
    ? $$(".batch", feed).filter((b) => $(".paper.unread", b)).length
    : state.feedOffset;
  const data = await api(`/api/feed?offset=${offset}&limit=6&topic=${state.feedTopic || ""}&unread=${state.unreadOnly ? 1 : 0}`);
  if (request !== feedRequest || !feed.isConnected) return;
  if (!more) state.batches.clear();
  state.feedOffset = offset + data.batches.length;
  const html = data.batches.map(batchHtml).join("");
  if (more) feed.insertAdjacentHTML("beforeend", html);
  else {
    feed.innerHTML = html || (state.unreadOnly
      ? `<div class="empty"><h2>已读完</h2><p>当前范围没有未读推荐。</p></div>`
      : `<div class="empty"><img src="icon.svg" alt=""><h2>还没有推荐</h2><p>点「立即推荐」马上抓取一次，或等待下次自动推荐。</p></div>`);
  }
  $("#feed-more").innerHTML = data.hasMore ? `<button class="btn" data-act="feed-more">加载更早的推荐</button>` : "";
}

const batchTitle = (runId) => {
  const head = $(`[data-act="batch-export"][data-run="${runId}"]`)?.closest(".batch")?.querySelector("h2")?.textContent;
  return `推荐 ${head ?? ""}`.trim();
};

async function renderFeed() {
  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>推荐</h1>
    <div class="sub">按你的兴趣主题，从 arXiv、ChemRxiv、bioRxiv 等 28 个预印本平台与开放仓库（理工、医学、社科到人文）自动挑选的新文章</div></div>
    <div class="tools"><button class="btn" data-act="read-all">${I("checks")}全部标为已读</button>
    <button class="btn primary" data-act="run-now">${I("refresh")}立即推荐</button></div></div>
    <div id="strip"></div><div id="topic-filter" class="chips"></div><div id="feed"></div><div class="more" id="feed-more"></div></div>`;
  state.handlers = {
    "run-now": runNow,
    "read-all": async () => {
      await api("/api/feed/read", { method: "POST", body: {} });
      for (const p of state.search.results) p.read = true;
      state.app.unread = 0;
      renderSide();
      await loadFeed(false);
    },
    "feed-more": () => loadFeed(true),
    unread: (el) => {
      state.unreadOnly = el.checked;
      return loadFeed(false);
    },
    filter: (el) => {
      state.feedTopic = Number(el.dataset.id);
      return loadFeed(false);
    },
    "batch-select": (el) => selectUids(state.batches.get(Number(el.dataset.run)) ?? []),
    "batch-export": (el) => startExport(state.batches.get(Number(el.dataset.run)) ?? [], "merged", batchTitle(el.dataset.run)),
    "batch-menu": (el) => {
      const run = Number(el.dataset.run);
      const uids = state.batches.get(run) ?? [];
      openMenu(el, [
        { label: "逐篇 PDF", sub: "每篇一个文件，放在同一个文件夹", run: () => startExport(uids, "separate", batchTitle(run)) },
        { label: "摘要清单 PDF", sub: "标题、作者、链接和摘要，不含全文", run: () => startExport(uids, "digest", batchTitle(run)) },
        {
          label: "本批全部标为已读",
          run: async () => {
            await api("/api/feed/read", { method: "POST", body: { runId: run } });
            await loadFeed(false);
            poll();
          },
        },
      ]);
    },
    "use-template": (el) => addTemplate(Number(el.dataset.i)),
    "new-topic": () => openTopicEditor(),
  };
  renderStrip();
  await loadFeed(false);
}

// ---------------------------------------------------------------- search

function renderSearch() {
  const s = state.search;
  const known = new Set(sources().map((x) => x.id));
  s.sources = (s.sources ?? rememberedSearchSources() ?? defaultSources()).filter((x) => known.has(x));
  const opt = (v, label, cur) => `<option value="${v}" ${String(cur) === v ? "selected" : ""}>${label}</option>`;
  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>搜索</h1>
    <div class="sub">检索 arXiv、ChemRxiv、bioRxiv 等 ${sources().length} 个来源，勾选论文即可导出 PDF、BibTeX 或 RIS</div></div></div>
    <form class="searchbar" id="sform" autocomplete="off">
      <div class="row"><input type="text" id="sq" aria-label="检索关键词" placeholder='例如："C-H activation" photoredox -review' value="${esc(s.q)}">
        <button class="btn primary" type="submit">${I("search")}搜索</button></div>
      <details class="source-picker"><summary>来源 <b id="source-count"></b> <span id="source-list"></span></summary>
        ${sourceChips("ssrc", s.sources)}</details>
      <div class="row opts">
        <span>时间 <select id="sdays">${
    [["7", "最近 7 天"], ["30", "最近 30 天"], ["90", "最近 3 个月"], ["365", "最近 1 年"], ["0", "不限"]]
      .map(([v, l]) => opt(v, l, s.days)).join("")
  }</select></span>
        <span>范围 <select id="sfield">${opt("all", "标题 + 摘要", s.field)}${opt("ti", "仅标题", s.field)}${opt("au", "作者", s.field)}</select></span>
        <span>排序 <select id="ssort">${opt("date", "最新优先", s.sort)}${opt("relevance", "相关度优先", s.sort)}</select></span>
        <button type="button" class="btn ghost small" data-act="syntax">${I("help")}语法</button>
      </div>
      <div class="help" id="syntax" hidden><table>
        <tr><td><code>machine learning</code></td><td>空格 = 且：两个词都要出现</td></tr>
        <tr><td><code>"C-H activation"</code></td><td>引号 = 完整短语（C–H、C-H 写法都能匹配）</td></tr>
        <tr><td><code>photoredox, electrosynthesis</code></td><td>逗号 / <code>OR</code> / 换行 = 或</td></tr>
        <tr><td><code>catal*</code></td><td>星号 = 前缀（catalyst、catalysis、catalytic…）</td></tr>
        <tr><td><code>-review</code></td><td>减号或 <code>NOT</code> = 排除</td></tr>
        <tr><td><code>ti:perovskite</code> <code>au:Kulik</code></td><td>只在标题 / 作者里找</td></tr>
        <tr><td><code>(MOF, COF) "water harvesting"</code></td><td>括号组合条件</td></tr>
      </table></div>
    </form>
    <div id="sstatus" role="status"></div><div id="sresults"></div><div class="more" id="smore"></div></div>`;
  const summarize = () => {
    const selected = chosenSources("ssrc");
    $("#source-count").textContent = `${selected.length}/${known.size}`;
    $("#source-list").textContent = selected.slice(0, 5).map(srcName).join("、") + (selected.length > 5 ? " 等" : "");
  };
  summarize();
  $("#ssrc").addEventListener("click", (e) => {
    if (chipClick(e)) summarize();
  });
  $("#sform").addEventListener("submit", (e) => {
    e.preventDefault();
    const query = $("#sq").value.trim();
    const selected = chosenSources("ssrc");
    if (!query) return toast("请输入关键词", true);
    if (!selected.length) return toast("至少选择一个来源", true);
    s.q = query;
    s.sources = selected;
    rememberSearchSources(s.sources);
    s.days = $("#sdays").value;
    s.field = $("#sfield").value;
    s.sort = $("#ssort").value;
    $(".source-picker").open = false;
    doSearch(0);
  });
  state.handlers = {
    syntax: () => ($("#syntax").hidden = !$("#syntax").hidden),
    "search-more": () => doSearch(s.page + 1),
    "search-retry": () => doSearch(s.page, true),
    "select-results": () => selectUids(s.results.map((p) => p.uid)),
    "save-as-topic": () => {
      const query = s.field === "all" ? s.q : `${s.field}:(${s.q})`;
      openTopicEditor(null, { name: s.q.slice(0, 30), query, sources: s.sources, arxivCats: [], enabled: true });
    },
  };
  renderResults();
  $("#sq").focus();
}

let searchRequest = 0;
async function doSearch(page, retry = false) {
  const s = state.search;
  if ((retry || page) && s.loading) return;
  const request = ++searchRequest;
  const ids = retry ? s.diagnostics.filter((d) => d.status === "error").map((d) => d.source) : s.sources;
  if (!retry && !page) Object.assign(s, { page: 0, results: [], interpreted: "", hasMore: false, notes: [], diagnostics: [] });
  s.loading = `正在${retry ? "重试" : "检索"} ${ids.length > 3 ? `${ids.length} 个来源` : ids.map(srcName).join("、")}…`;
  s.error = "";
  renderResults();
  const params = new URLSearchParams({ q: s.q, sources: ids.join(","), days: s.days, field: s.field, sort: s.sort, page });
  if (retry) params.set("retry", "1");
  try {
    const r = await api(`/api/search?${params}`);
    if (request !== searchRequest) return;
    Object.assign(s, mergeSearch(s, r, page, retry, srcName));
    // A page may complete while another view is open. Update citations there too.
    if (state.route !== "search") {
      for (const p of s.results) {
        if (state.selection.has(p.uid)) state.selection.set(p.uid, latestRevision(state.selection.get(p.uid), p));
      }
    }
  } catch (e) {
    if (request !== searchRequest) return;
    s.error = e.message;
  }
  s.loading = "";
  if (state.route === "search") renderResults();
}

function sourceReport(diagnostics = [], canRetry = false) {
  if (!diagnostics.length) return "";
  const failed = diagnostics.filter((d) => d.status === "error").length;
  const limited = diagnostics.filter((d) => d.status === "limited").length;
  const label = { ok: "完成", error: "失败", limited: "部分" };
  const stats = [`本次检索 · ${diagnostics.length} 个来源`, limited && `${limited} 个部分返回`, failed && `${failed} 个失败`];
  const rows = diagnostics.map((d) =>
    `<li><b>${esc(srcName(d.source))}</b><span class="${esc(d.status)}">${label[d.status]}</span>` +
    `<span>${d.status === "error" ? "—" : `匹配 ${Number(d.matched)} / 检查 ${Number(d.scanned)}`}</span>` +
    `<span>${(d.elapsedMs / 1000).toFixed(1)} s</span></li>`
  ).join("");
  return `<div class="source-report"><details><summary>${stats.filter(Boolean).join(" · ")}</summary><ul>${rows}</ul></details>` +
    (canRetry && failed ? `<button class="btn small" data-act="search-retry">${I("refresh")}重试失败来源</button>` : "") + "</div>";
}

function renderResults() {
  const s = state.search;
  $("#sstatus").innerHTML = s.loading
    ? `<div class="banner"><span class="spinner"></span>${esc(s.loading)}</div>`
    : s.error ? `<div class="notes">${esc(s.error)}</div>` : "";
  const allFailed = s.diagnostics?.length && s.diagnostics.every((d) => d.status === "error");
  $("#sresults").innerHTML = sourceReport(s.diagnostics, !s.loading) +
    (s.notes?.length ? `<div class="notes">${s.notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : "") +
    (s.interpreted
      ? `<div class="interp">解析为：<b>${esc(s.interpreted)}</b> · 已加载 ${s.results.length} 篇
        ${s.results.length ? '<button class="btn small ghost" data-act="select-results">全选结果</button>' : ""}
        <button class="btn small ghost" data-act="save-as-topic">${I("plus")}保存为兴趣主题</button></div>`
      : "") +
    (s.results.length
      ? `<div class="list">${s.results.map(card).join("")}</div>`
      : !s.interpreted || s.loading || allFailed ? ""
      : `<div class="empty"><h2>暂未找到匹配的文章</h2><p>${s.hasMore ? "可以继续加载更多结果。" : "试试放宽时间范围，或减少关键词。"}</p></div>`);
  $("#smore").innerHTML = s.loading && s.results.length
    ? '<span class="spinner"></span>'
    : s.hasMore ? `<button class="btn" data-act="search-more">加载更多</button>` : "";
}

// ---------------------------------------------------------------- topics

function tplCard(t, i) {
  return `<button class="card tpl" data-act="use-template" data-i="${i}"><h3>${I("plus")}${esc(t.name)}</h3>` +
    `<div class="q">${esc(t.query)}</div><div class="chips">${t.sources.map(srcBadge).join("")}` +
    `${t.arxivCats.map((c) => `<span class="chip">${esc(c)}</span>`).join("")}</div></button>`;
}
const srcBadge = (s) => `<span class="src ${esc(s)}">${esc(srcName(s))}</span>`;
/** Templates not added yet, with their index in TEMPLATES */
const templatesLeft = (topics) =>
  TEMPLATES.map((t, i) => [t, i]).filter(([t]) => !topics.some((x) => x.name === t.name));

async function addTemplate(i) {
  const t = TEMPLATES[i];
  await api("/api/topics", { method: "POST", body: { ...t, enabled: true } });
  toast(`已添加主题「${t.name}」，几秒后开始推荐…`);
  await poll();
  if (state.route === "topics") renderTopics();
  else if (state.route === "feed") loadFeed(false);
}

function topicCard(t) {
  return `<div class="card${t.enabled ? "" : " off"}">
    <h3>${esc(t.name)}<label class="switch" title="${t.enabled ? "已启用" : "已停用"}">
      <input type="checkbox" data-change="topic-enable" data-id="${t.id}" ${t.enabled ? "checked" : ""}><span></span></label></h3>
    <div class="q">${esc(t.query || "（不限关键词）")}</div>
    ${t.error ? `<div class="err">⚠ ${esc(t.error)}</div>` : `<div class="muted">解析为：${esc(t.interpreted)}</div>`}
    <div class="chips">${t.sources.map(srcBadge).join("")}${t.arxivCats.map((c) => `<span class="chip">${esc(c)}</span>`).join("")}</div>
    <div class="foot"><button class="btn small" data-act="edit-topic" data-id="${t.id}">${I("edit")}编辑</button>
      <button class="btn small" data-act="preview-topic" data-id="${t.id}">${I("eye")}预览近 7 天</button>
      <span style="flex:1"></span>
      <button class="btn small ghost" data-act="del-topic" data-id="${t.id}" title="删除">${I("trash")}</button></div></div>`;
}

let topicsCache = [];
async function renderTopics() {
  topicsCache = await api("/api/topics");
  if (state.route !== "topics") return;
  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>兴趣主题</h1>
    <div class="sub">自动推荐按这些主题筛选新文章；在文章上点「相关 / 不相关」，排序会越来越贴合你</div></div>
    <div class="tools"><span id="topic-transfer"></span><button class="btn primary" data-act="new-topic">${I("plus")}新建主题</button></div></div>
    ${topicsCache.length ? `<div class="grid">${topicsCache.map(topicCard).join("")}</div>` : ""}
    ${templatesLeft(topicsCache).length ? `<div class="templates"><h2>${topicsCache.length ? "从模板添加" : "从一个模板开始"}</h2>
    <p>点一下就会添加，之后可以随时修改关键词和分类。</p>
    <div class="grid">${templatesLeft(topicsCache).map(([t, i]) => tplCard(t, i)).join("")}</div></div>` : ""}</div>`;
  const byId = (el) => topicsCache.find((t) => t.id === Number(el.dataset.id));
  mountTopicTransfer({ api, toast, refresh: async () => { await poll(); await renderTopics(); } });
  state.handlers = {
    "new-topic": () => openTopicEditor(),
    "use-template": (el) => addTemplate(Number(el.dataset.i)),
    "edit-topic": (el) => openTopicEditor(byId(el)),
    "preview-topic": (el) => openTopicEditor(byId(el), null, true),
    "del-topic": async (el) => {
      const t = byId(el);
      if (!confirm(`删除主题「${t.name}」？已推荐的文章会保留。`)) return;
      await api(`/api/topics/${t.id}`, { method: "DELETE" });
      toast("已删除");
      poll();
      renderTopics();
    },
    "topic-enable": async (el) => {
      const t = byId(el);
      await api(`/api/topics/${t.id}`, { method: "PUT", body: { ...t, enabled: el.checked } });
      toast(el.checked ? `已启用「${t.name}」` : `已停用「${t.name}」`);
      poll();
      renderTopics();
    },
  };
}

function openTopicEditor(t = null, preset = null, previewNow = false) {
  const v = t ?? preset ?? { name: "", query: "", sources: defaultSources(), arxivCats: [], enabled: true };
  const known = new Set([...ARXIV_CATS.map(([c]) => c), ...ARXIV_NAME.keys()]);
  const catChip = ([c, n]) => `<button type="button" class="chip${v.arxivCats.includes(c) ? " on" : ""}" data-cat="${c}" aria-pressed="${v.arxivCats.includes(c)}" title="${c}">${n}</button>`;
  const allPicked = v.arxivCats.filter((c) => ARXIV_NAME.has(c) && !ARXIV_CATS.some(([x]) => x === c)).length;
  modal.innerHTML = `<div class="dialog"><header><h2>${t ? "编辑主题" : "新建兴趣主题"}</h2>
    <button class="btn ghost x" data-m="close">${I("x")}</button></header>
    <div class="body">
      <div class="form-row"><label for="tn">名称</label><input type="text" id="tn" value="${esc(v.name)}" placeholder="例如：AI × 化学"></div>
      <div class="form-row"><label for="tq">关键词（英文）</label>
        <textarea id="tq" rows="4" placeholder='逗号或换行分隔 = 或；空格 = 且；"引号" = 短语；* = 前缀；-词 = 排除'>${esc(v.query)}</textarea>
        <small id="tq-check">例：<code>"C-H activation", photoredox</code> 或 <code>("machine learning", "deep learning") catalys*</code></small></div>
      <div class="form-row"><label>来源 <small>（点选；arXiv 还可以按下面的分类订阅）</small></label>${sourceChips("tsrc", v.sources)}</div>
      <div class="form-row"><label>arXiv 分类 <small>（可选；不选 = 在全部分类里按关键词找）</small></label>
        <div class="chips" id="tcats">${ARXIV_CATS.map(catChip).join("")}</div>
        <details class="cat-all"${allPicked ? " open" : ""}><summary>全部 arXiv 分类（${ARXIV_NAME.size} 个，按学科）</summary>${
    ARXIV_ALL.map(([g, list]) => `<div class="cat-group"><h4>${g}</h4><div class="chips">${list.map(catChip).join("")}</div></div>`).join("")
  }</details>
        <input type="text" id="tcat-extra" placeholder="其他分类代码，逗号分隔，如 cond-mat.supr-con" value="${
    esc(v.arxivCats.filter((c) => !known.has(c)).join(", "))
  }"></div>
      <div id="tpreview"></div>
    </div>
    <footer><span class="left">「预览」会用最近 7 天的新文章试一试，不会保存</span>
      <button class="btn" data-m="preview">${I("eye")}预览</button><button class="btn primary" data-m="save">保存</button></footer></div>`;
  modal.hidden = false;

  const collect = () => ({
    name: $("#tn").value.trim(),
    query: $("#tq").value,
    sources: chosenSources("tsrc"),
    arxivCats: [...new Set([
      ...$$(".dialog .chip.on[data-cat]").map((c) => c.dataset.cat),
      ...$("#tcat-extra").value.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean),
    ])],
    enabled: v.enabled !== false,
  });

  let timer = 0;
  const queryInput = $("#tq");
  const check = async () => {
    if (!queryInput.isConnected) return;
    const q = queryInput.value;
    if (!q.trim()) {
      $("#tq-check").className = "";
      $("#tq-check").textContent = "关键词为空时，只按 arXiv 分类订阅，其他来源需要关键词。";
      return;
    }
    const r = await api("/api/query/check", { method: "POST", body: { query: q } });
    if (!queryInput.isConnected || queryInput.value !== q) return;
    $("#tq-check").className = r.ok ? "ok" : "bad";
    $("#tq-check").textContent = r.ok ? `解析为：${r.interpreted}` : `⚠ ${r.error}`;
  };
  $("#tq").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => check().catch(() => {}), 300);
  });
  if (v.query) check().catch(() => {});

  let previewId = 0;
  const preview = async () => {
    const id = ++previewId;
    const box = $("#tpreview");
    box.innerHTML = '<div class="banner"><span class="spinner"></span><div class="grow">正在用最近 7 天的新文章预览…</div></div>';
    try {
      const r = await api("/api/topics/preview", { method: "POST", body: { ...collect(), name: collect().name || "预览", days: 7 } });
      if (id !== previewId) return;
      box.innerHTML = sourceReport(r.diagnostics) +
        (r.notes.length ? `<div class="notes">${r.notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : "") +
        `<div class="form-row"><label>最近 7 天匹配 ${r.total} 篇${r.total > r.papers.length ? `（显示前 ${r.papers.length} 篇）` : ""}</label>` +
        (r.papers.length
          ? `<div class="preview">${
            r.papers.map((p) =>
              `<div class="item"><span class="score ${scoreClass(p.score)}">${p.score}</span><span class="t">${p.titleHtml}</span>` +
              `<span class="src ${esc(p.source)}">${esc(srcName(p.source))}</span></div>`
            ).join("")
          }</div>`
          : "<small>没有匹配的文章。可以放宽关键词，或者加上 * 前缀匹配。</small>") + "</div>";
    } catch (e) {
      if (id === previewId) box.innerHTML = `<div class="notes">${esc(e.message)}</div>`;
    }
  };

  modal.onclick = async (e) => {
    if (chipClick(e)) return;
    const chip = e.target.closest("[data-cat]");
    if (chip) {
      // a category can show twice (common row and the full list): keep both in step
      const on = !chip.classList.contains("on");
      for (const c of $$(`[data-cat="${chip.dataset.cat}"]`, modal)) toggleChip(c, on);
      return;
    }
    const b = e.target.closest("[data-m]");
    if (!b) return;
    if (b.dataset.m === "close") return closeModal();
    if (b.dataset.m === "preview") return preview();
    try {
      const body = collect();
      if (t) await api(`/api/topics/${t.id}`, { method: "PUT", body });
      else await api("/api/topics", { method: "POST", body });
      closeModal();
      toast(t ? "已保存" : "已保存，几秒后按新主题推荐…");
      await poll();
      if (state.route === "topics") renderTopics();
      if (state.route === "feed") loadFeed(false);
    } catch (err) {
      fail(err);
    }
  };
  if (previewNow) preview();
  else $("#tn").focus();
}

// ---------------------------------------------------------------- saved

async function renderSaved() {
  const { papers } = await api("/api/saved");
  if (state.route !== "saved") return;
  const filters = state.saved;
  const options = (values, selected, name = (v) => v) => values.map((v) =>
    `<option value="${esc(v)}" ${v === selected ? "selected" : ""}>${esc(name(v))}</option>`
  ).join("");
  const ids = [...new Set(papers.map((p) => p.source))].sort((a, b) => srcName(a).localeCompare(srcName(b)));
  const years = [...new Set(papers.map((p) => p.published.slice(0, 4)).filter((year) => /^\d{4}$/.test(year)))].sort().reverse();
  if (!ids.includes(filters.source)) filters.source = "";
  if (!years.includes(filters.year)) filters.year = "";
  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>收藏</h1>
    <div class="sub">勾选论文，导出 PDF、引用、文献表格或 Markdown 阅读清单。</div></div></div>
    <div id="saved-tools" hidden>
      <div class="searchbar"><div class="row">
        <input type="text" id="saved-query" placeholder="筛选标题、摘要、作者、DOI 或编号" aria-label="筛选收藏" value="${esc(filters.query)}">
        <button class="btn ghost" data-act="reset-saved">重置</button>
      </div><div class="row opts">
        <select id="saved-source" aria-label="来源"><option value="">全部来源</option>${options(ids, filters.source, srcName)}</select>
        <select id="saved-year" aria-label="发表年份"><option value="">全部年份</option>${options(years, filters.year)}</select>
        <select id="saved-rating" aria-label="相关性反馈"><option value="">全部反馈</option>${options(["1", "0", "-1"], filters.rating,
          (v) => ({ "1": "相关", "0": "未评价", "-1": "不相关" })[v])}</select>
        ${WEB ? "" : `<select id="saved-pdf" aria-label="本地 PDF"><option value="">全部文件状态</option>
          ${options(["yes", "no"], filters.pdf, (v) => v === "yes" ? "有本地 PDF" : "缺本地 PDF")}</select>`}
        <select id="saved-order" aria-label="排序">${options(["saved", "updated", "date", "title"], filters.order,
          (o) => ({ saved: "收藏顺序", updated: "最近更新", date: "最新发表", title: "标题顺序" })[o])}</select>
        <span id="saved-count" role="status"></span><button class="btn small" data-act="select-all">全选结果</button>
      </div></div>
    </div>
    <div id="saved-results"></div></div>`;
  let visible = [];
  const refresh = () => {
    filters.query = $("#saved-query").value;
    filters.source = $("#saved-source").value;
    filters.year = $("#saved-year").value;
    filters.order = $("#saved-order").value;
    filters.rating = $("#saved-rating").value;
    filters.pdf = $("#saved-pdf")?.value ?? "";
    const total = papers.filter((p) => p.starred).length;
    visible = filterSaved(papers, filters);
    $("#saved-tools").hidden = !total;
    $("#saved-count").textContent = `${visible.length} / ${total} 篇`;
    $('[data-act="select-all"]').disabled = !visible.length;
    $("#saved-results").innerHTML = visible.length
      ? `<div class="list">${visible.map(card).join("")}</div>`
      : total ? `<div class="empty"><h2>没有符合筛选条件的收藏</h2><button class="btn" data-act="reset-saved">清除筛选</button></div>`
      : `<div class="empty"><img src="icon.svg" alt=""><h2>还没有收藏</h2><p>在推荐或搜索结果里点「收藏」。</p></div>`;
  };
  $("#saved-tools").addEventListener("input", refresh);
  state.handlers = {
    "refresh-saved": refresh,
    "select-all": () => selectUids(visible.map((p) => p.uid)),
    "reset-saved": () => {
      $("#saved-query").value = "";
      for (const el of $$("#saved-tools select")) el.selectedIndex = 0;
      refresh();
    },
  };
  refresh();
}

// ---------------------------------------------------------------- exports

async function renderExports() {
  const rows = await api("/api/exports");
  if (state.route !== "exports") return;
  const dir = state.app.settings.exportDir;
  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>导出记录</h1>
    <div class="sub">导出文件与简报保存在 <span class="path">${esc(dir)}</span></div></div>
    <div class="tools"><button class="btn" data-act="open-dir">${I("folder")}打开导出文件夹</button></div></div>
    <div class="rows">${
    rows.map((r) =>
      `<div class="rowitem">${I(r.mode === "separate" ? "folder" : "file")}<div class="grow"><b>${esc(r.title)}</b>
        <span class="pill">${MODE[r.mode] ?? r.mode}</span>
        ${r.nMissing ? `<span class="pill warn">${r.nMissing} 篇未含 PDF</span>` : ""}
        ${r.exists ? "" : '<span class="pill gone">文件已移动或删除</span>'}
        <span class="path" title="${esc(r.path)}">${esc(r.path)}</span>
        <small style="color:var(--muted)">${fmtWhen(Date.parse(r.createdAt))} · ${r.n} 篇</small></div>
        ${
        r.exists
          ? `<button class="btn small" data-act="open" data-path="${esc(r.path)}">打开</button>
             <button class="btn small ghost" data-act="reveal" data-path="${esc(r.path)}">在文件夹中显示</button>`
          : ""
      }</div>`
    ).join("") ||
    `<div class="empty"><img src="icon.svg" alt=""><h2>还没有导出过</h2><p>勾选文章，在底部点「合并 PDF」。</p></div>`
  }</div></div>`;
  state.handlers = {
    "open-dir": () => api("/api/open", { method: "POST", body: { kind: "path", target: dir } }),
    open: (el) => api("/api/open", { method: "POST", body: { kind: "path", target: el.dataset.path } }),
    reveal: (el) => api("/api/open", { method: "POST", body: { kind: "reveal", target: el.dataset.path } }),
  };
}

// ---------------------------------------------------------------- settings

function renderNext() {
  const el = $("#s-next");
  const a = state.app;
  if (!el || !a) return;
  el.textContent = a.running
    ? "正在推荐…"
    : !a.settings.scheduleEnabled
    ? "自动推荐已暂停"
    : a.nextRunAt
    ? `${fmtWhen(a.nextRunAt)}（${fmtIn(a.nextRunAt)}）`
    : "添加并启用兴趣主题后开始";
}

function renderSettings() {
  const a = state.app;
  const s = a.settings;
  const mac = a.platform === "darwin";
  const sel = (id, opts, cur) =>
    `<select id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  const sw = (id, on, extra = "") => `<label class="switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""} ${extra}><span></span></label>`;
  const field = (title, help, ctl) =>
    `<div class="field"><div><b>${title}</b>${help ? `<small>${help}</small>` : ""}</div><div class="ctl">${ctl}</div></div>`;
  const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
  // 每日简报: "next at" as a sentence
  const briefNext = !a.brief
    ? "—"
    : a.brief.running
    ? "正在生成…"
    : a.brief.nextAt === null
    ? "已关闭"
    : a.brief.nextAt === 0
    ? "马上生成（今天的还没写）"
    : `${fmtWhen(a.brief.nextAt)}（${fmtIn(a.brief.nextAt)}）`;
  const briefLast = a.brief?.last;

  const desktopOnly = WEB ? "" : `
  <div class="section"><h2>每日简报</h2>
    ${
    field(
      "每天生成一份",
      `将新推荐整理成 HTML，存进导出文件夹。用浏览器打开后按 ${mac ? "⌘P" : "Ctrl+P"} 存成 PDF`,
      sw("s-brief", s.briefEnabled !== false),
    )
  }
    ${
    field(
      "生成时间",
      "到点就生成；电脑关机的时候会开机后补上，不会漏",
      `<input type="time" id="s-brieftime" value="${esc(s.briefTime || "08:40")}">` +
        `<button class="btn small" data-act="brief-now">${I("file")}现在生成一份</button>`,
    )
  }
    ${field("下一份", "", `<span id="s-brief-next">${briefNext}</span>`)}
    ${
    briefLast
      ? field(
        "上一份",
        `${fmtWhen(Date.parse(briefLast.at))} · ${briefLast.n} 篇`,
        `<span class="path" title="${esc(briefLast.path)}">${esc(briefLast.path)}</span>` +
          `<button class="btn small" data-act="open-brief" data-path="${esc(briefLast.path)}">打开</button>`,
      )
      : ""
  }
  </div>
  <div class="section"><h2>PDF 导出</h2>
    ${
    field(
      "导出文件夹",
      "",
      `<input type="text" id="s-export" class="path" value="${esc(s.exportDir)}"><button class="btn small" data-act="pick" data-target="s-export">选择…</button>
       <button class="btn small ghost" data-act="open-dir">打开</button>`,
    )
  }
    ${
    field(
      "推荐后自动导出",
      "每次自动推荐出新文章后，自动生成 PDF 放进导出文件夹",
      sel("s-auto", [["off", "不自动导出"], ["merged", "合并为一个PDF（含目录）"], ["separate", "逐篇PDF（文件夹）"], ["digest", "摘要清单PDF"]], s.autoExport),
    )
  }
    ${
    field(
      "需浏览器下载的 PDF",
      "ChemRxiv、SSRN、ESS Open Archive、Authorea、engrXiv 只允许浏览器下载 PDF。导出时程序会在浏览器里打开它们，你保存到下载文件夹后会被自动收取；也可以把 PDF 直接拖到文章卡片上",
      `<label class="check"><input type="checkbox" id="s-openbrowser" ${s.openBrowserForBlocked ? "checked" : ""}>导出时自动在浏览器中打开</label>`,
    )
  }
    ${
    field(
      "浏览器下载文件夹",
      "",
      `<input type="text" id="s-dl" class="path" value="${esc(s.downloadsDir)}"><button class="btn small" data-act="pick" data-target="s-dl">选择…</button>`,
    )
  }
  </div>
  <div class="section"><h2>通知与启动</h2>
    ${field("桌面通知", mac ? "有新推荐时通过 macOS 通知。首次使用时请允许通知" : "自动推荐出新文章时弹出 Windows 通知", `${sw("s-notify", s.notify)}<button class="btn small" data-act="notify-test">${I("bell")}发送测试通知</button>`)}
    ${
    field(
      mac ? "登录时启动" : "开机自动启动",
      mac ? (a.compiled ? "登录 Mac 后自动启动，关闭窗口后仍可从菜单栏打开" : "请使用打包好的 Mac App") :
        a.compiled ? "登录 Windows 后在托盘里后台运行，按时推荐" : "需要用打包好的 PreprintRadar.exe 运行",
      sw("s-autostart", s.autostart, a.compiled ? "" : "disabled"),
    )
  }
    ${
    mac ? field("主窗口", "关闭窗口后继续在菜单栏运行。按 ⌘Q 完全退出", "⌘1–5 切换页面 · ⌘, 设置") : field(
      "主窗口",
      "关闭窗口后程序仍在托盘里继续运行；托盘菜单里可以退出",
      sel("s-browser", [["edge", "Edge 应用窗口"], ["chrome", "Chrome 应用窗口"], ["default", "默认浏览器标签页"]], s.uiBrowser),
    )
  }
  </div>
  <div class="section"><h2>关于</h2>
    ${field("版本", "", `预印本雷达 v${esc(a.version)} · ${link(a.links.web, "网页版")} · ${link(a.links.repo, "GitHub")}`)}
    ${field("数据文件夹", "数据库、PDF 缓存和日志", `<span class="path">${esc(a.dataDir)}</span><button class="btn small ghost" data-act="open-data">打开</button>`)}
  </div>`;

  const webOnly = !WEB ? "" : `
  <div class="section"><h2>通知</h2>
    ${
    field(
      "浏览器通知",
      a.notificationPermission === "denied" ? "浏览器已禁止本站通知，请在地址栏左侧的网站设置里允许" : "本页开着时（可以最小化），自动推荐出新文章会弹出通知",
      `${sw("s-notify", s.notify)}<button class="btn small" data-act="notify-test">${I("bell")}测试通知</button>`,
    )
  }
  </div>
  <div class="section"><h2>关于网页版</h2>
    ${field("数据", "主题、推荐和收藏只保存在你这台电脑的浏览器里（localStorage），不会上传；换浏览器或清除网站数据后会丢失", "")}
    ${
    field(
      "网页版的限制",
      "只在本页开着时定时推荐；导出时只有 arXiv 的全文能直接打包进 PDF，其他平台给出链接",
      `${link(a.links.download, "下载 Mac 或 Windows 桌面版")}（后台定时推荐 · 全文下载与补录 · 系统通知）`,
    )
  }
    ${field("版本", "", `预印本雷达 v${esc(a.version)} · ${link(a.links.repo, "GitHub 源代码")}`)}
  </div>`;

  main.innerHTML = `<div class="page"><div class="page-head"><div><h1>设置</h1><div class="sub">改完点底部的「保存设置」</div></div></div>
  <div class="section"><h2>自动推荐</h2>
    ${
    field(
      "自动推荐",
      WEB ? "本页开着时按下面的频率自动抓取、筛选；关掉页面后，下次打开会自动补上错过的推荐" : "程序在后台运行时也会按下面的频率自动检索、筛选并通知你",
      sw("s-enabled", s.scheduleEnabled),
    )
  }
    ${
    field(
      "频率",
      "arXiv 每个工作日晚上（北美东部时间）更新一次；其他平台全天陆续发布",
      `<label class="check"><input type="radio" name="s-mode" value="interval" ${s.scheduleMode === "interval" ? "checked" : ""}>每隔</label>
       <input type="number" id="s-every" min="1" max="999" value="${s.intervalValue}">
       ${sel("s-unit", [["minutes", "分钟"], ["hours", "小时"], ["days", "天"]], s.intervalUnit)}
       <span style="width:18px"></span>
       <label class="check"><input type="radio" name="s-mode" value="daily" ${s.scheduleMode === "daily" ? "checked" : ""}>每天</label>
       <input type="time" id="s-daily" value="${s.dailyTime}">`,
    )
  }
    ${field("下次推荐", "", `<span id="s-next"></span><button class="btn small" data-act="run-now">${I("refresh")}立即推荐一次</button>`)}
  </div>
  <div class="section"><h2>推荐内容</h2>
    ${field("每次最多推荐", "", `<input type="number" id="s-max" min="1" max="200" value="${s.maxPerRun}"> 篇`)}
    ${field("回看天数", "每次检查最近几天发布的文章；推荐过的不会重复出现", `<input type="number" id="s-look" min="1" max="30" value="${s.lookbackDays}"> 天`)}
    ${field("相关度门槛", "0–100；低于这个分数的文章不推荐", `<input type="number" id="s-min" min="0" max="100" value="${s.minScore}">`)}
  </div>${desktopOnly}${webOnly}
  <div class="savebar"><button class="btn primary" data-act="save">保存设置</button></div></div>`;
  renderNext();
  state.handlers = {
    "run-now": runNow,
    "brief-now": async () => {
      toast("正在整理简报…");
      const r = await api("/api/brief", { method: "POST" });
      if (r.brief) state.app.brief = r.brief;
      toast(r.message, !r.ok);
      renderSettings();
    },
    "open-brief": (el) => api("/api/open", { method: "POST", body: { kind: "path", target: el.dataset.path } }),
    "open-dir": () => api("/api/open", { method: "POST", body: { kind: "path", target: $("#s-export").value } }),
    "open-data": () => api("/api/open", { method: "POST", body: { kind: "path", target: a.dataDir } }),
    pick: async (el) => {
      const input = $("#" + el.dataset.target);
      toast("请在弹出的窗口中选择文件夹");
      const r = await api("/api/pick-folder", { method: "POST", body: { initial: input.value, title: "选择文件夹" } });
      if (r.path) input.value = r.path;
    },
    "notify-test": async () => {
      const r = await api("/api/notify-test", { method: "POST" });
      if (WEB) toast(r.ok ? "已发送测试通知" : "浏览器没有允许通知", !r.ok);
      else if (mac) toast(r.ok ? "已请求发送测试通知" : "请检查系统设置 → 通知 → 预印本雷达", !r.ok);
      else toast(r.ok ? "已发送测试通知，看看屏幕右下角" : "通知发送失败，请检查 Windows 的通知设置", !r.ok);
    },
    save: async () => {
      const body = {
        scheduleEnabled: $("#s-enabled").checked,
        scheduleMode: $('input[name="s-mode"]:checked').value,
        intervalValue: Number($("#s-every").value),
        intervalUnit: $("#s-unit").value,
        dailyTime: $("#s-daily").value,
        maxPerRun: Number($("#s-max").value),
        lookbackDays: Number($("#s-look").value),
        minScore: Number($("#s-min").value),
        notify: $("#s-notify").checked,
      };
      if (!WEB) {
        Object.assign(body, {
          exportDir: $("#s-export").value,
          downloadsDir: $("#s-dl").value,
          autoExport: $("#s-auto").value,
          briefEnabled: $("#s-brief").checked,
          briefTime: $("#s-brieftime").value,
          openBrowserForBlocked: $("#s-openbrowser").checked,
          autostart: $("#s-autostart").checked,
          uiBrowser: $("#s-browser")?.value ?? s.uiBrowser,
        });
      }
      const r = await api("/api/settings", { method: "PUT", body });
      state.app = r;
      renderSide();
      if (r.warning) toast(r.warning, true);
      else toast("设置已保存");
      renderSettings();
    },
  };
}

// ---------------------------------------------------------------- router

const ROUTES = {
  feed: renderFeed,
  search: renderSearch,
  topics: renderTopics,
  saved: renderSaved,
  exports: renderExports,
  settings: renderSettings,
};

function go() {
  const r = (location.hash.match(/^#\/(\w+)/) ?? [])[1];
  state.route = Object.hasOwn(ROUTES, r) ? r : "feed";
  closeMenu();
  closeModal();
  state.handlers = {};
  state.papers.clear();
  renderSide();
  main.scrollTop = 0;
  Promise.resolve().then(() => ROUTES[state.route]()).catch(fail);
}

window.addEventListener("hashchange", go);
await poll();
go();
