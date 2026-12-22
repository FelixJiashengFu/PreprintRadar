import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { extractJsonObject, isAiReady, naturalQueryToBoolean, sanitizeBaseUrl, summarizePaper, synthesizeBatch } from "../src/ai.ts";
import * as db from "../src/db.ts";
import { parseOpenAlexWork } from "../src/enrich.ts";
import { foldCrossSourceDuplicates } from "../src/engine.ts";
import { computeInsights } from "../src/insights.ts";
import { planWorkspaceImport, topicInput } from "../src/inputs.ts";
import { describe, detectDirectIdentifier, evaluate, makeDoc, parseQuery, toArxiv } from "../src/query.ts";
import { extractKeyTerms, Profile, scorePaper, similarPapers } from "../src/rank.ts";
import { makeHandler } from "../src/server.ts";
import { crossrefToPaper } from "../src/sources/crossref.ts";
import { toDatacite } from "../src/sources/datacite.ts";
import { SOURCES } from "../src/sources/registry.ts";
import { briefHtml } from "../src/templates.ts";
import type { Paper } from "../src/types.ts";
import { Store } from "../src/web/store.ts";
import { exportText, filterSaved, formatQuickCitation } from "../web/library.js";

const mkPaper = (over: Partial<Paper> = {}): Paper => ({
  uid: "arxiv:2612.00001",
  source: "arxiv",
  extId: "2612.00001",
  version: 1,
  title: "Machine Learning Potentials for Electrochemical CO2 Reduction on Copper",
  authors: ["Jane Doe", "Wei Zhang", "Heather J. Kulik"],
  abstract: "We train equivariant neural network interatomic potentials for CO2 electroreduction on copper catalysts.",
  published: "2026-12-18T10:00:00Z",
  updated: "2026-12-19T10:00:00Z",
  categories: ["physics.chem-ph", "cond-mat.mtrl-sci"],
  doi: "10.48550/arXiv.2612.00001",
  url: "https://arxiv.org/abs/2612.00001",
  pdfUrl: "https://arxiv.org/pdf/2612.00001",
  ...over,
});

Deno.test("v2 sources: TechRxiv, Optica Open, VeriXiv, and Sage Advance parse DOIs and reject journal articles", () => {
  assert.equal(SOURCES.length, 32);
  const item = (DOI: string, extra: Record<string, unknown> = {}) => ({
    DOI,
    title: ["Sample preprint"],
    created: { "date-time": "2026-12-18T12:00:00Z" },
    resource: { primary: { URL: `https://example.org/${DOI}` } },
    ...extra,
  });

  const tr = crossrefToPaper("techrxiv", item("10.36227/techrxiv.173931080.06536297/v2"))!;
  assert.equal(tr.uid, "techrxiv:173931080.06536297");
  assert.equal(tr.version, 2);
  assert.equal(tr.pdfUrl, "https://www.techrxiv.org/doi/pdf/10.36227/techrxiv.173931080.06536297/v2");

  const op = crossrefToPaper("optica", item("10.1364/opticaopen.35397700.v1", {
    link: [{ URL: "https://ndownloader.figshare.com/files/72774298" }],
  }))!;
  assert.equal(op.uid, "optica:35397700");
  assert.equal(op.pdfUrl, "https://ndownloader.figshare.com/files/72774298");
  assert.equal(crossrefToPaper("optica", item("10.1364/OE.490123")), null, "Optics Express journal article is excluded");

  const vx = crossrefToPaper("verixiv", item("10.12688/verixiv.2320.2"))!;
  assert.equal(vx.uid, "verixiv:2320");
  assert.equal(vx.version, 2);
  assert.equal(crossrefToPaper("verixiv", item("10.12688/f1000research.12345.1")), null);

  const ad = crossrefToPaper("advance", item("10.31124/advance.173892058.84851000/v1"))!;
  assert.equal(ad.uid, "advance:173892058.84851000");
  assert.equal(ad.pdfUrl, "https://advance.sagepub.com/doi/pdf/10.31124/advance.173892058.84851000/v1");
});

Deno.test("v2 query: cat: field filter and direct DOI / arXiv identifier detection", () => {
  const q = parseQuery('catalys* cat:physics.chem-ph');
  assert.equal(describe(q), "catalys* 且 分类:physics.chem-ph");
  assert.equal(toArxiv(q), "all:catalys* AND cat:physics.chem-ph");
  assert.equal(
    toDatacite(q),
    '(titles.title:catalys* OR descriptions.description:catalys*) AND subjects.subject:"physics.chem-ph"',
  );
  assert.ok(evaluate(q, makeDoc(mkPaper())));
  assert.ok(!evaluate(q, makeDoc(mkPaper({ categories: ["cs.AI"] }))));

  assert.deepEqual(detectDirectIdentifier("2401.12345v2"), { kind: "arxiv", id: "2401.12345" });
  assert.deepEqual(detectDirectIdentifier("https://arxiv.org/pdf/2401.12345.pdf"), { kind: "arxiv", id: "2401.12345" });
  assert.deepEqual(detectDirectIdentifier("https://doi.org/10.48550/arXiv.2401.12345"), { kind: "arxiv", id: "2401.12345" });
  assert.deepEqual(detectDirectIdentifier("10.26434/chemrxiv.15010776/v1"), { kind: "doi", id: "10.26434/chemrxiv.15010776/v1" });
  assert.equal(detectDirectIdentifier("machine learning catalysts"), null);
});

Deno.test("v2 dedup: folds same preprint posted on both arXiv and ChemRxiv while keeping mirrors", () => {
  const chem = mkPaper({
    uid: "chemrxiv:15010776",
    source: "chemrxiv",
    extId: "15010776",
    doi: "10.26434/chemrxiv.15010776/v1",
    url: "https://chemrxiv.org/doi/full/10.26434/chemrxiv.15010776/v1",
    pdfUrl: "https://chemrxiv.org/doi/pdf/10.26434/chemrxiv.15010776/v1",
    categories: ["Catalysis"],
  });
  const ax = mkPaper({ categories: ["physics.chem-ph"] });
  const unrelated = mkPaper({
    uid: "biorxiv:999999",
    source: "biorxiv",
    extId: "999999",
    title: "Protein Folding with Diffusion Transformers",
    authors: ["Alice Smith"],
    doi: "10.64898/2026.12.18.999999",
  });
  const folded = foldCrossSourceDuplicates([
    { paper: chem, score: 62, matched: ["CO2"], topicIds: [1] },
    { paper: ax, score: 78, matched: ["catalyst"], topicIds: [2] },
    { paper: unrelated, score: 50, matched: ["diffusion"], topicIds: [3] },
  ]);
  assert.equal(folded.length, 2);
  const merged = folded[0];
  assert.equal(merged.paper.source, "arxiv", "prefers direct-PDF arXiv primary");
  assert.equal(merged.paper.alsoOn?.length, 1);
  assert.equal(merged.paper.alsoOn?.[0].source, "chemrxiv");
  assert.equal(merged.score, 78);
  assert.deepEqual(merged.topicIds, [1, 2]);
  assert.ok(merged.paper.categories.includes("Catalysis"));
});

Deno.test("v2 rank: transparent score breakdown, taste explanation, and local similarity", () => {
  const p1 = mkPaper();
  const p2 = mkPaper({
    uid: "chemrxiv:2",
    source: "chemrxiv",
    title: "Equivariant Neural Potentials for Copper CO2 Electroreduction",
    abstract: "Machine learning force fields accelerate electrocatalytic CO2 reduction modeling on Cu surfaces.",
  });
  const p3 = mkPaper({
    uid: "socarxiv:3",
    source: "socarxiv",
    title: "Urban Housing Policy and Municipal Taxation in Europe",
    abstract: "We analyze housing affordability across European cities using census data.",
  });
  const profile = new Profile([p1], [p3], [p1, p2, p3]);
  const explained = profile.explain(8);
  assert.ok(explained.positive.length > 0);
  assert.ok(explained.negative.length > 0);

  const scored = scorePaper(p2, parseQuery('"CO2" neural'), profile, Date.parse("2026-12-20T00:00:00Z"));
  assert.ok(scored.breakdown.keyword > 0);
  assert.ok(scored.breakdown.titleHits >= 1);
  assert.ok(scored.breakdown.similarity !== null && scored.breakdown.similarity > 0);

  const sims = similarPapers(p1, [p1, p2, p3], 5);
  assert.equal(sims[0]?.paper.uid, "chemrxiv:2");
  assert.ok(extractKeyTerms(p1, [p1, p2, p3], 4).length >= 3);
});

Deno.test("v2 enrich: OpenAlex parser detects journal publication, citations, institutions, and OA PDF", () => {
  const e = parseOpenAlexWork({
    id: "https://openalex.org/W123456",
    doi: "https://doi.org/10.1038/s41557-026-0001-x",
    cited_by_count: 42,
    referenced_works_count: 58,
    publication_year: 2026,
    primary_location: {
      version: "publishedVersion",
      landing_page_url: "https://www.nature.com/articles/s41557-026-0001-x",
      pdf_url: "https://www.nature.com/articles/s41557-026-0001-x.pdf",
      source: { display_name: "Nature Chemistry", type: "journal" },
    },
    best_oa_location: { pdf_url: "https://arxiv.org/pdf/2612.00001" },
    locations: [],
    authorships: [{ institutions: [{ display_name: "MIT" }, { display_name: "ETH Zurich" }] }],
    topics: [{ display_name: "Electrocatalysis" }, { display_name: "Machine Learning" }],
  })!;
  assert.equal(e.citedByCount, 42);
  assert.equal(e.referencedWorksCount, 58);
  assert.equal(e.publishedIn?.journal, "Nature Chemistry");
  assert.equal(e.publishedIn?.doi, "10.1038/s41557-026-0001-x");
  assert.equal(e.oaPdfUrl, "https://arxiv.org/pdf/2612.00001");
  assert.deepEqual(e.institutions, ["MIT", "ETH Zurich"]);
  assert.deepEqual(e.concepts, ["Electrocatalysis", "Machine Learning"]);
});

Deno.test("v2 AI helper: JSON extraction, URL safety, and mocked completion flows", async () => {
  assert.equal(sanitizeBaseUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeBaseUrl("https://api.deepseek.com/v1/"), "https://api.deepseek.com/v1");
  assert.equal(isAiReady({ aiEnabled: true, aiBaseUrl: "http://127.0.0.1:11434/v1", aiApiKey: "", aiModel: "qwen2.5:7b" }), true);
  assert.deepEqual(extractJsonObject('```json\n{"ok":true}\n```'), { ok: true });

  const oldFetch = globalThis.fetch;
  let mode = "sum";
  globalThis.fetch = ((_url: unknown, _init?: unknown) => {
    const payload = mode === "sum"
      ? {
        zhTitle: "面向铜电催化二氧化碳还原的机器学习势",
        tldr: "提出等变神经网络势加速铜表面 CO2 电还原模拟。",
        highlights: ["等变势能面", "铜催化剂模拟"],
        limitations: "仅覆盖铜单晶体系",
        suggestedTags: ["电催化", "机器学习势"],
      }
      : mode === "query"
      ? {
        query: '("CO2 reduction" OR electrocatal*) "machine learning" -review',
        sources: ["arxiv", "chemrxiv", "not-real"],
        arxivCats: ["physics.chem-ph", "bad cat!"],
        explanation: "覆盖机器学习电催化方向",
      }
      : {
        overview: "本批聚焦机器学习势与电催化。",
        themes: [{ name: "机器学习势", summary: "加速表面催化模拟", paperUids: ["arxiv:2612.00001", "fake"] }],
      };
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] })));
  }) as typeof fetch;

  try {
    const cfg = { aiEnabled: true, aiBaseUrl: "http://127.0.0.1:11434/v1", aiApiKey: "", aiModel: "qwen2.5:7b" };
    const sum = await summarizePaper(mkPaper(), cfg);
    assert.equal(sum.zhTitle, "面向铜电催化二氧化碳还原的机器学习势");
    assert.deepEqual(sum.suggestedTags, ["电催化", "机器学习势"]);

    mode = "query";
    const gen = await naturalQueryToBoolean("机器学习做二氧化碳电催化还原，排除综述", cfg);
    assert.deepEqual(gen.sources, ["arxiv", "chemrxiv"]);
    assert.deepEqual(gen.arxivCats, ["physics.chem-ph"]);
    assert.ok(gen.interpreted.includes("非 review"));

    mode = "batch";
    const syn = await synthesizeBatch([mkPaper()], cfg);
    assert.equal(syn.themes[0].paperUids.length, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

Deno.test("v2 insights, DB live migration, knowledge base API, and workspace backup roundtrip", async () => {
  // Simulate an existing v1.2 SQLite database without v2 columns
  const dir = Deno.makeTempDirSync();
  const dbFile = join(dir, "legacy.db");
  try {
    const legacy = new DatabaseSync(dbFile);
    legacy.exec(`
      CREATE TABLE papers (uid TEXT PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL, authors TEXT NOT NULL, abstract TEXT NOT NULL, published TEXT, updated TEXT,
        categories TEXT NOT NULL DEFAULT '[]', doi TEXT, url TEXT, pdf_url TEXT, comment TEXT, journal_ref TEXT, license TEXT, fetched_at TEXT);
      CREATE TABLE marks (uid TEXT PRIMARY KEY, rating INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, updated_at TEXT);
    `);
    legacy.close();

    db.openDb(dbFile);
    const p = mkPaper();
    db.upsertPaper(p);
    db.createTopic(topicInput({ name: "电催化", query: '"CO2 reduction"', sources: ["arxiv", "chemrxiv"] }));
    db.insertRec(p.uid, 1, [1], 88, ["CO2 reduction"]);

    const handler = makeHandler({ port: 19277, iconPng: "", quit: () => {} });
    const req = (method: string, path: string, body?: unknown) =>
      handler(
        new Request("http://127.0.0.1:19277/api/" + path, {
          method,
          headers: { host: "127.0.0.1:19277", "x-radar": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      );

    // Save note, tags, and status via /api/mark
    const mkRes = await (await req("POST", "mark", {
      uid: p.uid,
      starred: true,
      rating: 1,
      note: "重点精读铜表面电位依赖模型",
      tags: ["电催化", "精读"],
      status: "reading",
    })).json();
    assert.deepEqual(mkRes.mark.tags, ["电催化", "精读"]);
    assert.equal(mkRes.mark.status, "reading");

    // Batch add tag
    const batchRes = await (await req("POST", "mark/batch", { uids: [p.uid], addTags: ["组会"] })).json();
    assert.equal(batchRes.updated, 1);

    // Detail endpoint returns breakdown & suggested query
    const detail = await (await req("GET", `paper?uid=${encodeURIComponent(p.uid)}`)).json();
    assert.equal(detail.paper.note, "重点精读铜表面电位依赖模型");
    assert.ok(detail.paper.tags.includes("组会"));
    assert.ok(detail.suggestedQuery.length > 0);

    // Insights endpoint
    const ins = await (await req("GET", "insights")).json();
    assert.equal(ins.kpi.starredCount, 1);
    assert.equal(ins.kpi.notedCount, 1);
    assert.equal(ins.dailyActivity.length, 21);
    assert.equal(ins.tasteProfile.active, true);

    // Workspace backup excludes secrets and imports cleanly into a fresh DB + web store
    db.saveSettings({ ...db.getSettings(), aiApiKey: "sk-super-secret-key" });
    const backup = await (await req("GET", "backup")).json();
    assert.equal(backup.format, "PreprintRadar/workspace");
    assert.equal(backup.version, 2);
    assert.ok(!JSON.stringify(backup).includes("sk-super-secret-key"));
    assert.equal(backup.library.length, 1);

    const plan = planWorkspaceImport(backup, []);
    assert.equal(plan.additions.length, 1);
    assert.equal(plan.library.length, 1);
    assert.equal(plan.library[0].mark.note, "重点精读铜表面电位依赖模型");

    // Direct computeInsights check
    const report = computeInsights({
      papers: [p],
      recs: db.allRecs(),
      marks: db.allMarks(),
      topics: db.listTopics(),
      profile: new Profile([p], [], [p]),
    });
    assert.equal(report.topTags.length, 3);

    // Enhanced briefHtml includes interactive filters & notes
    const html = briefHtml({
      dateLabel: "2026年12月21日 星期一 · 08:40 生成",
      sinceLabel: "2026-12-20 0840",
      total: 2,
      aiOverview: "本期关注电催化与机器学习势。",
      items: [
        { paper: p, score: 88, matched: ["CO2"], topics: ["电催化"], note: "核心方法", tags: ["精读"] },
        { paper: mkPaper({ uid: "chemrxiv:9", source: "chemrxiv" }), score: 70, matched: [], topics: ["合成"] },
      ],
    });
    assert.ok(html.includes("本期研究脉络总览"));
    assert.ok(html.includes("brief-filters"));
    assert.ok(html.includes("核心方法"));
  } finally {
    db.closeDb();
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("v2 web store & extended exports (CSL-JSON, CSV, Obsidian Markdown, Quick Citations, Library Filters)", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
      removeItem: (k: string) => map.delete(k),
    },
  });
  try {
    const s = new Store();
    const p = mkPaper();
    s.setMark(p, { starred: true, note: "Obsidian test note", tags: ["催化", "重点"], status: "done" });
    const backup = s.exportWorkspace();
    assert.equal(backup.library.length, 1);
    assert.deepEqual(s.allTags().map((x) => x.tag), ["催化", "重点"]);

    const dto = { ...p, starred: true, rating: 1, note: "Obsidian test note", tags: ["催化", "重点"], status: "done", score: 91 };
    const srcName = (id: string) => (id === "arxiv" ? "arXiv" : id);

    const csl = JSON.parse(exportText([dto], "csl", srcName));
    assert.equal(csl.length, 1);
    assert.equal(csl[0].DOI, p.doi);
    assert.equal(csl[0].author[0].family, "Doe");

    const csv = exportText([dto], "csv", srcName);
    assert.ok(csv.startsWith("\ufeffTitle,Authors,Source"));
    assert.ok(csv.includes("Obsidian test note"));

    const md = exportText([dto], "md", srcName);
    assert.ok(md.startsWith("---\ntitle:"));
    assert.ok(md.includes("## Notes\n\nObsidian test note"));

    assert.ok(formatQuickCitation(dto, "apa", srcName).includes("(2026)"));
    assert.ok(formatQuickCitation(dto, "md", srcName).startsWith("[Machine Learning Potentials"));

    assert.equal(filterSaved([dto], { scope: "noted", tag: "催化", query: "obsidian" }).length, 1);
    assert.equal(filterSaved([dto], { scope: "reading" }).length, 0);
    assert.equal(filterSaved([dto], { scope: "done" }).length, 1);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
