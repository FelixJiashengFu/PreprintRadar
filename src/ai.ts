/**
 * Optional BYOK (Bring Your Own Key) AI research assistant shared by Desktop and Web.
 * Off by default. Talks to any OpenAI-compatible Chat Completions API (Ollama local, DeepSeek,
 * OpenAI, Gemini OpenAI-compat, OpenRouter, SiliconFlow, etc.). A saved key goes to the
 * configured API endpoint only. Exclude it from UI snapshots and workspace backups.
 */
import { describe, parseQuery } from "./query.ts";
import { DEFAULT_SOURCES, isSource, SOURCES } from "./sources/registry.ts";
import { plainTitle } from "./text.ts";
import type { AiSummary, Paper, Source } from "./types.ts";

export interface AiConfig {
  aiEnabled: boolean;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
}

export const AI_PRESETS = [
  { id: "ollama", name: "Ollama（本机免费）", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", needKey: false },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", needKey: true },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", needKey: true },
  { id: "gemini", name: "Gemini (OpenAI 兼容)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", needKey: true },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash", needKey: true },
] as const;

export function sanitizeBaseUrl(raw: string): string {
  const s = (raw ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.username || u.password || u.search || u.hash) return "";
    return u.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/** Changing providers must not forward an existing credential to the new endpoint. */
export function aiConfigForRequest(input: Record<string, unknown>, base: AiConfig): AiConfig {
  const aiBaseUrl = typeof input.aiBaseUrl === "string" ? sanitizeBaseUrl(input.aiBaseUrl) : base.aiBaseUrl;
  return {
    aiEnabled: typeof input.aiEnabled === "boolean" ? input.aiEnabled : base.aiEnabled,
    aiBaseUrl,
    aiApiKey: typeof input.aiApiKey === "string"
      ? input.aiApiKey.trim().slice(0, 400)
      : aiBaseUrl === base.aiBaseUrl ? base.aiApiKey : "",
    aiModel: typeof input.aiModel === "string" ? input.aiModel.trim().slice(0, 120) : base.aiModel,
  };
}

export function publicSettings<T extends AiConfig>(settings: T) {
  const { aiApiKey, ...rest } = settings;
  return { ...rest, aiKeySet: !!aiApiKey };
}

export function isAiReady(cfg: AiConfig): boolean {
  return !!cfg.aiEnabled && !!sanitizeBaseUrl(cfg.aiBaseUrl) && !!cfg.aiModel.trim();
}

/** Extract a JSON object from an LLM reply (tolerates markdown code fences). */
export function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = (raw ?? "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : trimmed).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("模型返回的内容不是有效的 JSON");
  const parsed = JSON.parse(body.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("模型返回格式有误");
  }
  return parsed as Record<string, unknown>;
}

async function chatCompletion(
  cfg: AiConfig,
  messages: { role: "system" | "user"; content: string }[],
  opts: { temperature?: number; maxTokens?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const baseUrl = sanitizeBaseUrl(cfg.aiBaseUrl);
  if (!cfg.aiEnabled) throw new Error("请先在「设置 → AI 速读助手」中启用并配置接口");
  if (!baseUrl) throw new Error("AI 接口地址无效，请填写以 http:// 或 https:// 开头的地址");
  const model = cfg.aiModel.trim();
  if (!model) throw new Error("请先填写 AI 模型名称");

  const endpoint = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.aiApiKey.trim()) headers["Authorization"] = `Bearer ${cfg.aiApiKey.trim()}`;

  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers,
      signal,
      body: JSON.stringify({
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 1000,
      }),
    });
  } catch (e) {
    const msg = cfg.aiApiKey ? "请检查接口和网络连接" : e instanceof Error ? e.message : String(e);
    throw new Error(`无法连接 AI 接口（${msg}）。若在网页版调用，请确认该接口支持浏览器跨域（CORS）或改用桌面版。`);
  }
  const text = await res.text();
  if (!res.ok) {
    // Some providers echo part of their Authorization header on authentication errors.
    if (cfg.aiApiKey) throw new Error(`AI 接口返回 HTTP ${res.status}，请检查密钥、模型和接口设置`);
    let detail = text.slice(0, 220);
    try {
      const j = JSON.parse(text);
      detail = String(j?.error?.message ?? j?.message ?? detail);
    } catch { /* raw text */ }
    throw new Error(`AI 接口返回 HTTP ${res.status}：${detail}`);
  }
  let data: { choices?: { message?: { content?: string } }[] };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("AI 接口返回了无法解析的响应");
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("AI 接口未返回有效文本");
  return content;
}

/** Generate a structured Chinese research reading card for a preprint. */
export async function summarizePaper(paper: Paper, cfg: AiConfig, signal?: AbortSignal): Promise<AiSummary> {
  const title = plainTitle(paper.title);
  const abstract = (paper.abstract || "").trim() || "(No abstract provided in metadata)";
  const sys = `你是一名严谨的科研文献精读助手。请根据提供的论文标题、作者、分类和摘要，用简洁、准确的简体中文输出严格 JSON 对象（不要任何额外解释文字），字段必须为：
{
  "zhTitle": "准确的中文标题翻译",
  "tldr": "1-2句直击核心结论与贡献的总结（不夸大、不编造摘要未提及的数据）",
  "highlights": ["方法或发现要点1", "要点2", "要点3"],
  "limitations": "摘要中体现的局限性、适用边界或待核实点（若摘要未提及则说明仅基于摘要可见范围）",
  "suggestedTags": ["简短中文或英文标签1", "标签2", "标签3"]
}`;
  const user = `Title: ${title}
Authors: ${paper.authors.slice(0, 12).join(", ") || "Unknown"}
Source: ${paper.source}
Categories: ${paper.categories.join(", ") || "None"}
Abstract:
${abstract.slice(0, 5000)}`;

  const raw = await chatCompletion(cfg, [
    { role: "system", content: sys },
    { role: "user", content: user },
  ], { temperature: 0.15, maxTokens: 900, signal });

  const obj = extractJsonObject(raw);
  const str = (k: string) => (typeof obj[k] === "string" ? obj[k].trim() : "");
  const arr = (k: string, max: number) =>
    Array.isArray(obj[k])
      ? obj[k].map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, max)
      : [];

  return {
    createdAt: new Date().toISOString(),
    model: cfg.aiModel.trim(),
    zhTitle: str("zhTitle") || title,
    tldr: str("tldr") || "已生成摘要，但未提取到核心结论。",
    highlights: arr("highlights", 5),
    limitations: str("limitations"),
    suggestedTags: arr("suggestedTags", 5).map((t) => t.slice(0, 24)),
  };
}

export interface GeneratedQuery {
  query: string;
  interpreted: string;
  sources: Source[];
  arxivCats: string[];
  explanation: string;
}

/** Convert a Chinese or English research description into a validated PreprintRadar boolean query. */
export async function naturalQueryToBoolean(prompt: string, cfg: AiConfig, signal?: AbortSignal): Promise<GeneratedQuery> {
  const clean = (prompt ?? "").trim();
  if (!clean) throw new Error("请先输入想跟踪的研究方向描述");
  const sourceIds = SOURCES.map((s) => `${s.id}(${s.name}:${s.field})`).join("; ");
  const sys = `你是 PreprintRadar 布尔检索专家。将用户的研究需求翻译为精确、不过度窄化的英文布尔检索式。
检索语法规则：
- 空格 = AND；逗号或 OR = OR；"短语" = 精确短语；词根* = 前缀；-词 = 排除；ti: / au: / cat: = 字段限定；() = 分组。
- 英文预印本库优先用英文专业术语和常见同义词。
可选平台 ID：${sourceIds}
仅输出严格 JSON：
{
  "query": "合法的布尔检索式（必须能被解析）",
  "sources": ["最匹配的3-6个平台ID"],
  "arxivCats": ["最相关的0-4个arXiv分类代码，如 physics.chem-ph, cs.LG"],
  "explanation": "1句中文说明检索式覆盖策略"
}`;
  const raw = await chatCompletion(cfg, [
    { role: "system", content: sys },
    { role: "user", content: clean.slice(0, 1000) },
  ], { temperature: 0.2, maxTokens: 700, signal });

  const obj = extractJsonObject(raw);
  const query = typeof obj.query === "string" ? obj.query.trim() : "";
  const ast = parseQuery(query);
  if (!ast) throw new Error("生成的检索式为空，请补充更具体的研究关键词");
  const sources = Array.isArray(obj.sources) ? [...new Set(obj.sources.filter(isSource))] : [];
  const arxivCats = Array.isArray(obj.arxivCats)
    ? [...new Set(obj.arxivCats.map(String).filter((c) => /^[a-z-]+(\.[A-Za-z-]+)?$/.test(c)))]
      .slice(0, 6)
    : [];
  return {
    query,
    interpreted: describe(ast),
    sources: sources.length ? sources : DEFAULT_SOURCES,
    arxivCats,
    explanation: typeof obj.explanation === "string" ? obj.explanation.trim() : "",
  };
}

export interface BatchSynthesis {
  createdAt: string;
  model: string;
  overview: string;
  themes: { name: string; summary: string; paperUids: string[] }[];
}

/** Synthesize a batch of preprints into a thematic research briefing. */
export async function synthesizeBatch(papers: Paper[], cfg: AiConfig, signal?: AbortSignal): Promise<BatchSynthesis> {
  if (!papers.length) throw new Error("没有可综述的论文");
  const subset = papers.slice(0, 25);
  const list = subset.map((p, i) =>
    `[${i + 1}] uid=${p.uid} | ${p.source} | ${plainTitle(p.title)}\nAbstract: ${(p.abstract || "").slice(0, 320)}`
  ).join("\n\n");
  const sys = `你是科研文献情报分析师。请基于这批最新预印本的标题与摘要，提炼中文主题脉络。严禁编造列表之外的论文。
仅输出严格 JSON：
{
  "overview": "2-3句总结本批论文的整体研究趋势与最值得优先精读的亮点",
  "themes": [
    { "name": "主题方向名称", "summary": "1-2句概括该方向下这些论文的进展", "paperUids": ["对应论文的uid"] }
  ]
}`;
  const raw = await chatCompletion(cfg, [
    { role: "system", content: sys },
    { role: "user", content: list },
  ], { temperature: 0.2, maxTokens: 1200, signal });

  const obj = extractJsonObject(raw);
  const validUids = new Set(subset.map((p) => p.uid));
  const themes = Array.isArray(obj.themes)
    ? obj.themes
      .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
      .map((t) => ({
        name: String(t.name ?? "").trim(),
        summary: String(t.summary ?? "").trim(),
        paperUids: Array.isArray(t.paperUids) ? t.paperUids.map(String).filter((u) => validUids.has(u)) : [],
      }))
      .filter((t) => t.name)
      .slice(0, 6)
    : [];

  return {
    createdAt: new Date().toISOString(),
    model: cfg.aiModel.trim(),
    overview: typeof obj.overview === "string" ? obj.overview.trim() : "",
    themes,
  };
}

/** Verify connectivity and model response with a minimal prompt. */
export async function testAiConfig(cfg: AiConfig): Promise<{ ok: boolean; reply: string }> {
  const reply = await chatCompletion(
    { ...cfg, aiEnabled: true },
    [{ role: "user", content: "Reply with exactly: OK" }],
    { temperature: 0, maxTokens: 16, timeoutMs: 20_000 },
  );
  return { ok: true, reply: reply.trim().slice(0, 60) };
}
