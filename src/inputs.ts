/** Shared validation for both in-browser and loopback requests. */
import type { SearchParams } from "./engine.ts";
import { parseQuery, QueryError } from "./query.ts";
import { webUrl } from "./sources/metadata.ts";
import { DEFAULT_SOURCES, isSource } from "./sources/registry.ts";
import type { AlternateSource, Topic } from "./types.ts";

export type TopicInput = Pick<Topic, "name" | "query" | "sources" | "arxivCats" | "enabled">;

export function topicInput(b: Record<string, unknown>): TopicInput {
  const name = String(b.name ?? "").trim();
  if (!name) throw new QueryError("请给主题起个名字");
  if (name.length > 60) throw new QueryError("主题名称最多 60 个字符");
  const query = String(b.query ?? "");
  const ast = parseQuery(query);
  const raw = Array.isArray(b.sources) ? b.sources : [];
  const sources = [...new Set(raw.filter(isSource))];
  if (!sources.length) throw new QueryError("至少选择一个来源");
  if (raw.some((s) => !isSource(s))) throw new QueryError("包含未知的论文来源");
  const arxivCats = [...new Set((Array.isArray(b.arxivCats) ? b.arxivCats : []).map(String))];
  if (arxivCats.some((c) => !/^[a-z-]+(\.[A-Za-z-]+)?$/.test(c) || c.length > 60)) {
    throw new QueryError("arXiv 分类代码无效");
  }
  if (arxivCats.length > 20) throw new QueryError("每个主题最多选择 20 个 arXiv 分类");
  if (!ast && !(sources.includes("arxiv") && arxivCats.length)) {
    throw new QueryError("请填写关键词（或为 arXiv 选择分类）");
  }
  return { name, query, sources, arxivCats, enabled: b.enabled !== false };
}

function signature(t: TopicInput) {
  return JSON.stringify([t.name, t.query.trim(), [...t.sources].sort(), [...t.arxivCats].sort()]);
}

/** Validate the whole file before touching storage. Never silently run imported subscriptions. */
export function planImport(file: Record<string, unknown>, existing: TopicInput[]) {
  if (file.format !== "PreprintRadar/topics" || file.version !== 1 || !Array.isArray(file.topics)) {
    throw new QueryError("请选择预印本雷达导出的主题 JSON 文件");
  }
  if (file.topics.length > 500) throw new QueryError("一次最多导入 500 个主题");
  const known = new Set(existing.map(signature));
  const additions: TopicInput[] = [];
  for (const [i, row] of file.topics.entries()) {
    if (
      !row || typeof row.name !== "string" || typeof row.query !== "string" ||
      !Array.isArray(row.arxivCats) || row.arxivCats.some((c: unknown) => typeof c !== "string")
    ) {
      throw new QueryError("第 " + (i + 1) + " 个主题格式有误");
    }
    const t = topicInput({ ...row, enabled: false });
    const key = signature(t);
    if (known.has(key)) continue;
    known.add(key);
    additions.push(t);
  }
  return { additions, skipped: file.topics.length - additions.length };
}

export function searchParams(q: URLSearchParams): SearchParams {
  const sources = [...new Set((q.get("sources") ?? "").split(",").filter(isSource))];
  if (q.get("sources") && !sources.length) throw new QueryError("没有可用的论文来源");
  const field = q.get("field");
  const days = Number(q.get("days") || 0);
  const page = Number(q.get("page") || 0);
  if (!Number.isInteger(days) || days < 0 || days > 36500) throw new QueryError("检索天数无效");
  if (!Number.isInteger(page) || page < 0 || page > 10000) throw new QueryError("页码无效");
  const rawCats = (q.get("cats") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  const arxivCats = [...new Set(rawCats.filter((c) => /^[a-z-]+(\.[A-Za-z-]+)?$/.test(c) && c.length <= 60))].slice(0, 20);
  return {
    q: q.get("q") ?? "",
    sources: sources.length ? sources : DEFAULT_SOURCES,
    arxivCats: arxivCats.length ? arxivCats : undefined,
    days: days || null,
    field: field === "ti" || field === "au" ? field : "all",
    sort: q.get("sort") === "relevance" ? "relevance" : "date",
    page,
  };
}

export function exportIds(input: unknown, exists: (uid: string) => boolean) {
  const ids = Array.isArray(input) ? [...new Set(input.map(String))] : [];
  if (!ids.length) throw new QueryError("请先选择文章");
  if (ids.length > 200) throw new QueryError("一次最多导出 200 篇，请分批导出");
  const missing = ids.filter((uid) => !exists(uid));
  if (missing.length) throw new QueryError("有 " + missing.length + " 篇文章已失效，请刷新并重新选择");
  return ids;
}

export function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const t = String(item ?? "").replace(/\s+/g, " ").trim().slice(0, 32);
    const key = t.toLowerCase();
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

export function sanitizeNote(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\r\n/g, "\n").slice(0, 10_000);
}

export function sanitizeStatus(raw: unknown): "" | "reading" | "done" {
  return raw === "reading" || raw === "done" ? raw : "";
}

export interface WorkspaceLibraryEntry {
  paper: import("./types.ts").Paper;
  mark: {
    rating: number;
    starred: boolean;
    note: string;
    tags: string[];
    status: "" | "reading" | "done";
  };
}

/** Validate a full portable workspace backup (or a legacy v1 topics file). Never imports secrets or paths. */
export function planWorkspaceImport(file: Record<string, unknown>, existingTopics: TopicInput[]) {
  if (file.format === "PreprintRadar/topics" && file.version === 1) {
    const topicsPlan = planImport(file, existingTopics);
    return { ...topicsPlan, library: [] as WorkspaceLibraryEntry[] };
  }
  if (file.format !== "PreprintRadar/workspace" || file.version !== 2) {
    throw new QueryError("请选择预印本雷达导出的工作区备份或主题 JSON 文件");
  }
  const topicsList = Array.isArray(file.topics) ? file.topics : [];
  const topicsPlan = planImport({ format: "PreprintRadar/topics", version: 1, topics: topicsList }, existingTopics);
  const rawLib = Array.isArray(file.library) ? file.library : [];
  if (rawLib.length > 5000) throw new QueryError("一次最多导入 5000 条文献记录");
  const library: WorkspaceLibraryEntry[] = [];
  const seenUids = new Set<string>();
  for (const [i, row] of rawLib.entries()) {
    if (!row || typeof row !== "object") throw new QueryError(`第 ${i + 1} 条文献格式有误`);
    const r = row as Record<string, unknown>;
    const p = r.paper as Record<string, unknown> | undefined;
    const m = (r.mark && typeof r.mark === "object" ? r.mark : {}) as Record<string, unknown>;
    if (!p || typeof p.uid !== "string" || !p.uid.trim() || !isSource(p.source) || typeof p.title !== "string" || !p.title.trim()) {
      throw new QueryError(`第 ${i + 1} 条文献缺少有效编号或标题`);
    }
    if (!p.uid.startsWith(p.source + ":") || p.uid.length > 512) {
      throw new QueryError(`第 ${i + 1} 条文献编号与平台不一致`);
    }
    if (seenUids.has(p.uid)) continue;
    seenUids.add(p.uid);
    const alsoOn: AlternateSource[] = [];
    if (Array.isArray(p.alsoOn)) {
      for (const mirror of p.alsoOn) {
        if (!mirror || !isSource(mirror.source) || typeof mirror.uid !== "string" ||
          !mirror.uid.startsWith(mirror.source + ":") || mirror.uid === p.uid) continue;
        alsoOn.push({
          source: mirror.source, uid: mirror.uid, extId: String(mirror.extId ?? ""),
          url: webUrl(mirror.url) ?? "", pdfUrl: webUrl(mirror.pdfUrl) ?? "",
          ...(typeof mirror.doi === "string" ? { doi: mirror.doi } : {}),
        });
        if (alsoOn.length === 32) break;
      }
    }
    const paper: import("./types.ts").Paper = {
      uid: p.uid,
      ...(alsoOn.length ? { alsoOn } : {}),
      source: p.source,
      extId: String(p.extId ?? p.uid).slice(0, 512),
      version: Math.max(1, Math.min(99, Math.round(Number(p.version) || 1))),
      title: p.title.slice(0, 1000),
      authors: Array.isArray(p.authors) ? p.authors.map(String).filter(Boolean).slice(0, 200) : [],
      abstract: typeof p.abstract === "string" ? p.abstract.slice(0, 20_000) : "",
      published: typeof p.published === "string" ? p.published : "",
      updated: typeof p.updated === "string" ? p.updated : (typeof p.published === "string" ? p.published : ""),
      categories: Array.isArray(p.categories) ? p.categories.map(String).filter(Boolean).slice(0, 20) : [],
      doi: typeof p.doi === "string" && p.doi.trim() ? p.doi.trim().slice(0, 200) : undefined,
      url: webUrl(p.url) ?? "",
      pdfUrl: webUrl(p.pdfUrl) ?? "",
      comment: typeof p.comment === "string" ? p.comment.slice(0, 1000) : undefined,
      journalRef: typeof p.journalRef === "string" ? p.journalRef.slice(0, 500) : undefined,
      license: typeof p.license === "string" ? p.license.slice(0, 300) : undefined,
    };
    const rating = typeof m.rating === "number" ? Math.max(-1, Math.min(1, Math.round(m.rating))) : 0;
    const starred = m.starred === true;
    const note = sanitizeNote(m.note);
    const tags = sanitizeTags(m.tags);
    const status = sanitizeStatus(m.status);
    if (!starred && !rating && !note && !tags.length && !status) continue;
    library.push({ paper, mark: { rating, starred, note, tags, status } });
  }
  return { ...topicsPlan, library };
}
