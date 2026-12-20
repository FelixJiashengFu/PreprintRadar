import assert from "node:assert/strict";
import {
  type Candidate,
  gatherCandidates,
  pickFair,
  searchAll,
  type SearchParams,
  useArxivProvider,
} from "../src/engine.ts";
import { evaluate, makeDoc, parseQuery, QueryError } from "../src/query.ts";
import type { Paper, Topic } from "../src/types.ts";

function paper(extId: string, version = 1): Paper {
  const now = new Date().toISOString();
  return {
    uid: "arxiv:" + extId,
    source: "arxiv",
    extId,
    version,
    title: "Quantum chemistry",
    authors: [],
    abstract: "",
    categories: [],
    published: now,
    updated: now,
    url: "",
    pdfUrl: "",
  };
}
const topic = (id: number): Topic => ({
  id,
  name: String(id),
  enabled: true,
  query: "quantum",
  arxivCats: [],
  sources: ["arxiv"],
  createdAt: "",
  updatedAt: "",
});
const params: SearchParams = { q: "quantum", sources: ["arxiv"], field: "all", days: null, page: 0, sort: "relevance" };

Deno.test("each topic gets a turn before another gets a second pick", () => {
  const c = (id: string, score: number, ...topicIds: number[]): Candidate => ({
    paper: paper(id),
    topicIds,
    score,
    matched: [],
  });
  const list = [c("a", 95, 1), c("b", 90, 1), c("c", 85, 2), c("d", 80, 3)];
  assert.deepEqual(pickFair(list, [topic(1), topic(2), topic(3)], 3).map((x) => x.paper.extId), ["a", "c", "d"]);
  assert.deepEqual(
    pickFair([c("ab", 97, 1, 2), ...list], [topic(1), topic(2), topic(3)], 2)
      .map((x) => x.paper.extId),
    ["ab", "d"],
  );
});

Deno.test("phrases and groups can be excluded, invalid queries fail early, Chinese words match within a sentence", () => {
  const doc = makeDoc(paper("test"));
  assert.equal(evaluate(parseQuery('quantum -"quantum chemistry"'), doc), false);
  assert.equal(evaluate(parseQuery("quantum -(biology OR chemistry)"), doc), false);
  assert.ok(evaluate(parseQuery("量子化学"), { ...doc, title: "分子量子化学的计算方法" }));
  assert.ok(evaluate(parseQuery("biology\nOR quantum"), doc));
  for (
    const q of [
      '"unfinished',
      "ti:",
      "a AND",
      "a NOT",
      "a OR",
      "(a OR)",
      "()",
      "ti:*",
      "(".repeat(300) + "a" + ")".repeat(300),
    ]
  ) {
    assert.throws(() => parseQuery(q), QueryError, q);
  }
});

Deno.test("deduplicate papers before matching, report scanned, matched and source limits", async () => {
  const papers = [paper("x", 1), paper("x", 3), { ...paper("y"), title: "organics" }];
  useArxivProvider({ window: () => Promise.resolve(papers), search: () => Promise.resolve({ papers, total: 21 }) });
  const r = await searchAll({ ...params, sources: ["arxiv", "arxiv"] }, null);
  assert.deepEqual(r.results.map((x) => x.paper.version), [3]);
  assert.equal(r.hasMore, true);
  assert.equal(r.diagnostics.length, 1);
  assert.equal(r.diagnostics[0].matched, 1);
  assert.equal(r.diagnostics[0].scanned, 3);
  assert.equal(r.diagnostics[0].status, "ok");
  const g = await gatherCandidates([topic(1), topic(2)], new Date(0), new Date(), null, []);
  assert.equal(g.candidates.get("arxiv:x")?.paper.version, 3);
  assert.deepEqual(g.candidates.get("arxiv:x")?.topicIds, [1, 2]);
});

Deno.test("source failures differ from a valid empty response, timeout aborts outstanding work", async () => {
  let aborted = false;
  useArxivProvider({
    window: () => Promise.resolve([]),
    search: (_, opts) =>
      new Promise((_, reject) => {
        opts.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(opts.signal?.reason);
        });
      }),
  });
  const r = await searchAll(params, null, { deadlineMs: 10 });
  assert.ok(aborted);
  assert.equal(r.diagnostics[0].status, "error");
  assert.equal(r.notes.length, 1);
  const notes: string[] = [];
  const g = await gatherCandidates([topic(1)], new Date(0), new Date(), null, notes);
  assert.equal(g.diagnostics[0].status, "ok");
  assert.equal(g.diagnostics[0].scanned, 0);
  assert.deepEqual(notes, []);
});
