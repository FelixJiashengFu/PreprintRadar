/**
 * Fetching, matching and scoring — shared by the desktop app and the web version. Storage stays with
 * the caller (SQLite on the desktop, localStorage in the browser); so does the arXiv provider.
 */
import { describe, evaluate, makeDoc, parseQuery, type QNode, QueryError, toCrossref, withField } from "./query.ts";
import { type Profile, scorePaper } from "./rank.ts";
import { crossrefSearch, type CrossrefSource, crossrefWindow } from "./sources/crossref.ts";
import type { ArxivProvider } from "./sources/provider.ts";
import { sourceInfo, sourceName } from "./sources/registry.ts";
import type { Paper, Source, Topic } from "./types.ts";

/** Message plus the underlying cause ("fetch failed" alone says nothing about DNS vs. TLS vs. proxy). */
export const errMsg = (e: unknown): string =>
  e instanceof Error ? (e.cause && e.cause !== e ? `${e.message}（${errMsg(e.cause)}）` : e.message) : String(e);

let arxiv: ArxivProvider | null = null;
export const useArxivProvider = (p: ArxivProvider) => void (arxiv = p);

export interface Candidate {
  paper: Paper;
  topicIds: number[];
  score: number;
  matched: string[];
}

export interface SourceDiagnostic {
  source: Source;
  status: "ok" | "limited" | "error";
  scanned: number;
  matched: number;
  elapsedMs: number;
}

function diagnostic(source: Source): SourceDiagnostic {
  return { source, status: "ok", scanned: 0, matched: 0, elapsedMs: 0 };
}

function uniquePapers(papers: Paper[]) {
  const unique = new Map<string, Paper>();
  for (const p of papers) {
    const old = unique.get(p.uid);
    if (!old || p.version > old.version || (p.version === old.version && newestFirst(p, old) < 0)) unique.set(p.uid, p);
  }
  return [...unique.values()];
}

/** A successful empty source is different from an outage, even if another source failed. */
export function runStatus(diagnostics: SourceDiagnostic[], notes: string[]) {
  if (!diagnostics.some((d) => d.status !== "error")) return "error";
  return notes.length ? "partial" : "ok";
}

/** Fetch each shared pool once, even when many topics use it. */
export async function gatherCandidates(
  topics: Topic[],
  since: Date,
  until: Date,
  profile: Profile | null,
  notes: string[],
  opts: { fresh?: boolean } = {},
) {
  const candidates = new Map<string, Candidate>();
  const diagnostics = new Map<Source, SourceDiagnostic>();
  const pools = new Map<CrossrefSource, Paper[]>();
  const queries = new Map<Topic, QNode | null>();
  for (const t of topics) {
    try {
      const ast = parseQuery(t.query);
      queries.set(t, ast);
      for (const s of t.sources) {
        if (!ast && s !== "arxiv") continue;
        if (!diagnostics.has(s)) diagnostics.set(s, diagnostic(s));
      }
    } catch (e) {
      notes.push(`主题「${t.name}」的关键词有误：${errMsg(e)}`);
    }
  }
  for (const [s, d] of diagnostics) {
    if (s === "arxiv") continue;
    const started = Date.now();
    try {
      const { papers, truncated } = await crossrefWindow(s, since, {
        until,
        maxAgeMs: opts.fresh ? 60_000 : undefined,
      });
      pools.set(s, papers);
      d.scanned = papers.length;
      if (truncated) {
        d.status = "limited";
        notes.push(`${sourceName(s)} 这段时间的新文章太多，只检查了最新的一部分`);
      }
    } catch (e) {
      d.status = "error";
      notes.push(`${sourceName(s)} 获取失败：${errMsg(e)}`);
    }
    d.elapsedMs = Date.now() - started;
  }

  let arxivSucceeded = false;
  for (const [t, ast] of queries) {
    const pool: Paper[] = [];
    if (ast) { for (const s of t.sources) if (s !== "arxiv") pool.push(...(pools.get(s) ?? [])); }
    if (t.sources.includes("arxiv")) {
      const d = diagnostics.get("arxiv")!;
      const started = Date.now();
      try {
        if (!arxiv) throw new Error("arXiv 服务尚未初始化");
        const ax = await arxiv.window(ast, t.arxivCats, since, until, 300);
        arxivSucceeded = true;
        if (d.status === "error") d.status = "limited";
        if (ax.length >= 300) {
          d.status = "limited";
          notes.push(`arXiv（${t.name}）已达到 300 篇扫描上限`);
        }
        d.scanned += ax.length;
        pool.push(...uniquePapers(ax));
      } catch (e) {
        d.status = arxivSucceeded ? "limited" : "error";
        notes.push(`arXiv（${t.name}）获取失败：${errMsg(e)}`);
      }
      d.elapsedMs += Date.now() - started;
    }
    for (const p of pool) {
      if (ast && !evaluate(ast, makeDoc(p))) continue;
      const s = scorePaper(p, ast, profile, until.getTime());
      const c = candidates.get(p.uid);
      if (!c) {
        candidates.set(p.uid, { paper: p, topicIds: [t.id], score: s.score, matched: s.matched });
        diagnostics.get(p.source)!.matched++;
      } else {
        if (p.version > c.paper.version) c.paper = p;
        if (!c.topicIds.includes(t.id)) c.topicIds.push(t.id);
        c.score = Math.max(c.score, s.score);
        c.matched = [...new Set([...c.matched, ...s.matched])];
      }
    }
  }
  const report = [...diagnostics.values()];
  return { candidates, diagnostics: report, nFetched: report.reduce((sum, d) => sum + d.scanned, 0) };
}

/** Round robin for the first two picks. A shared hit counts towards each topic it covers. */
export function pickFair(cands: Candidate[], topics: Topic[], max: number): Candidate[] {
  const sorted = [...cands].sort((a, b) => b.score - a.score || newestFirst(a.paper, b.paper));
  const chosen = new Set<Candidate>();
  const counts = new Map<number, number>();
  for (let round = 1; round <= 2 && chosen.size < max; round++) {
    for (const t of topics) {
      if (chosen.size >= max) break;
      if ((counts.get(t.id) ?? 0) >= round) continue;
      const next = sorted.find((c) => !chosen.has(c) && c.topicIds.includes(t.id));
      if (!next) continue;
      chosen.add(next);
      for (const id of next.topicIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  for (const c of sorted) {
    if (chosen.size >= max) break;
    chosen.add(c);
  }
  return sorted.filter((c) => chosen.has(c));
}

/** Try a topic definition on the last `days` days without saving anything. */
export async function previewTopic(
  t: Omit<Topic, "id" | "createdAt" | "updatedAt">,
  days: number,
  profile: Profile | null,
) {
  const now = new Date();
  const notes: string[] = [];
  const topic: Topic = { ...t, id: -1, createdAt: "", updatedAt: "" };
  const since = new Date(now.getTime() - days * 86_400_000);
  const { candidates, nFetched, diagnostics } = await gatherCandidates([topic], since, now, profile, notes);
  return { list: [...candidates.values()].sort((a, b) => b.score - a.score), nFetched, notes, diagnostics };
}

// ---------------------------------------------------------------- interactive search

export interface SearchParams {
  q: string;
  sources: Source[];
  /** null = any date */
  days: number | null;
  field: "all" | "ti" | "au";
  sort: "date" | "relevance";
  page: number;
}

const PAGE = 20;
const SCAN_LIMIT = 2500;
const DEADLINE_MS = 30_000;

const newestFirst = (a: Paper, b: Paper) => Date.parse(b.updated) - Date.parse(a.updated) || a.uid.localeCompare(b.uid);

function ranked(papers: Paper[], query: QNode, profile: Profile | null, sort: SearchParams["sort"], now: number) {
  const results = uniquePapers(papers).filter((p) => evaluate(query, makeDoc(p)))
    .map((paper) => ({ paper, ...scorePaper(paper, query, profile, now) }));
  return results.sort((a, b) => (sort === "relevance" ? b.score - a.score : 0) || newestFirst(a.paper, b.paper));
}

export async function searchAll(params: SearchParams, profile: Profile | null, opts: { deadlineMs?: number } = {}) {
  const ast = parseQuery(params.q);
  if (!ast) throw new QueryError("请输入关键词");
  const query = params.field === "all" ? ast : withField(ast, params.field);
  const now = Date.now();
  const from = params.days ? new Date(now - params.days * 86_400_000) : undefined;

  async function fetchPage(s: Source, signal: AbortSignal) {
    if (s === "arxiv") {
      if (!arxiv) throw new Error("arXiv 服务尚未初始化");
      const r = await arxiv.search(query, { from, page: params.page, size: PAGE, sort: params.sort, signal });
      return { ...r, size: PAGE, local: false, truncated: false };
    }
    if (from && params.field !== "au" && sourceInfo(s).perDay * params.days! <= SCAN_LIMIT) {
      const r = await crossrefWindow(s, from, { signal, until: new Date(now) });
      return { ...r, total: r.papers.length, size: PAGE, local: true };
    }
    const rows = 60;
    const r = await crossrefSearch(s, toCrossref(query), {
      from,
      rows,
      offset: params.page * rows,
      sort: "relevance",
      author: params.field === "au",
      signal,
    }, query);
    return { ...r, size: rows, local: false, truncated: false };
  }

  // Results are isolated per provider. A late response cannot mutate another provider's result.
  async function one(s: Source, index: number) {
    const d = diagnostic(s);
    const started = Date.now();
    const controller = new AbortController();
    // Crossref serializes requests. Give large source selections room for the mandatory gaps.
    const budget = opts.deadlineMs ?? DEADLINE_MS + Math.max(0, index - 4) * 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`响应超时（${budget / 1000} 秒）`);
        reject(error);
        controller.abort(error);
      }, budget);
    });
    try {
      const r = await Promise.race([fetchPage(s, controller.signal), late]);
      d.scanned = r.papers.length;
      const all = ranked(r.papers, query, profile, params.sort, now);
      d.matched = all.length;
      if (r.truncated) d.status = "limited";
      const end = (params.page + 1) * r.size;
      return {
        d,
        results: r.local ? all.slice(end - r.size, end) : all,
        more: end < (r.local ? all.length : r.total),
        note: r.truncated ? `${sourceName(s)} 扫描达到上限，请尝试缩短时间范围` : "",
      };
    } catch (e) {
      d.status = "error";
      return { d, results: [], more: false, note: `${sourceName(s)} 检索失败：${errMsg(e)}` };
    } finally {
      clearTimeout(timer);
      d.elapsedMs = Date.now() - started;
    }
  }
  const pages = await Promise.all([...new Set(params.sources)].map(one));
  const results = pages.flatMap((p) => p.results);
  results.sort((a, b) => (params.sort === "relevance" ? b.score - a.score : 0) || newestFirst(a.paper, b.paper));
  return {
    results,
    hasMore: pages.some((p) => p.more),
    interpreted: describe(query),
    notes: pages.map((p) => p.note).filter(Boolean),
    diagnostics: pages.map((p) => p.d),
  };
}
