import assert from "node:assert/strict";
import { exportIds, planImport, searchParams, topicInput } from "../src/inputs.ts";
import { computeNextRun } from "../src/schedule.ts";
import { DEFAULT_WEB_SETTINGS, sanitizeWebSettings, StorageError, Store } from "../src/web/store.ts";
import * as db from "../src/db.ts";
import { makeHandler } from "../src/server.ts";
import type { Paper } from "../src/types.ts";
import { runStatus } from "../src/engine.ts";

const t = topicInput({ name: "量子", query: "quantum", sources: ["arxiv", "chemrxiv"] });
const file = { format: "PreprintRadar/topics", version: 1, topics: [t, { ...t, sources: [...t.sources].reverse() }] };

Deno.test("import validates every row, keeps existing topics and never starts subscriptions", () => {
  assert.deepEqual(planImport(file, []), { additions: [{ ...t, enabled: false }], skipped: 1 });
  assert.deepEqual(planImport(file, [t]), { additions: [], skipped: 2 });
  assert.throws(() => planImport({ ...file, topics: [t, { ...t, query: "a OR" }] }, []));
  assert.throws(() => planImport({ ...file, topics: [t, { ...t, sources: ["not-a-source"] }] }, []));
  assert.throws(() => topicInput({ ...t, query: "," }));
  assert.throws(() => topicInput({ ...t, query: "x".repeat(2001) }));
});

Deno.test("reject unsafe page values, missing papers and oversized exports before queuing any work", () => {
  assert.throws(() => searchParams(new URLSearchParams("days=-7")));
  assert.throws(() => searchParams(new URLSearchParams("page=Infinity")));
  assert.throws(() => exportIds(["a", "b"], (id) => id === "a"), /1 篇/);
  assert.deepEqual(exportIds(["a", "a", "b"], () => true), ["a", "b"]);
  assert.throws(() => exportIds(Array.from({ length: 201 }, (_, i) => String(i)), () => true), /200/);
});

Deno.test("successful empty responses plus an outage are partial, not a complete outage", () => {
  const item = { source: "arxiv", status: "ok", scanned: 0, matched: 0, elapsedMs: 0 } as const;
  assert.equal(runStatus([item], []), "ok");
  assert.equal(runStatus([item, { ...item, source: "chemrxiv", status: "error" }], ["error"]), "partial");
  assert.equal(runStatus([{ ...item, status: "error" }], ["error"]), "error");
});

Deno.test("invalid time is ignored, daily schedule follows local time across DST boundaries", () => {
  const settings = sanitizeWebSettings({ dailyTime: "24:61", scheduleMode: "daily" }, DEFAULT_WEB_SETTINGS);
  assert.equal(settings.dailyTime, "08:30");
  for (const [m, d] of [[2, 7], [9, 31]]) {
    const current = new Date(2026, m, d, 9);
    const expected = new Date(2026, m, d + 1, 8, 30);
    assert.equal(computeNextRun(settings, current.getTime(), false, current.getTime()), expected.getTime());
  }
});

const paper: Paper = {
  source: "arxiv",
  uid: "arxiv:test",
  extId: "test",
  version: 2,
  title: "Quantum",
  authors: [],
  abstract: "",
  categories: [],
  published: "2026-09-01",
  updated: "2026-09-01",
  url: "",
  pdfUrl: "",
};

Deno.test("quota failure cannot silently erase recommendations or leave a dangling star", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string, string>();
  let fail = "";
  const local = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === fail) throw new DOMException("quota", "QuotaExceededError");
      data.set(key, value);
    },
    removeItem: (key: string) => data.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: local });
  try {
    const s = new Store();
    s.createTopic(t);
    const r = s.startRun("manual", new Date());
    s.addRec(paper, r.id, [1], 50, ["quantum"]);
    s.finishRun(r, { status: "ok", nCandidates: 1, nNew: 1, notes: [] });
    fail = "radar1:topics";
    assert.throws(() => s.importTopics([t]), StorageError);
    assert.equal(s.topics.length, 1);
    assert.ok(s.recs[paper.uid]);
    fail = "radar1:papers";
    assert.throws(() => s.setMark({ ...paper, uid: "arxiv:b" }, { starred: true }), StorageError);
    assert.deepEqual(s.marks, {});
    assert.deepEqual(new Store().marks, {});
    assert.ok(new Store().papers[paper.uid]);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

Deno.test("desktop API enforces atomic topic import, request guards and complete export selection", async () => {
  db.openDb(":memory:");
  assert.throws(() =>
    db.transaction(() => {
      db.createTopic(t);
      throw new Error("fail");
    })
  );
  assert.equal(db.listTopics().length, 0);
  db.upsertPaper(paper);
  db.upsertPaper({ ...paper, version: 1, title: "old" });
  db.upsertPaper({ ...paper, updated: "2026-01-01", title: "stale" });
  assert.equal(db.getPaper(paper.uid)?.title, "Quantum");
  const handler = makeHandler({ port: 19266, iconPng: "", quit: () => {} });
  const post = (path: string, body: unknown, radar = "1") =>
    handler(
      new Request("http://127.0.0.1:19266/api/" + path, {
        method: "POST",
        headers: { host: "127.0.0.1:19266", "x-radar": radar },
        body: JSON.stringify(body),
      }),
    );
  assert.equal((await post("topics/import", file, "0")).status, 403);
  assert.equal((await post("topics/import", { ...file, topics: [t, null] })).status, 400);
  assert.equal(db.listTopics().length, 0);
  assert.deepEqual(await (await post("topics/import", file)).json(), { added: 1, skipped: 1 });
  assert.equal(db.listTopics()[0].enabled, false);
  assert.equal((await post("export", { uids: [paper.uid, "missing"] })).status, 400);
  assert.equal((await post("feed/read", [])).status, 400);
});
