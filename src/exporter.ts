/**
 * "One-click PDF export". Three outputs:
 *   merged   — one PDF: generated table of contents + every paper, with bookmarks
 *   separate — a folder: one PDF per paper + "00 目录与摘要.pdf"
 *   digest   — one PDF of titles, links and abstracts (no full texts)
 * arXiv PDFs are downloaded directly. ChemRxiv only serves PDFs to real browsers, so those are opened
 * in the user's browser and picked up from the Downloads folder once saved.
 */
import type { PDFDocument } from "pdf-lib";
import { buildCollection, loadPaperPdf, paperFilename, pdfMarkers } from "./collection.ts";
import { createExportFolder, writeUnique } from "./output.ts";
import { textContents, textDigest } from "./pdftext.ts";
import { join } from "node:path";
import { APP_NAME, PDF_CACHE, type Settings, TMP_DIR, VERSION } from "./config.ts";
import * as db from "./db.ts";
import { politeFetch } from "./http.ts";
import { log } from "./log.ts";
import { errMsg } from "./recommend.ts";
import { sourceInfo } from "./sources/registry.ts";
import { htmlToPdf, openUrl } from "./system.ts";
import { sourceSummary, coverHtml, digestHtml, type Entry, placeholderHtml } from "./templates.ts";
import { plainTitle, safeFilename, stampLocal } from "./text.ts";
import type { ExportMode, Paper, Source } from "./types.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type ItemState = "pending" | "ready" | "browser" | "failed";

export interface JobItem {
  uid: string;
  title: string;
  source: string;
  state: ItemState;
  note?: string;
  file?: string;
}

export interface Job {
  id: string;
  mode: ExportMode;
  title: string;
  status: "running" | "waiting" | "building" | "done" | "error";
  items: JobItem[];
  createdAt: string;
  finishedAt?: string;
  output?: string;
  message?: string;
  skipWait: boolean;
  waitUntil?: number;
  auto: boolean;
}

export const MODE_LABEL: Record<ExportMode, string> = { merged: "合并为一个PDF", separate: "逐篇PDF", digest: "摘要清单PDF" };

const jobs = new Map<string, Job>();

export const getJob = (id: string) => jobs.get(id) ?? null;

export function recentJobs(): Job[] {
  for (const [id, j] of jobs) {
    if (j.finishedAt && Date.now() - Date.parse(j.finishedAt) > 3_600_000) jobs.delete(id);
  }
  return [...jobs.values()].reverse();
}

export function skipWait(id: string) {
  const j = jobs.get(id);
  if (j) j.skipWait = true;
}

export function startExport(uids: string[], mode: ExportMode, title?: string, auto = false): Job {
  const papers = db.getPapers([...new Set(uids)]);
  if (!papers.length) throw new Error("没有找到要导出的文章");
  const job: Job = {
    id: crypto.randomUUID().slice(0, 8),
    mode,
    title: title?.trim() || `文献合集（${papers.length}篇）`,
    status: "running",
    items: papers.map((p) => ({ uid: p.uid, title: plainTitle(p.title), source: p.source, state: "pending" })),
    createdAt: new Date().toISOString(),
    skipWait: false,
    auto,
  };
  jobs.set(job.id, job);
  runJob(job, papers).catch((e) => {
    job.status = "error";
    job.message = errMsg(e);
    job.finishedAt = new Date().toISOString();
    log(`export ${job.id} failed`, e);
  });
  return job;
}

// ---------------------------------------------------------------- PDF cache and acquisition

const cacheFile = (p: Paper) => join(PDF_CACHE, `${p.source}_${p.extId.replace(/[^\w.-]+/g, "_")}_v${p.version}.pdf`);

/** Browsers can expose a PDF before the last bytes have reached the disk. */
export function isPdfFile(path: string): boolean {
  try {
    using f = Deno.openSync(path);
    const size = f.statSync().size;
    const head = new Uint8Array(Math.min(size, 1031));
    const tail = new Uint8Array(Math.min(size, 4096));
    f.readSync(head);
    f.seekSync(size - tail.length, Deno.SeekMode.Start);
    f.readSync(tail);
    return pdfMarkers(head, tail);
  } catch {
    return false;
  }
}

export function cachedPdf(p: Paper): string | null {
  const f = cacheFile(p);
  return isPdfFile(f) ? f : null;
}

export function storePdf(p: Paper, bytes: Uint8Array): string {
  if (!pdfMarkers(bytes)) throw new Error("这不是完整的 PDF 文件");
  Deno.mkdirSync(PDF_CACHE, { recursive: true });
  const f = cacheFile(p);
  const tmp = join(PDF_CACHE, `${crypto.randomUUID()}.part`);
  try {
    Deno.writeFileSync(tmp, bytes, { createNew: true });
    Deno.renameSync(tmp, f);
  } finally {
    try { Deno.removeSync(tmp); } catch { /* already renamed */ }
  }
  return f;
}

const slugKey = (s: string) => plainTitle(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Sites name downloads after their id: chemrxiv.15010774_v1.pdf, ssrn-7629359.pdf, preprints202610.1718.v1.pdf */
const DOWNLOAD_PREFIX: Partial<Record<Source, string>> = {
  chemrxiv: "chemrxiv",
  ssrn: "ssrn",
  essoar: "essoar",
  authorea: "authorea",
  preprints: "preprints",
};
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A PDF the user saved from the browser, recognised by the site's file name for it or by the title. */
export function findInDownloads(p: Paper, dir: string): string | null {
  if (!dir || !p.extId) return null;
  const id = escRe(p.extId.toLowerCase());
  const prefix = DOWNLOAD_PREFIX[p.source];
  const idRe = prefix
    ? new RegExp(`${prefix}[^a-z0-9]*${id}(?:v[0-9]+)?(?![a-z0-9])`)
    : p.extId.length >= 6
    ? new RegExp(`(?<![a-z0-9])${id}(?:v[0-9]+)?(?![a-z0-9])`)
    : /(?!)/;
  const titleKey = slugKey(p.title);
  const versionRe = new RegExp(`${id}[._-]?v([0-9]+)(?![0-9])`, "i");
  let best: { path: string; mtime: number } | null = null;
  try {
    for (const e of Deno.readDirSync(dir)) {
      if (!e.isFile || !/\.pdf$/i.test(e.name)) continue;
      const byId = idRe.test(e.name.toLowerCase());
      const byTitle = titleKey.length >= 20 && slugKey(e.name).includes(titleKey);
      if (!byId && !byTitle) continue;
      const version = e.name.match(versionRe)?.[1];
      if (version && Number(version) !== p.version) continue;
      const full = join(dir, e.name);
      try {
        const mtime = Deno.statSync(full).mtime?.getTime() ?? 0;
        if ((!best || mtime > best.mtime) && isPdfFile(full)) best = { path: full, mtime };
      } catch { /* a browser download was renamed while we scanned */ }
    }
  } catch { /* folder missing */ }
  return best?.path ?? null;
}

function adopt(p: Paper, from: string, it: JobItem) {
  try {
    it.file = storePdf(p, Deno.readFileSync(from));
  } catch (e) {
    log("Could not import downloaded PDF", errMsg(e));
    return false;
  }
  it.state = "ready";
  it.note = "已从下载文件夹导入";
  return true;
}

async function acquire(p: Paper, it: JobItem, downloadsDir: string) {
  const cached = cachedPdf(p);
  if (cached) {
    it.state = "ready";
    it.file = cached;
    return;
  }
  const saved = findInDownloads(p, downloadsDir);
  if (saved && adopt(p, saved, it)) return;
  // ChemRxiv, SSRN, ESSOAr… answer programs with a Cloudflare challenge: don't knock, hand it to the browser
  if (sourceInfo(p.source).pdf === "browser") {
    it.state = "browser";
    it.note = "需在浏览器中下载";
    return;
  }
  try {
    const res = await politeFetch(p.pdfUrl, { timeoutMs: 180_000, retries: 2, accept: "application/pdf" });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (res.ok && pdfMarkers(bytes)) {
      it.file = storePdf(p, bytes);
      it.state = "ready";
    } else if (res.status === 403 || /html/i.test(res.headers.get("content-type") ?? "")) {
      it.state = "browser";
      it.note = "网站不让程序下载，需在浏览器中下载";
    } else {
      it.state = "failed";
      it.note = res.ok ? "收到的 PDF 不完整" : `下载失败（HTTP ${res.status}）`;
    }
  } catch (e) {
    it.state = "failed";
    it.note = `下载失败：${errMsg(e)}`;
  }
}

/** Open blocked PDFs in the browser and wait (≤5 min) for them to appear in Downloads. */
async function waitForBrowser(job: Job, byUid: Map<string, Paper>, s: Settings) {
  const pending = job.items.filter((i) => i.state === "browser");
  if (!pending.length || job.auto || !s.openBrowserForBlocked) return;
  for (const it of pending.slice(0, 10)) {
    openUrl(byUid.get(it.uid)!.pdfUrl);
    await sleep(500);
  }
  job.status = "waiting";
  job.waitUntil = Date.now() + 5 * 60_000;
  while (Date.now() < job.waitUntil && !job.skipWait) {
    await sleep(2000);
    let left = 0;
    for (const it of job.items) {
      if (it.state !== "browser") continue;
      const p = byUid.get(it.uid)!;
      const cached = cachedPdf(p); // A drag-and-drop upload also satisfies a waiting export.
      if (cached) {
        it.file = cached;
        it.state = "ready";
        it.note = "已导入 PDF";
        continue;
      }
      const f = findInDownloads(p, s.downloadsDir);
      if (!f || !adopt(p, f, it)) left++;
    }
    if (!left) break;
  }
  job.waitUntil = undefined;
}

// ---------------------------------------------------------------- PDF assembly

async function printHtml(html: string, outPdf: string): Promise<boolean> {
  Deno.mkdirSync(TMP_DIR, { recursive: true });
  const htmlPath = join(TMP_DIR, `${crypto.randomUUID()}.html`);
  Deno.writeTextFileSync(htmlPath, html);
  try {
    return await htmlToPdf(htmlPath, outPdf);
  } finally {
    try {
      Deno.removeSync(htmlPath);
    } catch { /* ignore */ }
  }
}

async function htmlDoc(html: string): Promise<PDFDocument | null> {
  const pdfPath = join(TMP_DIR, `${crypto.randomUUID()}.pdf`);
  try {
    if (!(await printHtml(html, pdfPath))) return null;
    return await loadPaperPdf(Deno.readFileSync(pdfPath));
  } catch (e) {
    log("htmlDoc failed", e);
    return null;
  } finally {
    try {
      Deno.removeSync(pdfPath);
    } catch { /* ignore */ }
  }
}

async function buildMerged(job: Job, entries: Entry[], subtitle: string) {
  return await buildCollection({
    title: job.title,
    creator: `${APP_NAME} ${VERSION}`,
    entries,
    read(i) {
      const it = job.items[i];
      return it.state === "ready" && it.file ? Deno.readFileSync(it.file) : null;
    },
    failed(i, e) {
      job.items[i].state = "failed";
      job.items[i].note = "PDF 无法合并，已保留链接";
      log(`Cannot merge ${job.items[i].uid}`, errMsg(e));
    },
    placeholders: (missing) => htmlDoc(placeholderHtml(missing)),
    cover: async () =>
      await htmlDoc(coverHtml(job.title, subtitle, entries)) ?? await textContents(job.title, subtitle, entries),
  });
}

async function buildSeparate(job: Job, entries: Entry[], subtitle: string, folder: string) {
  for (const [i, entry] of entries.entries()) {
    const it = job.items[i];
    if (it.state !== "ready" || !it.file) {
      entry.missing = true;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = Deno.readFileSync(it.file);
      await loadPaperPdf(bytes);
    } catch (e) {
      it.state = "failed";
      it.note = "PDF 无法读取，已保留链接";
      entry.missing = true;
      log(`Cannot read ${it.uid}`, errMsg(e));
      continue;
    }
    const name = paperFilename(entry.paper, i, entries.length);
    Deno.writeFileSync(join(folder, name), bytes, { createNew: true });
    entry.file = name;
  }
  const index = await buildDigest(job, entries, subtitle);
  Deno.writeFileSync(join(folder, "00 目录与摘要.pdf"), index, { createNew: true });
}

async function buildDigest(job: Job, entries: Entry[], subtitle: string): Promise<Uint8Array> {
  const doc = await htmlDoc(digestHtml(job.title, subtitle, entries)) ?? await textDigest(job.title, subtitle, entries);
  return await doc.save();
}

async function runJob(job: Job, papers: Paper[]) {
  const s = db.getSettings();
  const byUid = new Map(papers.map((p) => [p.uid, p]));
  if (job.mode !== "digest") {
    for (const it of job.items) await acquire(byUid.get(it.uid)!, it, s.downloadsDir);
    await waitForBrowser(job, byUid, s);
  }
  job.status = "building";
  Deno.mkdirSync(s.exportDir, { recursive: true });
  const rec = db.recInfo(papers.map((p) => p.uid));
  const entries: Entry[] = papers.map((p) => ({ paper: p, matched: rec.get(p.uid)?.matched }));
  const stamp = stampLocal();
  const subtitle = `${papers.length} 篇 · ${sourceSummary(papers)} · ${stamp.slice(0, 10)} ${stamp.slice(11, 13)}:${stamp.slice(13)} 生成`;
  const stem = `${stamp} ${safeFilename(job.title, 60)}`;

  if (job.mode === "merged") {
    const bytes = await buildMerged(job, entries, subtitle);
    job.output = writeUnique(s.exportDir, stem, ".pdf", bytes);
  } else if (job.mode === "separate") {
    const folder = createExportFolder(s.exportDir, stem);
    await buildSeparate(job, entries, subtitle, folder);
    job.output = folder;
  } else {
    const bytes = await buildDigest(job, entries, subtitle);
    job.output = writeUnique(s.exportDir, stem, " 摘要.pdf", bytes);
    for (const it of job.items) it.state = "ready";
  }
  const nMissing = job.mode === "digest" ? 0 : entries.filter((e) => e.missing).length;
  db.addExport({ mode: job.mode, title: job.title, n: papers.length, nMissing, path: job.output, status: "ok" });
  job.status = "done";
  job.finishedAt = new Date().toISOString();
  job.message = nMissing ? `已导出，${nMissing} 篇未包含 PDF（见目录中的链接）` : "已导出";
  log(`export ${job.id} done → ${job.output} (${nMissing} missing)`);
}
