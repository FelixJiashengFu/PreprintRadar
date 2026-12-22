import { extname, isAbsolute, join, normalize, relative } from "node:path";
import { AI_PRESETS, aiConfigForRequest, publicSettings, isAiReady, naturalQueryToBoolean, summarizePaper, synthesizeBatch, testAiConfig } from "./ai.ts";
import { APP_ID, APP_NAME, ASSET_DIR, DATA_DIR, sanitizeSettings, VERSION, WEB_DIR } from "./config.ts";
import * as db from "./db.ts";
import { enrichPaper } from "./enrich.ts";
import { lookupByIdentifier } from "./engine.ts";
import { computeInsights } from "./insights.ts";
import {
  exportIds,
  planImport,
  planWorkspaceImport,
  sanitizeNote,
  sanitizeStatus,
  sanitizeTags,
  searchParams,
  topicInput,
} from "./inputs.ts";
import { type Extra, paperDto } from "./dto.ts";
import { briefInfo, generateBrief } from "./brief.ts";
import { cachedPdf, getJob, type Job, MODE_LABEL, recentJobs, skipWait, startExport, storePdf } from "./exporter.ts";
import { log, LOG_PATH } from "./log.ts";
import { describe, parseQuery, QueryError, toArxiv } from "./query.ts";
import { extractKeyTerms, scorePaper, similarPapers } from "./rank.ts";
import { buildProfile, errMsg, isRunning, previewTopic, runRecommendation } from "./recommend.ts";
import { getNextRunAt, requestRunSoon, tick } from "./scheduler.ts";
import { search } from "./search.ts";
import {
  autostartEnabled,
  findBrowser,
  isCompiled,
  openAppWindow,
  openBrowserWindow,
  openPath,
  openUrl,
  pickFolder,
  revealPath,
  setAutostart,
  showToast,
} from "./system.ts";
import { consumeBrowserTicket, macHost } from "./macos.ts";
import { DOWNLOAD_URL, REPO_URL, WEB_URL } from "./meta.ts";
import { SOURCE_GROUPS, SOURCES } from "./sources/registry.ts";
import { takeBalloons } from "./tray.ts";
import type { ExportMode, Paper, Topic } from "./types.ts";

export interface ServerCtx {
  port: number;
  session?: string;
  iconPng: string;
  quit: () => void;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/** ASCII-only JSON: Windows PowerShell 5.1 (the tray) then decodes it correctly whatever it assumes. */
function json(data: unknown, status = 200): Response {
  const body = JSON.stringify(data).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return new Response(body, {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const fail = (message: string, status = 400) => json({ error: message }, status);

class BadRequest extends Error {}

// ---------------------------------------------------------------- DTOs

function paperDtos(items: ({ paper: Paper } & Extra)[]) {
  const uids = items.map((i) => i.paper.uid);
  const marks = db.getMarks(uids);
  const recs = db.recInfo(uids);
  const extras = db.getPaperExtras(uids);
  return items.map(({ paper, ...extra }) =>
    paperDto(paper, extra, marks.get(paper.uid), recs.get(paper.uid), !!cachedPdf(paper), extras.get(paper.uid))
  );
}

function jobDto(j: Job) {
  const count = (s: string) => j.items.filter((i) => i.state === s).length;
  return {
    id: j.id,
    mode: j.mode,
    modeLabel: MODE_LABEL[j.mode],
    title: j.title,
    status: j.status,
    auto: j.auto,
    total: j.items.length,
    ready: count("ready"),
    browser: count("browser"),
    failed: count("failed"),
    pending: count("pending"),
    items: j.items.map((i) => ({ uid: i.uid, title: i.title, source: i.source, state: i.state, note: i.note })),
    output: j.output,
    message: j.message,
    waitLeftMs: j.waitUntil ? Math.max(0, j.waitUntil - Date.now()) : 0,
    finishedAt: j.finishedAt,
  };
}

function topicDto(t: Topic) {
  let interpreted = "";
  let error = "";
  try {
    interpreted = describe(parseQuery(t.query));
  } catch (e) {
    error = errMsg(e);
  }
  return { ...t, interpreted, error };
}

// ---------------------------------------------------------------- state for the UI and the tray

function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(today).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `今天 ${hm}`;
  if (days === 1) return `明天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function appState() {
  const s = db.getSettings();
  return {
    app: APP_ID,
    version: VERSION,
    platform: Deno.build.os,
    nativeMac: macHost,
    web: false,
    sources: SOURCES,
    sourceGroups: SOURCE_GROUPS,
    links: { repo: REPO_URL, web: WEB_URL, download: DOWNLOAD_URL },
    dataDir: DATA_DIR,
    logPath: LOG_PATH,
    compiled: isCompiled(),
    settings: { ...publicSettings(s), autostart: autostartEnabled() },
    autostart: autostartEnabled(),
    nextRunAt: getNextRunAt(),
    running: isRunning(),
    lastRun: db.lastRun(),
    unread: db.unreadCount(),
    topics: db.listTopics().map((t) => ({ id: t.id, name: t.name, enabled: t.enabled })),
    jobs: recentJobs().map(jobDto),
    brief: briefInfo(),
    browsers: { edge: !!findBrowser("edge"), chrome: !!findBrowser("chrome") },
    aiReady: isAiReady(s),
    aiPresets: AI_PRESETS,
    tags: db.allTags(),
  };
}

function trayState() {
  const s = db.getSettings();
  const next = getNextRunAt();
  const unread = db.unreadCount();
  let tooltip = APP_NAME;
  if (isRunning()) tooltip += " · 正在推荐…";
  else if (!s.scheduleEnabled) tooltip += " · 自动推荐已暂停";
  else if (next) tooltip += ` · 下次 ${fmtWhen(next)}`;
  if (unread) tooltip += ` · ${unread} 篇未读`;
  return {
    unread,
    tooltip: tooltip.slice(0, 63),
    running: isRunning(),
    labels: {
      open: "打开预印本雷达",
      run: isRunning() ? "正在推荐…" : "立即推荐一次",
      pause: s.scheduleEnabled ? "暂停自动推荐" : "恢复自动推荐",
      quit: "退出",
    },
    balloons: takeBalloons(),
  };
}

/** Only paths the app itself produced may be opened from the UI. */
function allowedPath(target: string): boolean {
  if (!isAbsolute(target)) return false;
  const roots = [db.getSettings().exportDir, DATA_DIR, ...db.listExports(500).map((e) => e.path)];
  return roots.some((root) => {
    const rel = relative(normalize(root), normalize(target));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
}

// ---------------------------------------------------------------- routes

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    if (b && !Array.isArray(b) && typeof b === "object") return b;
    throw new BadRequest();
  } catch {
    throw new BadRequest("请求内容必须是 JSON 对象");
  }
}

async function api(req: Request, url: URL, ctx: ServerCtx): Promise<Response> {
  const path = url.pathname;
  const m = req.method;
  const q = url.searchParams;

  if (m === "GET" && path === "/api/ping") return json({ app: APP_ID, version: VERSION });
  if (m === "POST" && path === "/api/browser-session") {
    if (!macHost || !ctx.session) return fail("forbidden", 403);
    const body = await readJson(req);
    const session = typeof body.ticket === "string" && consumeBrowserTicket(body.ticket);
    return session ? json({ session }) : fail("forbidden", 403);
  }
  if (m === "POST" && path === "/api/browser-window") {
    if (!macHost || !ctx.session) return fail("forbidden", 403);
    const { browser, route = "feed" } = await readJson(req);
    if (browser !== "edge" && browser !== "chrome" && browser !== "default") return fail("请选择有效的浏览器");
    if (typeof route !== "string" || !["feed", "search", "insights", "topics", "saved", "exports", "settings"].includes(route)) {
      return fail("请选择有效的页面");
    }
    await openBrowserWindow(ctx.port, browser, route);
    return json({ ok: true });
  }
  if (m === "GET" && path === "/api/state") return json(appState());

  if (m === "PUT" && path === "/api/settings") {
    const before = db.getSettings();
    const next = sanitizeSettings(await readJson(req), before);
    let warning = "";
    if (next.autostart !== autostartEnabled()) {
      const ok = await setAutostart(next.autostart);
      if (!ok) {
        next.autostart = autostartEnabled();
        warning = Deno.build.os === "darwin"
          ? "未能更改登录启动。请确认使用已安装的 App，并检查系统设置中的登录项。"
          : "开机启动需要使用打包好的 PreprintRadar.exe";
      }
    }
    db.saveSettings(next);
    tick();
    return json({ ...appState(), warning });
  }

  // topics
  if (m === "GET" && path === "/api/topics") return json(db.listTopics().map(topicDto));
  if (m === "POST" && path === "/api/topics/import") {
    const { additions, skipped } = planImport(await readJson(req), db.listTopics());
    db.transaction(() => additions.forEach(t => db.createTopic(t)));
    return json({ added: additions.length, skipped });
  }
  if (m === "POST" && path === "/api/topics") {
    const t = db.createTopic(topicInput(await readJson(req)));
    if (t.enabled) requestRunSoon();
    else tick();
    return json(topicDto(t));
  }
  const topicMatch = path.match(/^\/api\/topics\/(\d+)$/);
  if (topicMatch && m === "PUT") {
    const t = db.updateTopic(Number(topicMatch[1]), topicInput(await readJson(req)));
    tick();
    return t ? json(topicDto(t)) : fail("主题不存在", 404);
  }
  if (topicMatch && m === "DELETE") {
    db.deleteTopic(Number(topicMatch[1]));
    tick();
    return json({ ok: true });
  }
  if (m === "POST" && path === "/api/topics/preview") {
    const b = await readJson(req);
    const input = topicInput({ name: "preview", ...b });
    const days = Math.min(30, Math.max(1, Number(b.days) || 7));
    const { list, nFetched, notes, diagnostics } = await previewTopic(input, days);
    return json({
      total: list.length,
      nFetched,
      diagnostics,
      notes,
      days,
      papers: paperDtos(list.slice(0, 40)),
    });
  }
  if (m === "POST" && path === "/api/query/check") {
    const b = await readJson(req);
    try {
      const ast = parseQuery(String(b.query ?? ""));
      return json({ ok: true, interpreted: describe(ast), arxiv: toArxiv(ast) });
    } catch (e) {
      return json({ ok: false, error: errMsg(e) });
    }
  }

  // search & direct identifier lookup
  if (m === "GET" && path === "/api/search") {
    const r = await search(searchParams(q));
    return json({
      papers: paperDtos(r.results.map((x) => ({ paper: x.paper, score: x.score, matched: x.matched, breakdown: x.breakdown }))),
      hasMore: r.hasMore,
      interpreted: r.interpreted,
      notes: r.notes,
      diagnostics: r.diagnostics,
    });
  }
  if (m === "POST" && path === "/api/lookup") {
    const b = await readJson(req);
    const p = await lookupByIdentifier(String(b.query ?? ""));
    if (!p) return fail("未在预印本库中找到这篇文献，请核对 DOI 或 arXiv 编号", 404);
    db.upsertPaper(p);
    return json({ paper: paperDtos([{ paper: p }])[0] });
  }

  // insights & paper detail / enrichment
  if (m === "GET" && path === "/api/insights") {
    return json(computeInsights({
      papers: db.allPapers(),
      recs: db.allRecs(),
      marks: db.allMarks(),
      topics: db.listTopics(),
      profile: buildProfile(),
    }));
  }
  if (m === "GET" && path === "/api/paper") {
    const uid = q.get("uid") ?? "";
    const p = db.getPaper(uid);
    if (!p) return fail("文章不存在", 404);
    const pool = db.recentPapers(800);
    const rec = db.recInfo([uid]).get(uid);
    let breakdown = undefined;
    if (rec) {
      const topic = rec.topicIds.map((id) => db.getTopic(id)).find((t): t is Topic => !!t);
      try {
        const ast = topic ? parseQuery(topic.query) : null;
        breakdown = scorePaper(p, ast, buildProfile()).breakdown;
      } catch { /* ignore */ }
    }
    const sim = similarPapers(p, pool, 6);
    const keyTerms = extractKeyTerms(p, pool, 5);
    const suggestedQuery = keyTerms.slice(0, 4).join(" ");
    return json({
      paper: paperDtos([{ paper: p, breakdown }])[0],
      similar: sim.map((x) => ({ paper: paperDtos([{ paper: x.paper }])[0], similarity: x.similarity })),
      keyTerms,
      suggestedQuery,
    });
  }
  if (m === "POST" && path === "/api/paper/enrich") {
    const b = await readJson(req);
    const uid = String(b.uid ?? "");
    const p = db.getPaper(uid);
    if (!p) return fail("文章不存在", 404);
    const existing = db.getPaperExtras([uid]).get(uid)?.enrichment;
    if (existing && !b.force) return json({ enrichment: existing, cached: true });
    const enrichment = await enrichPaper(p);
    db.saveEnrichment(uid, enrichment);
    return json({ enrichment, cached: false });
  }

  // optional BYOK AI assistant
  if (m === "POST" && path === "/api/ai/test") {
    const b = await readJson(req);
    return json(await testAiConfig(aiConfigForRequest(b, db.getSettings())));
  }
  if (m === "POST" && path === "/api/ai/summarize") {
    const b = await readJson(req);
    const uid = String(b.uid ?? "");
    const p = db.getPaper(uid);
    if (!p) return fail("文章不存在", 404);
    const existing = db.getPaperExtras([uid]).get(uid)?.aiSummary;
    if (existing && !b.force) return json({ summary: existing, cached: true });
    const summary = await summarizePaper(p, db.getSettings());
    db.saveAiSummary(uid, summary);
    return json({ summary, cached: false });
  }
  if (m === "POST" && path === "/api/ai/query") {
    const b = await readJson(req);
    return json(await naturalQueryToBoolean(String(b.prompt ?? ""), db.getSettings()));
  }
  if (m === "POST" && path === "/api/ai/batch") {
    const b = await readJson(req);
    const uids = Array.isArray(b.uids) ? [...new Set(b.uids.map(String))].slice(0, 25) : [];
    const papers = db.getPapers(uids);
    return json(await synthesizeBatch(papers, db.getSettings()));
  }

  // portable workspace backup & restore
  if (m === "GET" && path === "/api/backup") return json(db.exportWorkspace());
  if (m === "POST" && path === "/api/backup/import") {
    const plan = planWorkspaceImport(await readJson(req), db.listTopics());
    const r = db.importWorkspace(plan.additions, plan.library);
    tick();
    return json({ addedTopics: r.addedTopics, skippedTopics: plan.skipped, mergedPapers: r.mergedPapers });
  }

  // recommendations
  if (m === "GET" && path === "/api/feed") {
    const f = db.feed({
      limit: Math.min(20, Number(q.get("limit")) || 6),
      offset: Number(q.get("offset")) || 0,
      topicId: Number(q.get("topic")) || undefined,
      unreadOnly: q.get("unread") === "1",
    });
    return json({
      hasMore: f.hasMore,
      batches: f.batches.map((b) => ({ run: b.run, papers: paperDtos(db.getPapers(b.uids).map((paper) => ({ paper }))) })),
    });
  }
  if (m === "POST" && path === "/api/run") {
    if (isRunning()) return json({ started: false, running: true });
    const trigger = q.get("from") === "ui" ? "manual" : "tray";
    runRecommendation(trigger).catch((e) => log("run failed", e));
    return json({ started: true, running: true });
  }
  if (m === "POST" && path === "/api/schedule/toggle") {
    const s = db.getSettings();
    db.saveSettings({ ...s, scheduleEnabled: !s.scheduleEnabled });
    tick();
    return json({ scheduleEnabled: !s.scheduleEnabled });
  }

  // marks
  if (m === "POST" && path === "/api/mark") {
    const b = await readJson(req);
    const uid = String(b.uid ?? "");
    if (!db.getPaper(uid)) return fail("文章不存在", 404);
    if (b.read === true) db.markRead([uid]);
    const patch: Partial<db.Mark> = {};
    if (typeof b.rating === "number") patch.rating = Math.max(-1, Math.min(1, Math.round(b.rating)));
    if (typeof b.starred === "boolean") patch.starred = b.starred;
    if (typeof b.note === "string") patch.note = sanitizeNote(b.note);
    if (Array.isArray(b.tags)) patch.tags = sanitizeTags(b.tags);
    if (typeof b.status === "string") patch.status = sanitizeStatus(b.status);
    const mark = Object.keys(patch).length ? db.setMark(uid, patch) : null;
    return json({ ok: true, mark, tags: db.allTags() });
  }
  if (m === "POST" && path === "/api/mark/batch") {
    const b = await readJson(req);
    const uids = Array.isArray(b.uids) ? [...new Set(b.uids.map(String))].filter((u) => !!db.getPaper(u)) : [];
    if (!uids.length) return fail("请先选择文章");
    const addTags = sanitizeTags(b.addTags);
    const removeSet = new Set(sanitizeTags(b.removeTags).map((t) => t.toLowerCase()));
    db.transaction(() => {
      if (b.read === true) db.markRead(uids);
      for (const uid of uids) {
        const cur = db.getMarks([uid]).get(uid) ?? { rating: 0, starred: false, note: "", tags: [], status: "" as const };
        const patch: Partial<db.Mark> = {};
        if (typeof b.starred === "boolean") patch.starred = b.starred;
        if (typeof b.status === "string") patch.status = sanitizeStatus(b.status);
        if (addTags.length || removeSet.size) {
          const kept = (cur.tags ?? []).filter((t) => !removeSet.has(t.toLowerCase()));
          patch.tags = sanitizeTags([...kept, ...addTags]);
        }
        if (Object.keys(patch).length) db.setMark(uid, patch);
      }
    });
    return json({ ok: true, updated: uids.length, tags: db.allTags() });
  }
  if (m === "POST" && path === "/api/feed/read") {
    const b = await readJson(req);
    if (b.runId !== undefined && (!Number.isSafeInteger(b.runId) || Number(b.runId) <= 0)) return fail("推荐批次无效");
    db.markAllRead(Number(b.runId) || undefined);
    return json({ ok: true, unread: db.unreadCount() });
  }
  if (m === "GET" && path === "/api/saved") {
    return json({
      papers: paperDtos(db.getPapers(db.libraryUids()).map((paper) => ({ paper }))),
      tags: db.allTags(),
    });
  }

  // export
  if (m === "POST" && path === "/api/export") {
    const b = await readJson(req);
    const uids = exportIds(b.uids, uid => !!db.getPaper(uid));
    const mode = (["merged", "separate", "digest"].includes(String(b.mode)) ? b.mode : "merged") as ExportMode;
    return json(jobDto(startExport(uids, mode, typeof b.title === "string" ? b.title : undefined)));
  }
  const jobMatch = path.match(/^\/api\/jobs\/([\w-]+)(\/skip)?$/);
  if (jobMatch) {
    const job = getJob(jobMatch[1]);
    if (!job) return fail("任务不存在", 404);
    if (m === "POST" && jobMatch[2]) skipWait(job.id);
    return json(jobDto(job));
  }
  if (m === "GET" && path === "/api/exports") {
    return json(db.listExports(200).map((e) => ({ ...e, exists: (() => {
      try {
        Deno.statSync(e.path);
        return true;
      } catch {
        return false;
      }
    })() })));
  }
  if (m === "POST" && path === "/api/pdf") {
    const p = db.getPaper(q.get("uid") ?? "");
    if (!p) return fail("文章不存在", 404);
    storePdf(p, new Uint8Array(await req.arrayBuffer()));
    return json({ ok: true });
  }

  // daily brief
  if (m === "POST" && path === "/api/brief") {
    const r = await generateBrief("manual");
    tick();
    return json({ ...r, brief: briefInfo() });
  }

  // desktop integration
  if (m === "POST" && path === "/api/open") {
    const b = await readJson(req);
    const target = String(b.target ?? "");
    if (b.kind === "url") openUrl(target);
    else if (b.kind === "pdf") {
      const p = db.getPaper(target);
      const f = p && cachedPdf(p);
      if (!f) return fail("本地还没有这篇的 PDF", 404);
      openPath(f);
    } else {
      if (!allowedPath(target)) return fail("不允许打开这个位置", 403);
      if (b.kind === "reveal") revealPath(target);
      else openPath(target);
    }
    return json({ ok: true });
  }
  if (m === "POST" && path === "/api/pick-folder") {
    const b = await readJson(req);
    const picked = await pickFolder(String(b.initial ?? ""), String(b.title ?? "选择文件夹"));
    return json({ path: picked });
  }
  if (m === "POST" && path === "/api/notify-test") {
    const ok = await showToast(
      `${APP_NAME}：测试通知`,
      "自动推荐有新文章时，会像这样提醒你。点击可打开推荐列表。",
      `http://127.0.0.1:${ctx.port}/#/feed`,
      ctx.iconPng,
    );
    return json({ ok });
  }
  if (m === "POST" && path === "/api/window") {
    const route = /^[a-z]+$/.test(q.get("route") ?? "") ? q.get("route") : "feed";
    openAppWindow(`http://127.0.0.1:${ctx.port}/#/${route}`, db.getSettings().uiBrowser);
    return json({ ok: true });
  }
  if (m === "POST" && path === "/api/tray") return json(trayState());
  if (m === "POST" && path === "/api/quit") {
    setTimeout(ctx.quit, 200);
    return json({ ok: true });
  }
  return fail("not found", 404);
}

async function serveStatic(pathname: string): Promise<Response> {
  const [root, rel] = pathname.startsWith("/assets/")
    ? [ASSET_DIR, pathname.slice("/assets/".length)]
    : [WEB_DIR, pathname === "/" ? "index.html" : pathname.slice(1)];
  const file = normalize(join(root, decodeURIComponent(rel)));
  const r = relative(root, file);
  if (r.startsWith("..") || isAbsolute(r)) return new Response("not found", { status: 404 });
  try {
    const body = await Deno.readFile(file);
    return new Response(body, {
      headers: { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" },
    });
  } catch {
    return new Response("not found", { status: 404 });
  }
}

export function makeHandler(ctx: ServerCtx) {
  const hosts = new Set([`127.0.0.1:${ctx.port}`, `localhost:${ctx.port}`]);
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    // DNS-rebinding and CSRF guards: only our own origin, and a custom header on writes
    if (!hosts.has(req.headers.get("host") ?? "")) return new Response("forbidden", { status: 403 });
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.get("origin");
      if (req.headers.get("x-radar") !== "1" || (origin && !hosts.has(origin.replace(/^https?:\/\//, "")))) {
        return fail("forbidden", 403);
      }
    }
    // Exchanging a one-use ticket still requires all host, origin and write checks.
    const publicRoute = (req.method === "GET" && url.pathname === "/api/ping") ||
      (req.method === "POST" && url.pathname === "/api/browser-session");
    if (ctx.session && !publicRoute && url.pathname.startsWith("/api/") && req.headers.get("x-radar-session") !== ctx.session) {
      return fail("forbidden", 403);
    }
    try {
      return url.pathname.startsWith("/api/") ? await api(req, url, ctx) : await serveStatic(url.pathname);
    } catch (e) {
      if (e instanceof QueryError || e instanceof BadRequest) return fail(e.message, 400);
      log("request failed", req.method, url.pathname, e);
      return fail(errMsg(e), 500);
    }
  };
}
