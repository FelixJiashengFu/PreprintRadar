/** Prepare only a fresh temporary library for the AppKit integration test. */
import * as db from "../src/db.ts";
import { DATA_DIR } from "../src/config.ts";
import { simpleTextDoc } from "../src/pdftext.ts";
import { storePdf } from "../src/exporter.ts";

if (!Deno.env.get("PREPRINT_RADAR_HOME")) throw new Error("Missing test directory");
Deno.mkdirSync(DATA_DIR); // refuse to write to an existing directory
db.openDb();
db.saveSettings({
  ...db.getSettings(),
  exportDir: DATA_DIR,
  downloadsDir: DATA_DIR,
  briefEnabled: false,
  openBrowserForBlocked: false,
  notify: false,
});
const paper = {
  source: "arxiv" as const,
  uid: "arxiv:0000.00001",
  extId: "0000.00001",
  title: "催化测试 Sample Paper",
  version: 1,
  url: "https://example.org/",
  pdfUrl: "",
  authors: ["Ada Li"],
  categories: [],
  abstract: "Test of soluble catalysts.",
  published: "2026-01-01",
  updated: "2026-01-02",
};
db.upsertPaper(paper);
db.setMark(paper.uid, { starred: true });
storePdf(paper, await (await simpleTextDoc([{ text: "Sample Body", size: 14 }])).save());
