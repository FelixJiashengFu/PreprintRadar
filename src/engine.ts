/**
 * Fetching, matching and scoring — shared by the desktop app and the web version. Storage stays with
 * the caller (SQLite on the desktop, localStorage in the browser); so does the arXiv provider.
 */
import {
  describe,
  detectDirectIdentifier,
  evaluate,
  makeDoc,
  normalizeText,
  parseQuery,
  type QNode,
  QueryError,
  toCrossref,
  withField,
} from "./query.ts";
import { type Profile, type ScoreBreakdown, scorePaper } from "./rank.ts";
import { fetchJson } from "./http.ts";
import { crossrefSearch, type CrossrefSource, crossrefToPaper, crossrefWindow, DEFS } from "./sources/crossref.ts";
import { repoToPaper } from "./sources/repository.ts";
import type { ArxivProvider } from "./sources/provider.ts";
import { sourceInfo, sourceName } from "./sources/registry.ts";
import { surname } from "./text.ts";
import type { AlternateSource, Paper, Source, Topic } from "./types.ts";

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
  breakdown?: ScoreBreakdown;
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

const titleFingerprint = (title: string) =>
  normalizeText(title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const surnameSet = (authors: string[]) =>
  new Set(authors.map((a) => normalizeText(surname(a)).replace(/[^\p{L}\p{N}]+/gu, "")).filter((s) => s.length >= 2));

function sharesAuthors(a: Paper, b: Paper): boolean {
  const sa = surnameSet(a.authors);
  const sb = surnameSet(b.authors);
  if (!sa.size || !sb.size) return titleFingerprint(a.title).length >= 40;
  let shared = 0;
  for (const s of sa) if (sb.has(s)) shared++;
  return shared >= Math.min(2, sa.size, sb.size);
}

function paperQuality(p: Paper): number {
  let q = 0;
  if (sourceInfo(p.source).pdf === "direct") q += 40;
  if (p.source === "arxiv") q += 15;
  if (p.abstract.length > 80) q += 20;
  q += Math.min(10, p.authors.length);
  q += Math.min(5, p.version);
  return q;
}

function mergeTwoPapers(primary: Paper, alt: Paper): Paper {
  const seen = new Set<string>([primary.uid, ...(primary.alsoOn ?? []).map((x) => x.uid)]);
  const alsoOn: AlternateSource[] = [...(primary.alsoOn ?? [])];
  const pushAlt = (x: AlternateSource) => {
    if (!seen.has(x.uid)) {
      seen.add(x.uid);
      alsoOn.push(x);
    }
  };
  pushAlt({ source: alt.source, uid: alt.uid, extId: alt.extId, url: alt.url, pdfUrl: alt.pdfUrl, doi: alt.doi });
  for (const x of alt.alsoOn ?? []) pushAlt(x);
  const categories = [...new Set([...primary.categories, ...alt.categories])];
  const abstract = primary.abstract.length >= alt.abstract.length ? primary.abstract : alt.abstract;
  const pdfUrl = sourceInfo(primary.source).pdf === "browser" && sourceInfo(alt.source).pdf === "direct" && alt.pdfUrl
    ? alt.pdfUrl
    : primary.pdfUrl;
  return {
    ...primary,
    abstract,
    categories,
    pdfUrl,
    doi: primary.doi ?? alt.doi,
    journalRef: primary.journalRef ?? alt.journalRef,
    comment: primary.comment ?? alt.comment,
    alsoOn: alsoOn.length ? alsoOn : undefined,
  };
}

/**
 * Fold duplicates of the same preprint posted on multiple servers (e.g., arXiv + ChemRxiv/bioRxiv),
 * keeping the richer/direct-PDF primary record and recording the mirrors in `alsoOn`.
 */
export function foldCrossSourceDuplicates<T extends { paper: Paper; score?: number; matched?: string[]; topicIds?: number[] }>(
  items: T[],
): T[] {
  if (items.length <= 1) return items;
  const byDoi = new Map<string, number>();
  const byTitle = new Map<string, number[]>();
  const out: T[] = [];
  for (const item of items) {
    const p = item.paper;
    const doi = p.doi?.toLowerCase().trim() ?? "";
    const fp = titleFingerprint(p.title);
    let matchIdx = doi ? (byDoi.get(doi) ?? -1) : -1;
    if (matchIdx < 0 && fp.length >= 24) {
      for (const idx of byTitle.get(fp) ?? []) {
        const cur = out[idx].paper;
        if (cur.source === p.source && cur.uid !== p.uid) continue;
        const dt = Math.abs(Date.parse(cur.published) - Date.parse(p.published));
        if (Number.isFinite(dt) && dt > 366 * 86_400_000) continue;
        if (sharesAuthors(cur, p)) {
          matchIdx = idx;
          break;
        }
      }
    }
    if (matchIdx < 0) {
      const idx = out.length;
      out.push(item);
      if (doi) byDoi.set(doi, idx);
      if (fp.length >= 24) {
        const list = byTitle.get(fp) ?? [];
        list.push(idx);
        byTitle.set(fp, list);
      }
    } else {
      const existing = out[matchIdx];
      if (existing.paper.uid === p.uid) continue;
      const pickIncoming = paperQuality(p) > paperQuality(existing.paper) ||
        (paperQuality(p) === paperQuality(existing.paper) && newestFirst(p, existing.paper) < 0);
      const mergedPaper = pickIncoming ? mergeTwoPapers(p, existing.paper) : mergeTwoPapers(existing.paper, p);
      const merged: T = {
        ...existing,
        paper: mergedPaper,
        ...(typeof existing.score === "number" && typeof item.score === "number"
          ? { score: Math.max(existing.score, item.score) }
          : {}),
        ...(existing.matched || item.matched
          ? { matched: [...new Set([...(existing.matched ?? []), ...(item.matched ?? [])])] }
          : {}),
        ...(existing.topicIds || item.topicIds
          ? { topicIds: [...new Set([...(existing.topicIds ?? []), ...(item.topicIds ?? [])])] }
          : {}),
      };
      out[matchIdx] = merged;
      if (doi) byDoi.set(doi, matchIdx);
    }
  }
  return out;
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
  // Run distinct non-arXiv sources concurrently; http.ts serializes per host while different hosts overlap.
  const nonArxivSources = [...diagnostics.entries()].filter(([s]) => s !== "arxiv") as [CrossrefSource, SourceDiagnostic][];
  const nonArxivTask = Promise.all(
    nonArxivSources.map(async ([s, d]) => {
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
    }),
  );

  // Fetch arXiv per topic in parallel with Crossref/DataCite (arXiv's own Gate still enforces ≤1 req / 3s).
  const arxivPools = new Map<Topic, Paper[]>();
  const arxivTask = (async () => {
    let arxivSucceeded = false;
    for (const [t, ast] of queries) {
      if (!t.sources.includes("arxiv")) continue;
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
        arxivPools.set(t, uniquePapers(ax));
      } catch (e) {
        d.status = arxivSucceeded ? "limited" : "error";
        notes.push(`arXiv（${t.name}）获取失败：${errMsg(e)}`);
      }
      d.elapsedMs += Date.now() - started;
    }
  })();

  await Promise.all([nonArxivTask, arxivTask]);

  for (const [t, ast] of queries) {
    const pool: Paper[] = [];
    if (ast) { for (const s of t.sources) if (s !== "arxiv") pool.push(...(pools.get(s) ?? [])); }
    if (t.sources.includes("arxiv")) pool.push(...(arxivPools.get(t) ?? []));
    for (const p of pool) {
      if (ast && !evaluate(ast, makeDoc(p))) continue;
      const s = scorePaper(p, ast, profile, until.getTime());
      const c = candidates.get(p.uid);
      if (!c) {
        candidates.set(p.uid, { paper: p, topicIds: [t.id], score: s.score, matched: s.matched, breakdown: s.breakdown });
        diagnostics.get(p.source)!.matched++;
      } else {
        if (p.version > c.paper.version) c.paper = p;
        if (!c.topicIds.includes(t.id)) c.topicIds.push(t.id);
        if (s.score > c.score) {
          c.score = s.score;
          c.breakdown = s.breakdown;
        }
        c.matched = [...new Set([...c.matched, ...s.matched])];
      }
    }
  }
  const folded = foldCrossSourceDuplicates([...candidates.values()]);
  const dedupedCandidates = new Map(folded.map((c) => [c.paper.uid, c]));
  const report = [...diagnostics.values()];
  return { candidates: dedupedCandidates, diagnostics: report, nFetched: report.reduce((sum, d) => sum + d.scanned, 0) };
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
  /** Optional arXiv category scope when searching arXiv */
  arxivCats?: string[];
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
      const r = await arxiv.search(query, {
        from,
        cats: params.arxivCats,
        page: params.page,
        size: PAGE,
        sort: params.sort,
        signal,
      });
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
  const results = foldCrossSourceDuplicates(pages.flatMap((p) => p.results));
  results.sort((a, b) => (params.sort === "relevance" ? b.score - a.score : 0) || newestFirst(a.paper, b.paper));
  return {
    results,
    hasMore: pages.some((p) => p.more),
    interpreted: describe(query),
    notes: pages.map((p) => p.note).filter(Boolean),
    diagnostics: pages.map((p) => p.d),
  };
}

/** Resolve a direct DOI, arXiv ID, or preprint URL into a single Paper across Crossref/DataCite/arXiv. */
export async function lookupByIdentifier(raw: string, signal?: AbortSignal): Promise<Paper | null> {
  const id = detectDirectIdentifier(raw);
  if (!id) throw new QueryError("未识别为有效的 DOI 或 arXiv 编号");
  if (id.kind === "arxiv") {
    if (!arxiv?.lookup) throw new Error("arXiv 直达查询暂不可用");
    return await arxiv.lookup(id.id, signal);
  }
  // Try Crossref first for known preprint servers (or generic Crossref posted-content / article)
  try {
    // deno-lint-ignore no-explicit-any
    const j: any = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(id.id)}`, { timeoutMs: 20_000, signal, retries: 1 });
    const it = j?.message;
    if (it) {
      for (const src of Object.keys(DEFS) as (keyof typeof DEFS)[]) {
        const mapped = crossrefToPaper(src, it);
        if (mapped) return mapped;
      }
    }
  } catch { /* fall through to DataCite */ }
  try {
    // deno-lint-ignore no-explicit-any
    const j: any = await fetchJson(`https://api.datacite.org/dois/${encodeURIComponent(id.id)}`, { timeoutMs: 20_000, signal, retries: 1 });
    if (j?.data) {
      const kc = repoToPaper("kcworks", j.data);
      if (kc) return kc;
    }
  } catch { /* not found */ }
  return null;
}
