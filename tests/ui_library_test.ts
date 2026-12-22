import assert from "node:assert/strict";
import { citationText, exportText, filterSaved, latestRevision, mergeSearch, publicLink } from "../web/library.js";

const paper = {
  uid: "arxiv:1234.56789",
  source: "arxiv",
  extId: "1234.56789",
  title: "CO₂ & H₂O at 50%",
  authors: ["A. Li", "杨明"],
  published: "2025-01-01T00:00:00Z",
  updated: "2025-02-02T00:00:00Z",
  doi: "10.48550/arXiv.1234.56789",
  url: "https://arxiv.org/abs/1234.56789",
  starred: true,
  score: 85,
};
const other = {
  ...paper,
  uid: "chemrxiv:sample",
  source: "chemrxiv",
  title: "A polymer",
  published: "2026-01-01T00:00:00Z",
  updated: "2026-01-01T00:00:00Z",
  score: 10,
};
const sourceName = (id: string) => id === "arxiv" ? "arXiv" : "ChemRxiv";

Deno.test("Saved filters combine publication year, source, title, author and identifier without reordering the store", () => {
  const filters = { source: "", year: "", order: "date", query: "" };
  const saved = [paper, other, { ...paper, starred: false }];
  assert.deepEqual(filterSaved(saved, filters), [other, paper]);
  assert.deepEqual(filterSaved(saved, { ...filters, order: "saved" }), [paper, other]);
  assert.deepEqual(filterSaved(saved, { ...filters, query: "co2 LI 10.48550 杨明" }), [paper]);
  assert.deepEqual(filterSaved(saved, { ...filters, source: "arxiv", year: "2025" }), [paper]);
  assert.deepEqual(filterSaved(saved, { ...filters, source: "arxiv", year: "2026" }), []);
});

Deno.test("A failed-source retry preserves good results, notes and pagination, and replaces failed diagnostics", () => {
  const previous = {
    results: [paper],
    sort: "date",
    hasMore: true,
    diagnostics: [{ source: "arxiv", status: "limited" }, { source: "chemrxiv", status: "error" }],
    notes: ["arXiv 扫描达到上限", "ChemRxiv 检索失败"],
  };
  const response = {
    papers: [other, other],
    hasMore: false,
    notes: [],
    interpreted: "query",
    diagnostics: [{ source: "chemrxiv", status: "ok" }],
  };
  const result = mergeSearch(previous, response, 0, true, sourceName);
  assert.deepEqual(result.results, [other, paper]);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.notes, ["arXiv 扫描达到上限"]);
  assert.deepEqual(result.diagnostics, [previous.diagnostics[0], response.diagnostics[0]]);
  const newSearch = mergeSearch(previous, response, 0, false, sourceName);
  assert.deepEqual(newSearch.results, [other]);
  assert.equal(newSearch.hasMore, false);
  const more = mergeSearch({ ...previous, sort: "relevance" }, response, 1, false, sourceName);
  assert.deepEqual(more.results, [paper, other]);
});

Deno.test("Pagination and selected citations keep the highest revision for a UID", () => {
  const first = { ...paper, version: 1, updated: "2026-01-01T00:00:00Z" };
  const revised = { ...paper, version: 2, title: "Revised CO2 analysis" };
  const previous = { results: [first], sort: "date" };
  const response = { papers: [revised, first], hasMore: false, notes: [], diagnostics: [] };
  const page = mergeSearch(previous, response, 1, false, sourceName);
  assert.deepEqual(page.results, [revised]);
  assert.equal(latestRevision(revised, first), revised);
  const corrected = { ...revised, title: "Final title", updated: "2025-02-03T00:00:00Z" };
  assert.equal(latestRevision(revised, corrected), corrected);
  assert.equal(latestRevision(corrected, revised), corrected);
  assert.ok(citationText(page.results, "bib", sourceName).includes(revised.title));
});

Deno.test("BibTeX protects title case and TeX metacharacters and assigns unique keys", () => {
  const a = { ...paper, uid: "arxiv:a_b" };
  const b = { ...paper, uid: "arxiv:a/b", title: "} \n \\input{bad}" };
  const bib = citationText([a, a, b], "bib", sourceName);
  assert.equal(bib.match(/@misc/g)?.length, 2);
  assert.ok(bib.includes("@misc{arxiv:a-b-2,"));
  assert.ok(bib.includes("title = {{CO₂ \\& H₂O at 50\\%}}"));
  assert.ok(bib.includes("author = {A. Li and 杨明}"));
  assert.ok(bib.includes("eprint = {1234.56789}"));
  assert.ok(!bib.includes("\\input"));
});

Deno.test("RIS preserves Unicode and one record per paper, with no injected tags or unsafe URLs", () => {
  const p = { ...paper, title: "Data\r\nER  - \nTY  - BOOK", url: "javascript:alert(1)", doi: undefined };
  const ris = citationText([p, p], "ris", sourceName);
  assert.equal(ris.match(/^TY {2}- /gm)?.length, 1);
  assert.equal(ris.match(/^ER {2}- /gm)?.length, 1);
  assert.ok(ris.includes("AU  - A. Li\r\nAU  - 杨明\r\nPY  - 2025"));
  assert.ok(!ris.includes("UR  - ") && !ris.includes("DO  - "));
  assert.equal(publicLink("https://user:pass@example.org/foo"), "");
  assert.equal(publicLink(paper.url), paper.url);
});

Deno.test("Saved filters include abstract terms, feedback, local files and the last update", () => {
  const a = { ...paper, abstract: "Visible-light catalysis", hasPdf: true, rating: 1, updated: "2026-11-01" };
  const criteria = { query: "visible Li", rating: "1", pdf: "yes", order: "updated", year: "", source: "" };
  assert.deepEqual(filterSaved([other, a], criteria), [a]);
  assert.deepEqual(filterSaved([a], { ...criteria, pdf: "no" }), []);
  assert.deepEqual(filterSaved([a], { ...criteria, rating: "0" }), []);
  assert.deepEqual(filterSaved([other, a], { ...criteria, query: "", rating: "", pdf: "" }), [a, other]);
});

Deno.test("CSV review sheets keep Unicode, escape quotes and guard spreadsheet formula cells", () => {
  const a = { ...paper, title: '  =1+2, "check"', abstract: "α\nbeta", url: "data:text/html,test" };
  const csv = citationText([a, a], "csv", sourceName);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.equal(csv.trimEnd().split("\r\n").length, 2);
  assert.ok(csv.includes(`"'=1+2, ""check"""`));
  assert.ok(csv.includes("α beta") && csv.includes("杨明") && csv.includes(paper.doi));
  assert(!csv.includes("data:text/html"));
});

Deno.test("Markdown reading lists use safe links and escape content without inventing metadata", () => {
  const a = { ...paper, title: "Title [A] <b>", url: "https://example.org/p(a)", abstract: "CO₂ uptake" };
  const b = { ...other, url: "javascript:alert(1)", doi: undefined };
  const md = citationText([a, a, b], "md", sourceName);
  assert.equal(md.match(/^## /gm)?.length, 2);
  assert.ok(md.includes("Title \\[A\\] &lt;b&gt;") && md.includes("CO₂ uptake"));
  assert.ok(md.includes("https://example.org/p%28a%29") && md.includes(paper.doi));
  assert(!md.includes("javascript:") && !md.includes("undefined"));
});

Deno.test("Knowledge-base filters combine note, tag, plain abstract, feedback and PDF presence", () => {
  const annotated = {
    ...paper, starred: false, rating: 1, hasPdf: true, note: "机理跟踪", tags: ["电催化"], status: "reading",
    abstract: "CO$_{2}$ uptake", abstractPlain: "CO2 uptake", title: "A new result",
  };
  const criteria = { scope: "reading", query: "CO2 机理", tag: "电催化", rating: "1", pdf: "yes" };
  assert.deepEqual(filterSaved([annotated, other], criteria), [annotated]);
  assert.deepEqual(filterSaved([annotated], { ...criteria, rating: "-1" }), []);
  assert.deepEqual(filterSaved([annotated], { ...criteria, pdf: "no" }), []);
  const rated = { ...paper, starred: false, rating: -1 };
  assert.deepEqual(filterSaved([rated], { scope: "library", rating: "-1" }), [rated]);
});

Deno.test("Personal exports preserve notes while public reading sheets omit them", () => {
  const a = { ...paper, title: "  =2+2", tags: ["电催化"], note: "@private", abstract: "α test" };
  const newer = { ...a, version: 2, title: "+newer" };
  const rich = exportText([a, newer], "csv", sourceName);
  assert.ok(rich.startsWith("\ufeffTitle,Authors,Source"));
  assert.ok(rich.includes("电催化") && rich.includes("'@private") && rich.includes("'+newer"));
  assert.ok(!rich.includes("=2+2"));
  assert.ok(!citationText([a], "csv", sourceName).includes("@private"));
  const sheet = citationText([a], "md", sourceName);
  assert.ok(sheet.includes("- [ ] 已读") && !sheet.includes("@private"));
  const card = exportText([a], "md", sourceName);
  assert.ok(card.startsWith("---\ntitle:") && card.includes("## Notes\n\n@private"));
});
