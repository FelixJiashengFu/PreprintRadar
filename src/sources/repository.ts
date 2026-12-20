/**
 * Repositories that register DOIs with DataCite rather than Crossref. Knowledge Commons Works (the MLA's
 * repository, works.hcommons.org) is where literature, history, philosophy and the other humanities post
 * preprints and papers: few of them use the preprint servers on Crossref. Its DataCite records carry
 * abstracts and subject headings ("Literature--Philosophy"). It also holds datasets, images and
 * recordings; only texts are kept.
 */
import { fetchJson } from "../http.ts";
import type { QNode } from "../query.ts";
import { squash } from "../text.ts";
import type { Paper, RepoSource, Source } from "../types.ts";
import { dataciteFields, toDatacite } from "./datacite.ts";
import { validDate, webUrl, within } from "./metadata.ts";

// deno-lint-ignore no-explicit-any
type X = any;

const API = "https://api.datacite.org/dois";
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

interface Repo {
  prefix: string;
  landing: (doi: string) => string;
}

export const REPOS: Record<RepoSource, Repo> = {
  kcworks: { prefix: "10.17613", landing: (doi) => `https://works.hcommons.org/doi/${doi}` },
};

export const isRepoSource = (s: Source): s is RepoSource => s in REPOS;

/** DataCite's resourceTypeGeneral values that are texts someone could read as a paper. */
export const TEXT_TYPES = new Set([
  "Preprint",
  "JournalArticle",
  "Text",
  "BookChapter",
  "Book",
  "ConferencePaper",
  "ConferenceProceeding",
  "Report",
  "Dissertation",
  "Journal",
  "Standard",
]);

// Filter before pagination: otherwise syllabi and datasets can consume the whole first page.
const TEXT_FILTER = `types.resourceTypeGeneral:(${[...TEXT_TYPES].join(" OR ")})`;

export function repoToPaper(source: RepoSource, d: X): Paper | null {
  const a = d?.attributes ?? {};
  const doi = String(a.doi ?? d?.id ?? "").toLowerCase();
  const repo = REPOS[source];
  if (!doi.startsWith(`${repo.prefix}/`) || /[\s?#]/.test(doi)) return null;
  if (!TEXT_TYPES.has(String(a.types?.resourceTypeGeneral ?? ""))) return null;
  const title = squash(String(a.titles?.[0]?.title ?? ""));
  const when = validDate(a.created) ?? validDate(a.registered);
  if (!title || !when) return null;
  const extId = doi.slice(repo.prefix.length + 1);
  const { authors, abstract, subjects } = dataciteFields(a);
  const landing = webUrl(a.url) ?? repo.landing(doi);
  return {
    uid: `${source}:${extId}`,
    source,
    extId,
    version: Number(a.version) || 1,
    title,
    authors,
    abstract,
    published: when,
    updated: validDate(a.updated) ?? when,
    categories: subjects.map((s) => squash(s.subject)).filter(Boolean).slice(0, 6),
    doi,
    url: landing,
    pdfUrl: landing,
    license: webUrl(a.rightsList?.[0]?.rightsUri),
  };
}

/** Match both title and author list so unrelated papers called "Introduction" are never merged. */
function dedupe(papers: Paper[]): Paper[] {
  const byTitle = new Map<string, Paper>();
  for (const p of papers) {
    const title = p.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const key = p.authors.length && title ? JSON.stringify([title, p.authors.map((a) => a.toLowerCase())]) : p.uid;
    const old = byTitle.get(key);
    if (!old || Date.parse(p.published) > Date.parse(old.published)) byTitle.set(key, p);
  }
  return [...byTitle.values()];
}

async function page(source: RepoSource, q: string | null, n: number, size: number, sort: "date" | "relevance", signal?: AbortSignal) {
  const params = new URLSearchParams({ prefix: REPOS[source].prefix, "page[size]": String(size), "page[number]": String(n + 1) });
  params.set("query", q ? `${q} AND ${TEXT_FILTER}` : TEXT_FILTER);
  if (sort === "date") params.set("sort", "-created");
  const j: X = await fetchJson(`${API}?${params}`, { timeoutMs: 30_000, signal });
  if (!Array.isArray(j?.data)) throw new Error("DataCite 返回了无法解析的数据");
  const data: X[] = j.data;
  return {
    total: Number(j?.meta?.total) || 0,
    count: data.length,
    papers: data.map((d) => repoToPaper(source, d)).filter((p): p is Paper => p !== null),
  };
}

/** Everything the repository registered since `since`, texts only, capped like the big Crossref servers. */
export async function repoWindow(
  source: RepoSource,
  since: Date,
  opts: { cap?: number; until?: Date; signal?: AbortSignal } = {},
): Promise<{ papers: Paper[]; truncated: boolean }> {
  const cap = opts.cap ?? 6000, size = Math.min(1000, cap), out: Paper[] = [];
  const until = opts.until ?? new Date();
  if (until < since || cap <= 0) return { papers: [], truncated: cap <= 0 };
  let truncated = false;
  for (let n = 0; ; n++) {
    const r = await page(source, `created:[${isoDay(since)} TO ${isoDay(until)}]`, n, size, "date", opts.signal);
    out.push(...r.papers.slice(0, cap - n * size));
    truncated = r.total > cap;
    if (r.count < size || (n + 1) * size >= Math.min(r.total, cap)) break;
  }
  return { papers: dedupe(out.filter((p) => within(p.published, since, until))), truncated };
}

/** Keyword search through DataCite's query string; the local evaluator still decides what matches. */
export async function repoSearch(
  source: RepoSource,
  ast: QNode | null,
  opts: { from?: Date; rows?: number; offset?: number; sort?: "relevance" | "date"; author?: boolean; signal?: AbortSignal } = {},
): Promise<{ total: number; papers: Paper[] }> {
  const parts: string[] = [];
  const q = toDatacite(ast);
  if (q) parts.push(`(${q})`);
  if (opts.from) parts.push(`created:[${isoDay(opts.from)} TO *]`);
  if (!parts.length) return { total: 0, papers: [] };
  const rows = opts.rows ?? 25;
  const r = await page(source, parts.join(" AND "), Math.floor((opts.offset ?? 0) / rows), rows, opts.sort ?? "relevance", opts.signal);
  return { total: r.total, papers: dedupe(r.papers.filter((p) => within(p.published, opts.from))) };
}
