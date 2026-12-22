/**
 * Sources registered with Crossref share one REST client and differ in DOI prefix, DOI shape and
 * where the PDF lives. Repositories registered with DataCite are delegated to repository.ts.
 *
 * ChemRxiv moved to Wiley's platform in 2026 (old API gone, site behind a Cloudflare challenge);
 * bioRxiv/medRxiv moved from DOI prefix 10.1101 to 10.64898 the same year.
 */
import { fetchJson, waitFor } from "../http.ts";
import type { QNode } from "../query.ts";
import { htmlishToText, squash } from "../text.ts";
import type { Paper, RepoSource, Source } from "../types.ts";
import { isRepoSource, repoSearch, repoWindow } from "./repository.ts";
import { validDate, webUrl, within } from "./metadata.ts";

// deno-lint-ignore no-explicit-any
type X = any;
/** Every source but arXiv: Crossref servers, plus the DataCite repositories that crossrefWindow/crossrefSearch hand on. */
export type CrossrefSource = Exclude<Source, "arxiv">;
type CrossrefOnly = Exclude<CrossrefSource, RepoSource>;

const API = "https://api.crossref.org/works";
const SELECT = "DOI,title,author,abstract,created,posted,URL,link,resource,license,subject,group-title";
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

interface Ident {
  base: string;
  version: number;
}

interface Def {
  prefixes: string[];
  /** which records under a shared prefix belong to this source */
  accept?: (doi: string) => boolean;
  ident: (doi: string) => Ident | null;
  pdf: (doi: string, id: Ident, links: string[], landing: string) => string;
  /** Crossref's group-title is a subject area for this source (not e.g. "In Review") */
  groupIsSubject?: boolean;
}

const byRe = (re: RegExp) => (doi: string): Ident | null => {
  const m = doi.match(re);
  return m ? { base: m[1].toLowerCase(), version: Number(m[2] ?? 1) } : null;
};
const linkWith = (links: string[], re: RegExp) => links.find((u) => re.test(u));

/** The Center for Open Science's servers: 10.31235/osf.io/ur5y3_v1 (versioned since 2025) or 10.31235/osf.io/ur5y3. */
export const parseOsfDoi = byRe(/osf\.io\/([a-z0-9]+)(?:_v(\d+))?$/i);
const osfServer = (prefix: string): Def => ({
  prefixes: [prefix],
  accept: (doi) => /\/osf\.io\//i.test(doi),
  ident: parseOsfDoi,
  pdf: (_doi, id) => `https://osf.io/${id.base}/download`,
});
/** The landing page, for servers whose PDF only opens in a browser. */
const landingOnly = (_doi: string, _id: Ident, links: string[], landing: string) => linkWith(links, /\.pdf($|\?)|\/download/i) ?? landing;

/**
 * 10.26434/chemrxiv.15010776/v1   (2026–, Wiley)
 * 10.26434/chemrxiv-2023-ab12c-v2  (2021–2026, Cambridge Open Engage)
 * 10.26434/chemrxiv.12345678.v1   (–2021, Figshare)
 */
export function parseChemrxivDoi(doi: string): Ident | null {
  const m = doi.toLowerCase().match(/^10\.26434\/chemrxiv[.-]?(.+?)(?:[/.-]v(\d+))?$/);
  return m ? { base: m[1], version: Number(m[2] ?? 1) } : null;
}

/** bioRxiv and medRxiv share a prefix; medRxiv numbers have 8 digits, bioRxiv 6 (checked against Crossref's institution field) */
export const isMedrxivDoi = (doi: string) => /\.\d{8}$/.test(doi);
const rxivIdent = byRe(/^10\.(?:64898|1101)\/(.+)$/i);

export const DEFS: Record<CrossrefOnly, Def> = {
  chemrxiv: {
    prefixes: ["10.26434"],
    ident: parseChemrxivDoi,
    pdf: (doi, _id, links) => linkWith(links, /\/doi\/pdf\//) ?? `https://chemrxiv.org/doi/pdf/${doi}`,
  },
  biorxiv: {
    prefixes: ["10.64898", "10.1101"],
    accept: (doi) => !isMedrxivDoi(doi),
    ident: rxivIdent,
    pdf: (doi) => `https://www.biorxiv.org/content/${doi}.full.pdf`,
    groupIsSubject: true,
  },
  medrxiv: {
    prefixes: ["10.64898", "10.1101"],
    accept: isMedrxivDoi,
    ident: rxivIdent,
    pdf: (doi) => `https://www.medrxiv.org/content/${doi}.full.pdf`,
    groupIsSubject: true,
  },
  researchsquare: {
    prefixes: ["10.21203"],
    ident: byRe(/rs\.3\.(rs-\d+)\/v(\d+)$/i),
    pdf: (_doi, id) => `https://www.researchsquare.com/article/${id.base}/v${id.version}.pdf`,
  },
  preprints: {
    prefixes: ["10.20944"],
    ident: byRe(/preprints(\d{6}\.\d+)\.v(\d+)$/i),
    pdf: (_doi, id) => `https://www.preprints.org/manuscript/${id.base}/v${id.version}/download`,
    groupIsSubject: true,
  },
  beilstein: {
    prefixes: ["10.3762"],
    accept: (doi) => /\/bxiv\./i.test(doi),
    ident: byRe(/bxiv\.(\d{4}\.\d+)\.v(\d+)$/i),
    pdf: (_doi, id, links) =>
      linkWith(links, /\/download\/pdf\//) ??
        `https://www.beilstein-archives.org/xiv/download/pdf/${id.base.replace(".", "")}-pdf`,
  },
  ssrn: {
    prefixes: ["10.2139"],
    ident: byRe(/ssrn\.(\d+)$/i),
    pdf: (_doi, id) => `https://papers.ssrn.com/sol3/papers.cfm?abstract_id=${id.base}`,
  },
  eartharxiv: {
    prefixes: ["10.31223"],
    ident: byRe(/^10\.31223\/([\w.-]+)$/i),
    pdf: (_doi, _id, links, landing) => linkWith(links, /\/download\//) ?? landing,
    groupIsSubject: true,
  },
  essoar: {
    prefixes: ["10.22541"],
    accept: (doi) => /\/essoar\./i.test(doi),
    ident: byRe(/essoar\.([\w.]+?)(?:\/v(\d+))?$/i),
    pdf: (doi) => `https://essopenarchive.org/doi/pdf/${doi}`,
  },
  authorea: {
    prefixes: ["10.22541"],
    accept: (doi) => /\/authorea\./i.test(doi),
    ident: byRe(/authorea\.([\w.]+?)(?:\/v(\d+))?$/i),
    pdf: (_doi, _id, links, landing) => linkWith(links, /\/pdf\//) ?? landing,
  },
  engrxiv: {
    prefixes: ["10.31224"],
    ident: byRe(/^10\.31224\/([\w.-]+)$/i),
    pdf: (_doi, _id, _links, landing) => landing,
  },
  // The Electrochemical Society's preprints, on OSF under the society's own prefix
  ecsarxiv: osfServer("10.1149"),
  osf: osfServer("10.31219"),
  socarxiv: osfServer("10.31235"),
  psyarxiv: osfServer("10.31234"),
  edarxiv: osfServer("10.35542"),
  metaarxiv: osfServer("10.31222"),
  mediarxiv: osfServer("10.33767"),
  paleorxiv: osfServer("10.31233"),
  // 10.32388/ozjpoz.3 = version 3; the first version has no suffix
  qeios: {
    prefixes: ["10.32388"],
    ident: byRe(/^10\.32388\/([a-z0-9]+)(?:\.(\d+))?$/i),
    pdf: landingOnly,
  },
  // the same prefix carries SciELO's journal articles
  scielo: {
    prefixes: ["10.1590"],
    accept: (doi) => /\/scielopreprints\./i.test(doi),
    ident: byRe(/scielopreprints\.(\d+)$/i),
    pdf: landingOnly,
  },
  // Cambridge Open Engage: APSA Preprints (apsa-…) and the other communities (coe-…); -v2 = version 2
  engage: {
    prefixes: ["10.33774"],
    ident: byRe(/^10\.33774\/([a-z]+-\d{4}-[a-z0-9]+)(?:-v(\d+))?$/i),
    pdf: landingOnly,
    groupIsSubject: true,
  },
  // the same prefix carries JMIR's journal articles
  jmir: {
    prefixes: ["10.2196"],
    accept: (doi) => /\/preprints\./i.test(doi),
    ident: byRe(/preprints\.(\d+)$/i),
    pdf: (_doi, id) => `https://preprints.jmir.org/preprint/${id.base}`,
  },
  sportrxiv: {
    prefixes: ["10.51224"],
    ident: byRe(/sportrxiv\.(\d+)(?:[./]v(\d+))?$/i),
    pdf: landingOnly,
  },
  ecoevorxiv: {
    prefixes: ["10.32942"],
    ident: byRe(/^10\.32942\/([a-z0-9]+)(?:[./]v(\d+))?$/i),
    pdf: landingOnly,
    groupIsSubject: true,
  },
  agrirxiv: {
    prefixes: ["10.31220"],
    ident: byRe(/agrirxiv\.(\d{4}\.\d+)(?:[./]v(\d+))?$/i),
    pdf: landingOnly,
  },
  techrxiv: {
    prefixes: ["10.36227"],
    ident: byRe(/^10\.36227\/techrxiv[.-]?(.+?)(?:[/.-]v(\d+))?$/i),
    pdf: (doi, _id, links) => linkWith(links, /\/doi\/pdf\//) ?? `https://www.techrxiv.org/doi/pdf/${doi}`,
  },
  optica: {
    prefixes: ["10.1364"],
    accept: (doi) => /\/opticaopen\./i.test(doi),
    ident: byRe(/opticaopen\.(\d+)(?:\.v(\d+))?$/i),
    pdf: (_doi, _id, links, landing) => linkWith(links, /figshare\.com\/files\/|\.pdf($|\?)|\/download/i) ?? landing,
  },
  verixiv: {
    prefixes: ["10.12688"],
    accept: (doi) => /\/verixiv\./i.test(doi),
    ident: byRe(/verixiv\.(\d+)(?:\.(\d+))?$/i),
    pdf: landingOnly,
  },
  advance: {
    prefixes: ["10.31124"],
    ident: byRe(/^10\.31124\/advance[.-]?(.+?)(?:[/.-]v(\d+))?$/i),
    pdf: (doi, _id, links) => linkWith(links, /\/doi\/pdf\//) ?? `https://advance.sagepub.com/doi/pdf/${doi}`,
  },
};

function dateFromParts(d: X): string | null {
  const p = d?.["date-parts"]?.[0];
  if (!Array.isArray(p) || !p[0] || !p.every(Number.isInteger)) return null;
  const [year, month = 1, day = 1] = p;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString();
}

export function crossrefToPaper(source: CrossrefOnly, it: X): Paper | null {
  const def = DEFS[source];
  const doi = String(it?.DOI ?? "").trim();
  if (!def.prefixes.some((prefix) => doi.startsWith(prefix + "/")) || /[\s?#]/.test(doi)) return null;
  if (def.accept && !def.accept(doi)) return null;
  const id = def.ident(doi);
  const title = htmlishToText(String(it.title?.[0] ?? ""));
  const when = validDate(it.created?.["date-time"]) ?? dateFromParts(it.posted) ?? dateFromParts(it.created);
  if (!id || !title || !when) return null;
  const links: string[] = Array.isArray(it.link) ? it.link.map((l: X) => webUrl(l?.URL)).filter(Boolean) : [];
  const landing = webUrl(it.resource?.primary?.URL) ?? `https://doi.org/${doi}`;
  const group = it["group-title"];
  return {
    uid: `${source}:${id.base}`,
    source,
    extId: id.base,
    version: id.version,
    title,
    authors: (Array.isArray(it.author) ? it.author : [])
      .map((a: X) => squash(String(a?.name ?? [a?.given, a?.family].filter(Boolean).join(" "))))
      .filter(Boolean),
    abstract: htmlishToText(String(it.abstract ?? "")),
    published: when,
    updated: when,
    categories: [...(Array.isArray(it.subject) ? it.subject.map(String) : []), ...(def.groupIsSubject && group ? [String(group)] : [])],
    doi,
    url: landing,
    pdfUrl: def.pdf(doi, id, links, landing),
    license: webUrl(it.license?.[0]?.URL),
  };
}

function keepNewest(map: Map<string, Paper>, p: Paper) {
  const old = map.get(p.uid);
  if (!old || p.version > old.version || (p.version === old.version && Date.parse(p.updated) > Date.parse(old.updated))) {
    map.set(p.uid, p);
  }
}

const filterFor = (prefixes: string[], extra: string[]) =>
  [...prefixes.map((p) => `prefix:${p}`), "type:posted-content", ...extra].join(",");

// sources sharing a prefix (bioRxiv/medRxiv, ESSOAr/Authorea) share one download per run
const windowCache = new Map<string, { at: number; day: string; endDay: string; items: X[]; truncated: boolean }>();
const loading = new Map<string, {
  pending: Promise<{ items: X[]; truncated: boolean }>;
  controller: AbortController;
  readers: number;
}>();

async function fetchWorks(params: URLSearchParams, signal?: AbortSignal) {
  const j: X = await fetchJson(`${API}?${params}`, { timeoutMs: 60_000, signal });
  if (!Array.isArray(j?.message?.items)) throw new Error("Crossref 返回了无法解析的数据");
  return { items: j.message.items as X[], total: Number(j.message["total-results"]), next: j.message["next-cursor"] };
}

async function prefixWindow(prefixes: string[], day: string, endDay: string, cap: number, maxAgeMs: number, signal?: AbortSignal) {
  const key = prefixes.join("+");
  const hit = windowCache.get(key);
  if (hit && hit.day <= day && hit.endDay === endDay && Date.now() - hit.at < maxAgeMs &&
    (!hit.truncated || hit.items.length >= cap)) {
    return { items: hit.items.slice(0, cap), truncated: hit.truncated || hit.items.length > cap };
  }
  // Interactive search starts all sources together. Keep one request per identical prefix window,
  // with independent deadlines for its callers. Stop fetching when the last caller leaves.
  const id = [key, day, endDay, cap].join("|");
  let job = loading.get(id);
  if (!job) {
    const controller = new AbortController();
    const pending = downloadWindow(prefixes, day, endDay, cap, controller.signal);
    job = { pending, controller, readers: 0 };
    loading.set(id, job);
  }
  job.readers++;
  try {
    return await waitFor(job.pending, signal);
  } finally {
    if (--job.readers === 0) {
      loading.delete(id);
      job.controller.abort();
    }
  }
}

async function downloadWindow(prefixes: string[], day: string, endDay: string, cap: number, signal: AbortSignal) {
  const items: X[] = [];
  let cursor = "*";
  let truncated = false;
  for (;;) {
    const rows = Math.min(1000, cap - items.length);
    const params = new URLSearchParams({
      filter: filterFor(prefixes, [`from-created-date:${day}`, `until-created-date:${endDay}`]),
      rows: String(rows),
      cursor,
      select: SELECT,
      sort: "created",
      order: "desc",
    });
    const { items: page, total, next } = await fetchWorks(params, signal);
    items.push(...page.slice(0, rows));
    if (items.length >= total) break;
    if (!page.length || !next || items.length >= cap) {
      if (!Number.isFinite(total) && page.length < rows) break;
      truncated = true;
      break;
    }
    cursor = next;
  }
  const entry = { at: Date.now(), day, endDay, items, truncated };
  windowCache.set(prefixes.join("+"), entry);
  return entry;
}

/** Everything a source posted since `since` (newest version of each), capped for the big servers. */
export async function crossrefWindow(
  source: CrossrefSource,
  since: Date,
  opts: { cap?: number; maxAgeMs?: number; until?: Date; signal?: AbortSignal } = {},
): Promise<{ papers: Paper[]; truncated: boolean }> {
  opts.signal?.throwIfAborted();
  if (isRepoSource(source)) return await repoWindow(source, since, opts);
  const def = DEFS[source];
  const until = opts.until ?? new Date();
  const cap = opts.cap ?? 6000;
  if (until < since || cap <= 0) return { papers: [], truncated: cap <= 0 };
  const { items, truncated } = await prefixWindow(def.prefixes, isoDay(since), isoDay(until), cap, opts.maxAgeMs ?? 600_000, opts.signal);
  const byBase = new Map<string, Paper>();
  for (const it of items) {
    const p = crossrefToPaper(source, it);
    if (p && within(p.published, since, until)) keepNewest(byBase, p);
  }
  return { papers: [...byBase.values()], truncated };
}

/** Relevance (or date) search, for date ranges too long to scan. */
export async function crossrefSearch(
  source: CrossrefSource,
  query: string,
  opts: { from?: Date; rows?: number; offset?: number; sort?: "relevance" | "date"; author?: boolean; signal?: AbortSignal } = {},
  /** the parsed query, for sources that need their own query syntax (DataCite) */
  ast?: QNode,
): Promise<{ total: number; papers: Paper[] }> {
  if (isRepoSource(source)) return await repoSearch(source, ast ?? null, opts);
  const def = DEFS[source];
  const params = new URLSearchParams({
    filter: filterFor(def.prefixes, opts.from ? [`from-created-date:${isoDay(opts.from)}`] : []),
    rows: String(opts.rows ?? 25),
    offset: String(opts.offset ?? 0),
    select: SELECT,
    sort: query && opts.sort !== "date" ? "relevance" : "created",
    order: "desc",
  });
  if (query) params.set(opts.author ? "query.author" : "query", query);
  const { items, total } = await fetchWorks(params, opts.signal);
  const map = new Map<string, Paper>();
  for (const it of items) {
    const p = crossrefToPaper(source, it);
    if (p && within(p.published, opts.from)) keepNewest(map, p);
  }
  return { total: total || items.length, papers: [...map.values()] };
}
