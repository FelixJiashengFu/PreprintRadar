/**
 * On-demand scholarly metadata via OpenAlex and Crossref. A journal location must explicitly
 * identify the published version before we include a publication link.
 */
import { fetchJson, HttpError } from "./http.ts";
import { webUrl } from "./sources/metadata.ts";
import { plainTitle, squash, surname } from "./text.ts";
import type { Paper, PaperEnrichment } from "./types.ts";

// deno-lint-ignore no-explicit-any
type X = any;

const OPENALEX = "https://api.openalex.org/works";
const SELECT = "id,doi,title,cited_by_count,referenced_works_count,publication_year,primary_location,best_oa_location,locations,topics,authorships";

function count(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;
}

function cleanDoi(raw?: string): string {
  return (raw ?? "").trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:/i, "");
}

function paperDoi(paper: Paper): string {
  const d = cleanDoi(paper.doi);
  if (d) return d;
  if (paper.source === "arxiv" && paper.extId) return `10.48550/arXiv.${paper.extId}`;
  return "";
}

/** Parse an OpenAlex work record into a compact, safe PaperEnrichment object. */
export function parseOpenAlexWork(w: X, nowIso = new Date().toISOString()): PaperEnrichment | null {
  if (!w || typeof w !== "object" || !w.id) return null;
  const locations: X[] = Array.isArray(w.locations) ? w.locations : [];
  const allLocs = [w.primary_location, ...locations].filter((l): l is X => !!l && typeof l === "object");

  let publishedIn: PaperEnrichment["publishedIn"];
  for (const loc of allLocs) {
    const src = loc.source;
    if (!src || src.type !== "journal" || !src.display_name) continue;
    const ver = String(loc.version ?? "");
    if (ver === "publishedVersion") {
      const locUrl = webUrl(loc.landing_page_url) ?? webUrl(w.doi);
      const locDoi = locUrl && /^https?:\/\/(?:dx\.)?doi\.org\//i.test(locUrl)
        ? cleanDoi(locUrl)
        : loc === w.primary_location ? cleanDoi(w.doi) : "";
      publishedIn = {
        journal: squash(String(src.display_name)),
        doi: locDoi && !/^10\.48550\/arxiv\./i.test(locDoi) ? locDoi : undefined,
        url: locUrl,
        year: Number.isInteger(w.publication_year) ? w.publication_year : undefined,
      };
      break;
    }
  }

  const oaPdfUrl = webUrl(w.best_oa_location?.pdf_url) ??
    allLocs.map((l) => webUrl(l.pdf_url)).find((u): u is string => !!u);

  const instSet = new Set<string>();
  for (const a of Array.isArray(w.authorships) ? w.authorships : []) {
    for (const inst of Array.isArray(a?.institutions) ? a.institutions : []) {
      const name = squash(String(inst?.display_name ?? ""));
      if (name) instSet.add(name);
      if (instSet.size >= 6) break;
    }
    if (instSet.size >= 6) break;
  }

  const concepts: string[] = [];
  for (const t of Array.isArray(w.topics) ? w.topics : []) {
    const name = squash(String(t?.display_name ?? ""));
    if (name && !concepts.includes(name)) concepts.push(name);
    if (concepts.length >= 5) break;
  }

  return {
    fetchedAt: nowIso,
    citedByCount: count(w.cited_by_count),
    referencedWorksCount: count(w.referenced_works_count),
    publishedIn,
    oaPdfUrl,
    institutions: [...instSet],
    concepts,
    openAlexUrl: webUrl(w.id),
  };
}

/** Query OpenAlex by DOI first, falling back to exact title search when DOI is missing or not indexed. */
export async function enrichPaper(paper: Paper, signal?: AbortSignal): Promise<PaperEnrichment> {
  const doi = paperDoi(paper);
  let work: X = null;
  let problem: unknown;
  function trackError(error: unknown) {
    signal?.throwIfAborted();
    if (!(error instanceof HttpError && error.status === 404)) problem = error;
  }
  if (doi) {
    try {
      const url = `${OPENALEX}/https://doi.org/${encodeURIComponent(doi)}?select=${SELECT}`;
      work = await fetchJson<X>(url, { timeoutMs: 20_000, retries: 1, signal });
    } catch (error) { trackError(error); }
  }
  if (!work) {
    const title = plainTitle(paper.title).replace(/[^\p{L}\p{N}\s-]+/gu, " ").trim();
    if (title.length >= 12) {
      try {
        const params = new URLSearchParams({
          search: title,
          "per-page": "3",
          select: SELECT,
        });
        const j: X = await fetchJson<X>(`${OPENALEX}?${params}`, { timeoutMs: 20_000, retries: 1, signal });
        const targetNorm = title.toLowerCase().replace(/\s+/g, " ");
        work = (Array.isArray(j?.results) ? j.results : []).find((r: X) => {
          const rt = plainTitle(String(r?.title ?? "")).replace(/[^\p{L}\p{N}\s-]+/gu, " ").trim().toLowerCase().replace(/\s+/g, " ");
          if (rt !== targetNorm) return false;
          if (doi && doi.toLowerCase() === cleanDoi(r.doi).toLowerCase()) return true;
          const authors = new Set(paper.authors.map((name) => surname(name).toLowerCase()).filter(Boolean));
          return Array.isArray(r.authorships) && r.authorships.some((a: X) =>
            authors.has(surname(String(a?.author?.display_name ?? "")).toLowerCase())
          );
        }) ?? null;
      } catch (error) { trackError(error); }
    }
  }
  const parsed = parseOpenAlexWork(work);
  if (parsed?.publishedIn) return parsed;
  // A deposited preprint-to-publication relation can exist even when OpenAlex lists only the preprint.
  if (doi && !/^10\.48550\/arxiv\./i.test(doi)) {
    try {
      const cr: X = await fetchJson<X>(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
        timeoutMs: 15_000,
        retries: 0,
        signal,
      });
      const record = cr?.message;
      if (record) {
        const doiLink = cleanDoi(record.relation?.["is-preprint-of"]?.[0]?.id);
        const result: PaperEnrichment = parsed ?? {
          fetchedAt: new Date().toISOString(),
          citedByCount: null,
          referencedWorksCount: null,
          institutions: [],
          concepts: [],
        };
        result.citedByCount ??= count(record["is-referenced-by-count"]);
        result.referencedWorksCount ??= count(record["reference-count"]);
        if (/^10\.\d{4,9}\/[^\s?#]+$/i.test(doiLink) && doiLink.toLowerCase() !== doi.toLowerCase()) {
          result.publishedIn = {
            journal: "Crossref 关联 DOI",
            doi: doiLink,
            url: `https://doi.org/${doiLink}`,
          };
        }
        return result;
      }
    } catch (error) { trackError(error); }
  }
  if (parsed) return parsed;
  if (problem) throw problem;
  return {
    fetchedAt: new Date().toISOString(),
    citedByCount: null,
    referencedWorksCount: null,
    institutions: [],
    concepts: [],
  };
}
