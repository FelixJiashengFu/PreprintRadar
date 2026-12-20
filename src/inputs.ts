/** Shared validation for both in-browser and loopback requests. */
import type { SearchParams } from "./engine.ts";
import { parseQuery, QueryError } from "./query.ts";
import { DEFAULT_SOURCES, isSource } from "./sources/registry.ts";
import type { Topic } from "./types.ts";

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
  return {
    q: q.get("q") ?? "",
    sources: sources.length ? sources : DEFAULT_SOURCES,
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
