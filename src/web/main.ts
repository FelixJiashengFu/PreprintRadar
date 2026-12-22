/// <reference lib="dom" />
/**
 * 预印本雷达 — web version. The same UI as the desktop app (web/app.js) talks to this module instead of
 * a local server: it answers the same /api/* requests inside the browser, reaches arXiv through
 * DataCite and the other servers through Crossref (both allow cross-origin requests), and keeps the
 * visitor's topics, recommendations and stars in localStorage.
 */
import { AI_PRESETS, aiConfigForRequest, publicSettings, isAiReady, naturalQueryToBoolean, summarizePaper, synthesizeBatch, testAiConfig } from "../ai.ts";
import { enrichPaper } from "../enrich.ts";
import {
  exportIds,
  planImport,
  planWorkspaceImport,
  sanitizeNote,
  sanitizeStatus,
  sanitizeTags,
  searchParams,
  topicInput,
} from "../inputs.ts";
import { type Extra, type Mark, paperDto } from "../dto.ts";
import {
  errMsg,
  gatherCandidates,
  lookupByIdentifier,
  pickFair,
  previewTopic,
  runStatus,
  searchAll,
  useArxivProvider,
} from "../engine.ts";
import { computeInsights } from "../insights.ts";
import { APP_ID, DOWNLOAD_URL, REPO_URL, VERSION, WEB_URL } from "../meta.ts";
import { describe, parseQuery, QueryError } from "../query.ts";
import { extractKeyTerms, Profile, scorePaper, similarPapers } from "../rank.ts";
import { computeNextRun } from "../schedule.ts";
import { arxivViaDatacite } from "../sources/datacite.ts";
import { SOURCE_GROUPS, SOURCES } from "../sources/registry.ts";
import { briefDateLabel, briefHtml, type BriefItem, sourceSummary } from "../templates.ts";
import { plainTitle, stampLocal } from "../text.ts";
import type { ExportMode, Paper, Topic } from "../types.ts";
import { getWebJob, startWebExport, webJobs } from "./export.ts";
import { type RunRow, sanitizeWebSettings, StorageError, store } from "./store.ts";

useArxivProvider(arxivViaDatacite);

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// papers seen this session (search results, previews) so stars, thumbs and exports can find them
const seen = new Map<string, Paper>();
function newer(a: Paper, b: Paper) {
  return a.version > b.version || (a.version === b.version && Date.parse(a.updated) >= Date.parse(b.updated));
}

function paperOf(uid: string) {
  const stored = Object.hasOwn(store.papers, uid) ? store.papers[uid] : undefined;
  const recent = seen.get(uid);
  if (!stored || (recent && newer(recent, stored))) return recent ?? null;
  return stored;
}

function dtos(items: ({ paper: Paper } & Extra)[]) {
  return items.map(({ paper, ...extra }) => {
    const prev = seen.get(paper.uid);
    if (!prev || newer(paper, prev)) seen.set(paper.uid, paper);
    return paperDto(paper, extra, store.marks[paper.uid], store.recs[paper.uid], false, store.extras[paper.uid]);
  });
}

function buildProfile(): Profile | null {
  const liked = store.rated(1);
  if (!liked.length) return null;
  return new Profile(liked, store.rated(-1), Object.values(store.papers));
}

function topicDto(t: Topic) {
  try {
    return { ...t, interpreted: describe(parseQuery(t.query)), error: "" };
  } catch (e) {
    return { ...t, interpreted: "", error: errMsg(e) };
  }
}

// ---------------------------------------------------------------- recommendation runs in the page

let running: Promise<void> | null = null;
let nextRunAt: number | null = null;
const loadedAt = Date.now();

function notify(title: string, body: string) {
  try {
    if (store.settings.notify && "Notification" in globalThis && Notification.permission === "granted") {
      const n = new Notification(title, { body, icon: "assets/icon.png", tag: "preprint-radar" });
      n.onclick = () => {
        globalThis.focus();
        location.hash = "#/feed";
        n.close();
      };
      return true;
    }
  } catch { /* not supported */ }
  return false;
}

function run(trigger: string) {
  if (running) return running;
  running = (async () => {
    const s = store.settings;
    const topics = store.topics.filter((t) => t.enabled);
    const now = new Date();
    let sinceMs = now.getTime() - s.lookbackDays * 86_400_000;
    const lastOk = store.lastOkRun();
    if (lastOk) sinceMs = Math.min(sinceMs, Date.parse(lastOk.startedAt) - 86_400_000);
    sinceMs = Math.max(sinceMs, now.getTime() - 30 * 86_400_000);
    const r = store.startRun(trigger, new Date(sinceMs));
    if (!topics.length) {
      store.finishRun(r, { status: "empty", nCandidates: 0, nNew: 0, notes: ["还没有启用的兴趣主题"] });
      return;
    }
    const notes: string[] = [];
    try {
      const { candidates, diagnostics } = await gatherCandidates(topics, new Date(sinceMs), now, buildProfile(), notes, { fresh: true });
      const disliked = new Set(Object.entries(store.marks).filter(([, m]) => m.rating < 0).map(([uid]) => uid));
      const fresh = [...candidates.values()].filter((c) =>
        !store.recs[c.paper.uid] && !disliked.has(c.paper.uid) && c.score >= s.minScore
      );
      const picked = pickFair(fresh, topics, s.maxPerRun);
      for (const c of picked) store.addRec(c.paper, r.id, c.topicIds, c.score, c.matched);
      const status = runStatus(diagnostics, notes);
      store.finishRun(r, {
        status,
        nCandidates: candidates.size,
        nNew: picked.length,
        notes,
        error: status === "error" ? notes.join("；") : undefined,
      });
      if (picked.length && trigger !== "manual") {
        notify(`预印本雷达：${picked.length} 篇新推荐`, picked.slice(0, 2).map((c) => "• " + plainTitle(c.paper.title)).join("\n"));
      }
    } catch (e) {
      if (e instanceof StorageError) throw e;
      store.finishRun(r, { status: "error", nCandidates: 0, nNew: 0, notes, error: errMsg(e) });
    }
  })().catch(e => {
    // The quota error rolled back the whole batch. Keep one in-memory error for the UI and retry timer.
    const failed = store.startRun(trigger, new Date());
    Object.assign(failed, { status: "error", error: errMsg(e), finishedAt: new Date().toISOString() });
  }).finally(() => {
    running = null;
    tick();
  });
  return running;
}

function computeNext() {
  const last = store.lastRealRun();
  const raw = computeNextRun(store.settings, last ? Date.parse(last.startedAt) : null, last?.status === "error");
  nextRunAt = raw === null || !store.topics.some((t) => t.enabled) ? null : Math.max(raw, loadedAt + 4000);
}

function tick() {
  computeNext();
  if (nextRunAt !== null && Date.now() >= nextRunAt && !running && !soonTimer) run("schedule");
}
setInterval(tick, 30_000);
setTimeout(tick, 4000);

let soonTimer: ReturnType<typeof setTimeout> | undefined;
function runSoon() {
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => {
    soonTimer = undefined;
    if (running) return runSoon();
    if (store.topics.some(t => t.enabled)) run("manual");
  }, 1500);
}

// ---------------------------------------------------------------- the API

function state() {
  computeNext();
  return {
    app: APP_ID,
    version: VERSION,
    web: true,
    sources: SOURCES,
    sourceGroups: SOURCE_GROUPS,
    links: { repo: REPO_URL, web: WEB_URL, download: DOWNLOAD_URL },
    compiled: false,
    settings: publicSettings(store.settings),
    autostart: false,
    nextRunAt,
    running: running !== null,
    lastRun: store.lastRun(),
    unread: Object.values(store.recs).filter((r) => !r.read).length,
    topics: store.topics.map((t) => ({ id: t.id, name: t.name, enabled: t.enabled })),
    jobs: webJobs(),
    browsers: {},
    notificationPermission: "Notification" in globalThis ? Notification.permission : "unsupported",
    aiReady: isAiReady(store.settings),
    aiPresets: AI_PRESETS,
    tags: store.allTags(),
  };
}

function feed(limit: number, offset: number, topicId?: number, unreadOnly = false) {
  const byRun = new Map<number, string[]>();
  for (const [uid, r] of Object.entries(store.recs)) {
    if (unreadOnly && r.read) continue;
    if (topicId && !r.topicIds.includes(topicId)) continue;
    if (!byRun.has(r.runId)) byRun.set(r.runId, []);
    byRun.get(r.runId)!.push(uid);
  }
  const runs = store.runs.filter((r) => byRun.has(r.id)).sort((a, b) => b.id - a.id);
  return {
    hasMore: runs.length > offset + limit,
    batches: runs.slice(offset, offset + limit).map((r: RunRow) => ({
      run: r,
      papers: dtos(
        byRun.get(r.id)!
          .map((uid) => store.papers[uid])
          .filter((p): p is Paper => !!p)
          .sort((a, b) => store.recs[b.uid].score - store.recs[a.uid].score)
          .map((paper) => ({ paper })),
      ),
    })),
  };
}

async function handle(path: string, opts: { method?: string; body?: unknown }): Promise<unknown> {
  const url = new URL(path, "https://app.invalid/");
  const p = url.pathname;
  const m = (opts.method ?? "GET").toUpperCase();
  const q = url.searchParams;
  const b = (opts.body && typeof opts.body === "object" ? opts.body : {}) as Record<string, unknown>;
  try {
    if (p === "/api/state") return state();
    if (m === "PUT" && p === "/api/settings") {
      const next = sanitizeWebSettings(b, store.settings);
      let warning = "";
      if (next.notify && !store.settings.notify && "Notification" in globalThis && Notification.permission !== "granted") {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          next.notify = false;
          warning = "浏览器没有允许通知";
        }
      }
      store.settings = next;
      store.save("settings");
      tick();
      return { ...state(), warning };
    }
    if (m === "GET" && p === "/api/topics") return store.topics.map(topicDto);
    if (m === "POST" && p === "/api/topics/import") {
      const { additions, skipped } = planImport(b, store.topics);
      store.importTopics(additions);
      return { added: additions.length, skipped };
    }
    if (m === "POST" && p === "/api/topics") {
      const t = store.createTopic(topicInput(b));
      if (t.enabled) runSoon();
      return topicDto(t);
    }
    const tm = p.match(/^\/api\/topics\/(\d+)$/);
    if (tm && m === "PUT") {
      const t = store.updateTopic(Number(tm[1]), topicInput(b));
      tick();
      if (!t) throw new HttpError(404, "主题不存在");
      return topicDto(t);
    }
    if (tm && m === "DELETE") {
      store.deleteTopic(Number(tm[1]));
      tick();
      return { ok: true };
    }
    if (m === "POST" && p === "/api/topics/preview") {
      const input = topicInput({ name: "preview", ...b });
      const days = Math.min(30, Math.max(1, Number(b.days) || 7));
      const { list, nFetched, notes, diagnostics } = await previewTopic(input, days, buildProfile());
      return { total: list.length, nFetched, notes, diagnostics, days, papers: dtos(list.slice(0, 40)) };
    }
    if (m === "POST" && p === "/api/query/check") {
      try {
        return { ok: true, interpreted: describe(parseQuery(String(b.query ?? ""))) };
      } catch (e) {
        return { ok: false, error: errMsg(e) };
      }
    }
    if (m === "GET" && p === "/api/search") {
      const params = searchParams(q);
      const r = await searchAll(params, buildProfile());
      return {
        papers: dtos(r.results.map((x) => ({ paper: x.paper, score: x.score, matched: x.matched, breakdown: x.breakdown }))),
        hasMore: r.hasMore,
        interpreted: r.interpreted,
        notes: r.notes,
        diagnostics: r.diagnostics,
      };
    }
    if (m === "POST" && p === "/api/lookup") {
      const paper = await lookupByIdentifier(String(b.query ?? ""));
      if (!paper) throw new HttpError(404, "未在预印本库中找到这篇文献，请核对 DOI 或 arXiv 编号");
      seen.set(paper.uid, paper);
      return { paper: dtos([{ paper }])[0] };
    }
    if (m === "GET" && p === "/api/insights") {
      const allPapers = new Map<string, Paper>(Object.entries(store.papers));
      return computeInsights({
        papers: [...allPapers.values()],
        recs: new Map(Object.entries(store.recs)),
        marks: new Map(Object.entries(store.marks)),
        topics: store.topics,
        profile: buildProfile(),
      });
    }
    if (m === "GET" && p === "/api/paper") {
      const uid = q.get("uid") ?? "";
      const paper = paperOf(uid);
      if (!paper) throw new HttpError(404, "文章不存在");
      const poolMap = new Map<string, Paper>(Object.entries(store.papers));
      for (const [k, v] of seen) if (!poolMap.has(k)) poolMap.set(k, v);
      const pool = [...poolMap.values()];
      const rec = store.recs[uid];
      let breakdown = undefined;
      if (rec) {
        const topic = rec.topicIds.map((id) => store.topics.find((t) => t.id === id)).find((t): t is Topic => !!t);
        try {
          const ast = topic ? parseQuery(topic.query) : null;
          breakdown = scorePaper(paper, ast, buildProfile()).breakdown;
        } catch { /* ignore */ }
      }
      const sim = similarPapers(paper, pool, 6);
      const keyTerms = extractKeyTerms(paper, pool, 5);
      return {
        paper: dtos([{ paper, breakdown }])[0],
        similar: sim.map((x) => ({ paper: dtos([{ paper: x.paper }])[0], similarity: x.similarity })),
        keyTerms,
        suggestedQuery: keyTerms.slice(0, 4).join(" "),
      };
    }
    if (m === "POST" && p === "/api/paper/enrich") {
      const uid = String(b.uid ?? "");
      const paper = paperOf(uid);
      if (!paper) throw new HttpError(404, "文章不存在");
      const existing = store.extras[uid]?.enrichment;
      if (existing && !b.force) return { enrichment: existing, cached: true };
      const enrichment = await enrichPaper(paper);
      store.saveEnrichment(paper, enrichment);
      return { enrichment, cached: false };
    }
    if (m === "POST" && p === "/api/ai/test") {
      return await testAiConfig(aiConfigForRequest(b, store.settings));
    }
    if (m === "POST" && p === "/api/ai/summarize") {
      const uid = String(b.uid ?? "");
      const paper = paperOf(uid);
      if (!paper) throw new HttpError(404, "文章不存在");
      const existing = store.extras[uid]?.aiSummary;
      if (existing && !b.force) return { summary: existing, cached: true };
      const summary = await summarizePaper(paper, store.settings);
      store.saveAiSummary(paper, summary);
      return { summary, cached: false };
    }
    if (m === "POST" && p === "/api/ai/query") {
      return await naturalQueryToBoolean(String(b.prompt ?? ""), store.settings);
    }
    if (m === "POST" && p === "/api/ai/batch") {
      const uids = Array.isArray(b.uids) ? [...new Set(b.uids.map(String))].slice(0, 25) : [];
      const papers = uids.map(paperOf).filter((x): x is Paper => !!x);
      return await synthesizeBatch(papers, store.settings);
    }
    if (m === "GET" && p === "/api/backup") return store.exportWorkspace();
    if (m === "POST" && p === "/api/backup/import") {
      const plan = planWorkspaceImport(b, store.topics);
      const r = store.importWorkspace(plan.additions, plan.library);
      tick();
      return { addedTopics: r.addedTopics, skippedTopics: plan.skipped, mergedPapers: r.mergedPapers };
    }
    if (m === "POST" && p === "/api/brief") {
      const days = Math.min(30, Math.max(1, Number(b.days) || 7));
      const unreadOnly = b.unreadOnly === true;
      const now = new Date();
      const since = new Date(now.getTime() - days * 86_400_000);
      const names = new Map(store.topics.map((t) => [t.id, t.name]));
      const entries = Object.entries(store.recs)
        .filter(([, r]) => (!unreadOnly || !r.read) && Date.parse(r.createdAt) >= since.getTime())
        .map(([uid, r]) => ({ uid, r, paper: store.papers[uid] }))
        .filter((x): x is { uid: string; r: (typeof store.recs)[string]; paper: Paper } => !!x.paper)
        .sort((a, b2) => b2.r.score - a.r.score);
      if (!entries.length) return { ok: true, n: 0, skipped: true, message: `最近 ${days} 天没有符合条件的推荐，未生成简报` };
      const items: BriefItem[] = entries.slice(0, 30).map(({ uid, r, paper }) => {
        const mk = store.marks[uid];
        return {
          paper,
          score: r.score,
          matched: r.matched,
          topics: r.topicIds.map((id) => names.get(id) ?? "").filter(Boolean),
          note: mk?.note || undefined,
          tags: mk?.tags?.length ? mk.tags : undefined,
        };
      });
      const html = briefHtml({
        dateLabel: briefDateLabel(now),
        sinceLabel: stampLocal(since),
        total: entries.length,
        distribution: sourceSummary(entries.map((e) => e.paper)),
        items,
      });
      const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
      return {
        ok: true,
        n: entries.length,
        skipped: false,
        url,
        filename: `简报 ${stampLocal(now)}.html`,
        message: `网页版简报已就绪：共 ${entries.length} 篇`,
      };
    }
    if (m === "GET" && p === "/api/feed") {
      return feed(Math.min(20, Number(q.get("limit")) || 6), Number(q.get("offset")) || 0, Number(q.get("topic")) || undefined, q.get("unread") === "1");
    }
    if (m === "POST" && p === "/api/run") {
      if (running) return { started: false, running: true };
      run(q.get("from") === "ui" ? "manual" : "schedule");
      return { started: true, running: true };
    }
    if (m === "POST" && p === "/api/schedule/toggle") {
      store.settings.scheduleEnabled = !store.settings.scheduleEnabled;
      store.save("settings");
      tick();
      return { scheduleEnabled: store.settings.scheduleEnabled };
    }
    if (m === "POST" && p === "/api/mark") {
      const paper = paperOf(String(b.uid ?? ""));
      if (!paper) throw new HttpError(404, "文章不存在");
      if (b.read === true && store.recs[paper.uid]) {
        store.recs[paper.uid].read = true;
        store.save("recs");
      }
      const patch: Partial<Mark> = {};
      if (typeof b.rating === "number") patch.rating = Math.max(-1, Math.min(1, Math.round(b.rating)));
      if (typeof b.starred === "boolean") patch.starred = b.starred;
      if (typeof b.note === "string") patch.note = sanitizeNote(b.note);
      if (Array.isArray(b.tags)) patch.tags = sanitizeTags(b.tags);
      if (typeof b.status === "string") patch.status = sanitizeStatus(b.status);
      return { ok: true, mark: Object.keys(patch).length ? store.setMark(paper, patch) : null, tags: store.allTags() };
    }
    if (m === "POST" && p === "/api/mark/batch") {
      const uids = Array.isArray(b.uids) ? [...new Set(b.uids.map(String))] : [];
      const papers = uids.map(paperOf).filter((x): x is Paper => !!x);
      if (!papers.length) throw new HttpError(400, "请先选择文章");
      const addTags = sanitizeTags(b.addTags);
      const removeSet = new Set(sanitizeTags(b.removeTags).map((t) => t.toLowerCase()));
      store.setMarks(papers, (paper) => {
        const cur = store.marks[paper.uid];
        const patch: Partial<Mark> = {};
        if (typeof b.starred === "boolean") patch.starred = b.starred;
        if (typeof b.status === "string") patch.status = sanitizeStatus(b.status);
        if (addTags.length || removeSet.size) {
          const kept = (cur?.tags ?? []).filter((t) => !removeSet.has(t.toLowerCase()));
          patch.tags = sanitizeTags([...kept, ...addTags]);
        }
        return patch;
      }, b.read === true);
      return { ok: true, updated: papers.length, tags: store.allTags() };
    }
    if (m === "POST" && p === "/api/feed/read") {
      if (b.runId !== undefined && (!Number.isSafeInteger(b.runId) || Number(b.runId) <= 0)) {
        throw new HttpError(400, "推荐批次无效");
      }
      for (const r of Object.values(store.recs)) if (!b.runId || r.runId === Number(b.runId)) r.read = true;
      store.save("recs");
      return { ok: true };
    }
    if (m === "GET" && p === "/api/saved") {
      const uids = Object.entries(store.marks)
        .filter(([, mk]) => mk.starred || !!mk.rating || !!mk.note?.trim() || !!(mk.tags?.length) || !!mk.status)
        .sort((x, y) => y[1].updatedAt.localeCompare(x[1].updatedAt))
        .map(([uid]) => uid);
      return { papers: dtos(uids.map(paperOf).filter((x): x is Paper => !!x).map((paper) => ({ paper }))), tags: store.allTags() };
    }
    if (m === "POST" && p === "/api/export") {
      const papers = exportIds(b.uids, uid => !!paperOf(uid)).map(uid => paperOf(uid)!);
      const mode = (["merged", "separate", "digest"].includes(String(b.mode)) ? b.mode : "merged") as ExportMode;
      const title = typeof b.title === "string" && b.title.trim() ? b.title.trim() : `文献合集（${papers.length}篇）`;
      return startWebExport(papers, mode, title, (uid) => store.recs[uid]?.matched);
    }
    const jm = p.match(/^\/api\/jobs\/([\w-]+)/);
    if (jm) return getWebJob(jm[1]) ?? Promise.reject(new HttpError(404, "任务不存在"));
    if (p === "/api/exports") return [];
    if (m === "POST" && p === "/api/open") {
      if (b.kind === "url" && /^https?:\/\//.test(String(b.target))) globalThis.open(String(b.target), "_blank", "noopener");
      return { ok: true };
    }
    if (m === "POST" && p === "/api/notify-test") {
      if (!("Notification" in globalThis)) return { ok: false };
      if (Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") return { ok: false };
      const prev = store.settings.notify;
      store.settings.notify = true;
      const ok = notify("预印本雷达：测试通知", "页面开着时，自动推荐有新文章会这样提醒你。");
      store.settings.notify = prev;
      return { ok };
    }
    return {};
  } catch (e) {
    if (e instanceof QueryError) throw new HttpError(400, e.message);
    throw e;
  }
}

/** Answer like a server: a fresh copy every time, never live objects from the store (the UI compares snapshots). */
async function request(path: string, opts: { method?: string; body?: unknown } = {}): Promise<unknown> {
  return structuredClone(await handle(path, opts));
}

(globalThis as unknown as { radarWeb: unknown }).radarWeb = { request };
