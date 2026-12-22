import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { parseOpenAlexWork } from "../src/enrich.ts";
import { sanitizeSettings } from "../src/config.ts";
import * as db from "../src/db.ts";
import { makeHandler } from "../src/server.ts";
import { DEFAULT_WEB_SETTINGS, sanitizeWebSettings, Store } from "../src/web/store.ts";
import { planWorkspaceImport } from "../src/inputs.ts";

const paper = {
  uid: "arxiv:2410.00001",
  source: "arxiv" as const,
  extId: "2410.00001",
  version: 1,
  title: "Catalysis",
  abstract: "CO$_{2}$",
  categories: ["physics.chem-ph"],
  authors: ["A. Author"],
  updated: "2025-12-01",
  published: "2025-11-30",
  url: "https://arxiv.org/abs/2410.00001",
  pdfUrl: "",
  alsoOn: [{
    uid: "chemrxiv:123",
    source: "chemrxiv" as const,
    extId: "123",
    url: "https://chemrxiv.org/",
    pdfUrl: "",
  }],
};
const preset = { aiBaseUrl: "https://example.org/v1", aiApiKey: "test-only-value", aiEnabled: true, aiModel: "demo" };

Deno.test("v2.1 applies the macOS session guard to every new route and rejects browser tickets outside the native host", async () => {
  const host = "127.0.0.1:18080";
  const handler = makeHandler({ port: 18080, session: "example", iconPng: "", quit: () => {} });
  for (
    const path of ["state", "backup", "insights", "paper", "saved", "browser-session", "browser-window", "ai/test"]
  ) {
    const method = path.startsWith("browser") || path.startsWith("ai") ? "POST" : "GET";
    const res = await handler(
      new Request("http://" + host + "/api/" + path, {
        method,
        headers: { host, "x-radar": "1" },
        body: method === "GET" ? undefined : "{}",
      }),
    );
    assert.equal(res.status, 403, path);
  }
});

Deno.test("v2.1 retains feedback-only entries, both abstract formats and mirrors on the desktop and in portable backups", async () => {
  db.openDb(":memory:");
  db.upsertPaper(paper);
  db.setMark(paper.uid, { rating: 1 });
  const host = "127.0.0.1:18080";
  const handler = makeHandler({ port: 18080, iconPng: "", quit: () => {} });
  const res = await handler(new Request("http://" + host + "/api/saved", { headers: { host } }));
  const { papers } = await res.json();
  assert.equal(papers.length, 1);
  assert.equal(papers[0].abstract, paper.abstract);
  assert.equal(papers[0].abstractPlain, "CO2");
  const backup = planWorkspaceImport(db.exportWorkspace(), []);
  assert.deepEqual(backup.library[0].paper.alsoOn, paper.alsoOn);
});

Deno.test("v2.1 keeps credentials out of app state and never reuses a saved key on a different server", async () => {
  db.openDb(":memory:");
  db.saveSettings({ ...db.getSettings(), ...preset });
  const host = "127.0.0.1:18080";
  const handler = makeHandler({ port: 18080, iconPng: "", quit: () => {} });
  const res = await handler(new Request("http://" + host + "/api/state", { headers: { host } }));
  const state = await res.json();
  assert(!JSON.stringify(state).includes(preset.aiApiKey));
  assert.equal(state.settings.aiKeySet, true);
  assert.equal(sanitizeSettings({ aiModel: "demo2" }, db.getSettings()).aiApiKey, preset.aiApiKey);
  assert.equal(sanitizeSettings({ aiBaseUrl: "https://elsewhere.example/v1" }, db.getSettings()).aiApiKey, "");
  assert.equal(
    sanitizeWebSettings({ aiBaseUrl: "https://elsewhere.example/v1" }, { ...DEFAULT_WEB_SETTINGS, ...preset }).aiApiKey,
    "",
  );
  assert.equal(sanitizeWebSettings({ aiApiKey: "" }, { ...DEFAULT_WEB_SETTINGS, ...preset }).aiApiKey, "");
});

Deno.test("a 1.3 library keeps its old marks and settings through upgrade and subsequent 2.0 reopen", () => {
  const dir = Deno.makeTempDirSync();
  const path = join(dir, "legacy.db");
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE papers (
        uid TEXT PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL, authors TEXT NOT NULL, abstract TEXT NOT NULL, published TEXT, updated TEXT,
        categories TEXT NOT NULL DEFAULT '[]', doi TEXT, url TEXT, pdf_url TEXT, comment TEXT, journal_ref TEXT,
        license TEXT, fetched_at TEXT
      );
      CREATE TABLE marks (
        uid TEXT PRIMARY KEY, rating INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, updated_at TEXT
      );
      CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);
      INSERT INTO kv VALUES ('settings', '{"maxPerRun":37,"notify":false,"briefEnabled":false}');
      INSERT INTO papers(uid,source,ext_id,title,authors,abstract) VALUES
        ('arxiv:2410.00001', 'arxiv', '2410.00001', 'Catalysis', '[]', 'Test');
      INSERT INTO marks VALUES ('arxiv:2410.00001', 1, 1, '2025-12-01');
    `);
    legacy.close();
    db.openDb(path);
    try {
      assert.equal(db.getSettings().maxPerRun, 37);
      assert.equal(db.getSettings().aiEnabled, false);
      assert.deepEqual(db.getMarks([paper.uid]).get(paper.uid), {
        rating: 1,
        starred: true,
        note: "",
        tags: [],
        status: "",
      });
      db.saveSettings({ ...db.getSettings(), ...preset });
      db.setMark(paper.uid, { note: "继续阅读", tags: ["催化"], status: "reading" });
      db.saveEnrichment(paper.uid, {
        citedByCount: 8,
        referencedWorksCount: 10,
        fetchedAt: "2026-12-01",
        concepts: [],
        institutions: [],
      });
      db.upsertPaper(paper);
    } finally {
      db.closeDb();
    }

    // A 2.0 library already has these columns and caches. The next launch must be idempotent.
    db.openDb(path);
    try {
      assert.equal(db.getSettings().aiApiKey, preset.aiApiKey);
      assert.equal(db.getPaperExtras([paper.uid]).get(paper.uid)?.enrichment?.citedByCount, 8);
      const backup = db.exportWorkspace();
      assert.deepEqual(backup.library[0].mark, {
        rating: 1,
        starred: true,
        note: "继续阅读",
        tags: ["催化"],
        status: "reading",
      });
      assert.deepEqual(backup.library[0].paper.alsoOn, paper.alsoOn);
      assert(!JSON.stringify(backup).includes(preset.aiApiKey));
      const plan = planWorkspaceImport(backup, []);
      db.importWorkspace(plan.additions, plan.library);
      assert.deepEqual(db.exportWorkspace().library, backup.library);
    } finally {
      db.closeDb();
    }
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("web backup merge preserves a newer record, its local notes, and restores ratings", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    const shared = new Store();
    shared.setMark(paper, { rating: 1, tags: ["test"], note: "external" });
    const backup = shared.exportWorkspace();
    data.clear();
    const s = new Store();
    const latest = { ...paper, title: "Latest version", updated: "2026-06-01" };
    s.setMark(latest, { starred: true, note: "local" });
    const plan = planWorkspaceImport(backup, s.topics);
    s.importWorkspace(plan.additions, plan.library);
    s.importWorkspace(plan.additions, plan.library);
    const reopened = new Store();
    assert.equal(reopened.papers[paper.uid].title, latest.title);
    assert.equal(reopened.marks[paper.uid].note, "local\n\nexternal");
    assert.equal(reopened.marks[paper.uid].rating, 1);
    assert.deepEqual(reopened.marks[paper.uid].tags, ["test"]);
    assert.equal(reopened.marks[paper.uid].starred, true);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

Deno.test("OpenAlex needs a published version to call a journal publication and keeps missing counts unknown", () => {
  for (const version of ["acceptedVersion", "submittedVersion", null]) {
    const result = parseOpenAlexWork({
      id: "https://openalex.org/W123456",
      primary_location: { source: { type: "journal", display_name: "Sample" }, version },
      cited_by_count: null,
      referenced_works_count: null,
    });
    assert.equal(result?.publishedIn, undefined);
    assert.equal(result?.citedByCount, null);
    assert.equal(result?.referencedWorksCount, null);
  }
});

Deno.test("web bulk feedback commits once and rolls all marks and read flags back together on quota failure", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  let fail = false;
  let writes = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes++;
        if (fail && key === "radar1:marks") throw new DOMException("quota", "QuotaExceededError");
        data.set(key, value);
      },
      removeItem: (key: string) => data.delete(key),
    },
  });
  try {
    const s = new Store();
    const other = { ...paper, uid: "arxiv:2410.00002" };
    s.addRec(paper, 1, [], 90, []);
    s.save("recs", "papers");
    const update = () => s.setMarks([paper, other], () => ({ starred: true, tags: ["review"] }), true);
    fail = true;
    assert.throws(update, /保存更改/);
    assert.equal(s.recs[paper.uid].read, false);
    assert.deepEqual(s.marks, {});
    assert.equal(new Store().papers[other.uid], undefined);
    writes = 0;
    fail = false;
    update();
    assert.equal(writes, 3);
    const reopened = new Store();
    assert.equal(reopened.recs[paper.uid].read, true);
    for (const p of [paper, other]) {
      assert.equal(reopened.marks[p.uid].starred, true);
      assert.deepEqual(reopened.marks[p.uid].tags, ["review"]);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

Deno.test("Insights always covers 21 distinct local dates across clock changes", async () => {
  const { computeInsights } = await import("../src/insights.ts");
  const before = Deno.env.get("TZ");
  try {
    Deno.env.set("TZ", "America/Toronto");
    for (const date of ["2026-11-01T23:45:00", "2026-03-09T00:15:00"]) {
      const report = computeInsights({
        nowMs: new Date(date).getTime(),
        papers: [],
        recs: new Map(),
        marks: new Map(),
        topics: [],
        profile: null,
      });
      const days = report.dailyActivity.map((d) => d.day);
      assert.equal(new Set(days).size, 21);
      assert.equal(days.at(-1), date.slice(0, 10));
      assert.equal(Date.parse(days[20]) - Date.parse(days[0]), 20 * 86_400_000);
    }
  } finally {
    if (before == null) Deno.env.delete("TZ");
    else Deno.env.set("TZ", before);
  }
});
