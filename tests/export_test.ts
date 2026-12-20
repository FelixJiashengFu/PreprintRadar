import assert from "node:assert/strict";
import { join } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { buildCollection, loadPaperPdf, pdfMarkers } from "../src/collection.ts";
import { findInDownloads, isPdfFile } from "../src/exporter.ts";
import { createExportFolder, writeUnique } from "../src/output.ts";
import { simpleTextDoc, textDigest } from "../src/pdftext.ts";
import { digestHtml, type Entry, sourceSummary } from "../src/templates.ts";
import type { Paper } from "../src/types.ts";
import { startWebExport } from "../src/web/export.ts";

const sample: Paper = {
  uid: "arxiv:2610.00001",
  source: "arxiv",
  extId: "2610.00001",
  version: 2,
  title: "A study of competing models",
  authors: ["Ada Lovelace"],
  abstract: "We compare the models.",
  published: "2026-10-25T00:00:00Z",
  updated: "2026-10-25T00:00:00Z",
  categories: [],
  url: "https://example.org/one",
  pdfUrl: "https://example.org/one.pdf",
};
const encode = (text: string) => new TextEncoder().encode(text);
const malformed = encode("%PDF-1.7\nno objects\n%%EOF");

Deno.test("export: same-minute files and folders do not overwrite their predecessors", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const a = writeUnique(dir, "reading", ".html", encode("first"));
    const b = writeUnique(dir, "reading", ".html", encode("second"));
    assert.equal(a, join(dir, "reading.html"));
    assert.equal(b, join(dir, "reading (2).html"));
    assert.equal(Deno.readTextFileSync(a), "first");
    assert.equal(Deno.readTextFileSync(b), "second");
    assert.notEqual(createExportFolder(dir, "reading"), createExportFolder(dir, "reading"));
  } finally {
    for (const file of Deno.readDirSync(dir)) Deno.removeSync(join(dir, file.name));
    Deno.removeSync(dir);
  }
});

Deno.test("export: partial downloads and a different version must not shadow a complete file", async () => {
  const good = await (await simpleTextDoc([{ text: "Test", size: 10 }])).save();
  assert.ok(pdfMarkers(good));
  const dir = Deno.makeTempDirSync();
  try {
    const file = join(dir, "2610.00001v2.pdf");
    const other = join(dir, "2610.00001v1.pdf");
    Deno.writeFileSync(file, good.subarray(0, good.length - 10));
    Deno.writeFileSync(other, good);
    assert.equal(isPdfFile(file), false);
    assert.equal(findInDownloads(sample, dir), null);
    Deno.writeFileSync(file, good);
    Deno.writeFileSync(join(dir, "2610.00001v2 (1).pdf"), encode("%PDF-1.4"));
    assert.equal(findInDownloads(sample, dir), file);
  } finally {
    for (const file of Deno.readDirSync(dir)) Deno.removeSync(join(dir, file.name));
    Deno.removeSync(dir);
  }
});

Deno.test("export: invalid PDFs become placeholders before calculating page numbers and bookmarks", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([101, 101]);
  doc.addPage([102, 102]);
  const bytes = await doc.save();
  const entries: Entry[] = [sample, sample, sample, sample].map((paper) => ({ paper }));
  const failed: number[] = [];
  const merged = await buildCollection({
    title: "Reading",
    creator: "test",
    entries,
    read: (i) => [bytes, malformed, null, bytes][i],
    failed: (i) => failed.push(i),
    cover: async () => {
      assert.deepEqual(entries.map((e) => e.missing), [false, true, true, false]);
      const cover = await PDFDocument.create();
      cover.addPage([100, 100]);
      cover.addPage([100, 100]);
      return cover;
    },
  });
  const result = await loadPaperPdf(merged);
  assert.equal(result.getPageCount(), 8);
  assert.deepEqual(failed, [1]);
  assert.deepEqual(entries.map((entry) => entry.startPage), [3, 5, 6, 7]);
  assert.equal(result.getPage(6).getWidth(), 101);
  assert.ok(result.catalog.has(PDFName.of("Outlines")));
});

Deno.test("export: digest fallback retains long abstracts and prevents active URLs", async () => {
  const entry = {
    paper: { ...sample, abstract: "Full abstract. ".repeat(900), url: "javascript:alert(1)", pdfUrl: "data:,bad" },
    missing: true,
  };
  const fallback = await textDigest("Reading", "Summary", [entry]);
  assert.ok(fallback.getPageCount() > 1);
  assert.ok(!fallback.getPage(0).node.Annots()?.size());
  const html = digestHtml("Reading", "Summary", [entry]);
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes('href="data:'));
  assert.equal(sourceSummary([sample, { ...sample, source: "osf" }, sample]), "arXiv 2 · OSF Preprints 1");
});

Deno.test("web export: broken full texts are reported with a usable link in the downloaded ZIP index", async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = { createElement: () => ({ click() {}, remove() {} }), body: { append() {} } };
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
  globalThis.fetch = () => Promise.resolve(new Response(malformed));
  try {
    const job = startWebExport([sample], "separate", "Reading", () => undefined);
    for (let i = 0; i < 100 && !job.finishedAt; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(job.status, "done", job.message);
    assert.equal(job.failed, 1);
    assert.equal(job.ready, 0);
    assert.equal(job.links[0]?.url, sample.pdfUrl);
    const zip = await (await originalFetch(job.output!)).text();
    URL.revokeObjectURL(job.output!);
    assert.ok(zip.includes("PDF 未包含"));
    assert.ok(zip.includes(`href="${sample.pdfUrl}"`));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
