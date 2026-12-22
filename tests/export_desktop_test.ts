import assert from "node:assert/strict";
import { join } from "node:path";
import type { Paper } from "../src/types.ts";

// Isolate settings, cached PDFs, logs and the fallback renderer from the user's installation.
Deno.test("desktop: concurrent jobs, skipped briefs and full-window counts", async () => {
  const dir = Deno.makeTempDirSync();
  const keys = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA", "PREPRINT_RADAR_HOME", "PREPRINT_RADAR_NO_BROWSER"];
  const previous = keys.map((key) => Deno.env.get(key));
  try {
    for (const key of keys) Deno.env.set(key, dir);
    Deno.env.set("PREPRINT_RADAR_NO_BROWSER", "1");
    const { DATA_DIR } = await import("../src/config.ts");
    assert.equal(DATA_DIR, dir);
    const db = await import("../src/db.ts");
    const { startExport, storePdf } = await import("../src/exporter.ts");
    const { simpleTextDoc } = await import("../src/pdftext.ts");
    const { loadPaperPdf } = await import("../src/collection.ts");
    const { briefInfo, generateBrief, lastBriefDay } = await import("../src/brief.ts");
    db.openDb(":memory:");
    db.saveSettings({ ...db.getSettings(), exportDir: dir, downloadsDir: dir, openBrowserForBlocked: false });

    assert.ok((await generateBrief("manual")).skipped);
    assert.equal(lastBriefDay(), null, "an empty preview must not skip the day's automatic brief");
    const paper: Paper = {
      source: "arxiv",
      extId: "2610.00001",
      uid: "arxiv:2610.00001",
      title: "Study of models",
      authors: ["A. Doe"],
      abstract: "Sample abstract.",
      url: "https://example.org/test",
      pdfUrl: "https://example.org/test.pdf",
      version: 1,
      published: "2026-10-01",
      updated: "2026-10-02",
      categories: [],
    };
    for (let i = 0; i < 32; i++) {
      const p: Paper = i === 0 ? paper : {
        ...paper,
        source: i >= 30 ? "chemrxiv" : "arxiv",
        extId: String(i),
        uid: "new:" + i,
      };
      db.upsertPaper(p);
      db.insertRec(p.uid, 1, [1], 95 - i, []);
    }
    const bytes = await (await simpleTextDoc([{ text: "Test document", size: 11 }])).save();
    storePdf(paper, bytes);
    const modes = ["digest", "digest", "separate", "separate", "merged", "merged"] as const;
    const jobs = modes.map((mode) => startExport([paper.uid, "new:31"], mode, "Reading", true));
    for (let i = 0; i < 200 && jobs.some((j) => !j.finishedAt); i++) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.ok(jobs.every((j) => j.status === "done"));
    assert.equal(new Set(jobs.map((j) => j.output)).size, jobs.length);
    assert.ok(jobs.every((j) => j.items.every((it) => it.state !== "pending")));
    assert.equal(db.listExports().length, jobs.length);
    assert.ok(db.listExports().every((e) => e.nMissing === (e.mode === "digest" ? 0 : 1)));
    for (const job of jobs) {
      const path = job.mode === "separate" ? join(job.output!, "00 目录与摘要.pdf") : job.output!;
      const doc = await loadPaperPdf(Deno.readFileSync(path));
      assert.equal(doc.getPageCount(), job.mode === "merged" ? 3 : 1);
    }
    const brief = await generateBrief("manual");
    assert.equal(brief.n, 32);
    const html = Deno.readTextFileSync(brief.path!);
    assert.ok(html.includes("arXiv 30 · ChemRxiv 2"));
    assert.ok(html.includes("另有 2 篇未列出"));
    assert.ok((await generateBrief("auto")).skipped);
    assert.equal(briefInfo().last?.path, brief.path);
  } finally {
    keys.forEach((key, i) => previous[i] === undefined ? Deno.env.delete(key) : Deno.env.set(key, previous[i]!));
    for (const item of Deno.readDirSync(dir)) {
      const file = join(dir, item.name);
      if (item.isDirectory) for (const sub of Deno.readDirSync(file)) Deno.removeSync(join(file, sub.name));
      Deno.removeSync(file);
    }
    Deno.removeSync(dir);
  }
});
