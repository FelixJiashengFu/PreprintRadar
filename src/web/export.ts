/// <reference lib="dom" />
/**
 * One-click export in the browser. A web page may only fetch PDFs whose server sends CORS headers —
 * of our sources that is arXiv alone — so the others are listed as links (and get a placeholder page
 * in the merged PDF). Desktop can also use downloaded local files.
 */
import { buildCollection, loadPaperPdf, paperFilename, pdfMarkers } from "../collection.ts";
import { errMsg } from "../engine.ts";
import { politeFetch } from "../http.ts";
import { textContents } from "../pdftext.ts";
import { externalUrl } from "../render.ts";
import { sourceName } from "../sources/registry.ts";
import { digestHtml, type Entry, sourceSummary } from "../templates.ts";
import { plainTitle, safeFilename, stampLocal } from "../text.ts";
import type { ExportMode, Paper } from "../types.ts";
import { makeZip } from "../zip.ts";

export interface WebJob {
  id: string;
  mode: ExportMode;
  modeLabel: string;
  title: string;
  status: "running" | "building" | "done" | "error";
  auto: boolean;
  total: number;
  ready: number;
  browser: number;
  failed: number;
  pending: number;
  items: { uid: string; title: string; source: string; state: string; note?: string }[];
  /** blob: URL of the result; `openLabel` set when it is a page to open rather than a download */
  output?: string;
  filename?: string;
  openLabel?: string;
  links: { title: string; url: string; source: string }[];
  message?: string;
  waitLeftMs: number;
  finishedAt?: string;
}

const MODE_LABEL: Record<ExportMode, string> = {
  merged: "合并为一个PDF",
  separate: "逐篇PDF（压缩包）",
  digest: "摘要清单（打印版）",
};

const jobs = new Map<string, WebJob>();
export const getWebJob = (id: string) => jobs.get(id) ?? null;
export const webJobs = () => [...jobs.values()].reverse().slice(0, 6);

/** Retain recent download links but release old in-memory blobs in long-running tabs. */
function pruneJobs() {
  const finished = [...jobs.values()].reverse().filter((j) => j.finishedAt);
  for (const job of finished.slice(6)) {
    if (job.output) URL.revokeObjectURL(job.output);
    jobs.delete(job.id);
  }
}

async function fetchPdf(p: Paper): Promise<Uint8Array | null> {
  if (p.source !== "arxiv") return null;
  try {
    const r = await politeFetch(p.pdfUrl, { timeoutMs: 120_000, retries: 1 });
    const b = new Uint8Array(await r.arrayBuffer());
    return r.ok && pdfMarkers(b) ? b : null;
  } catch {
    return null;
  }
}

function download(data: Uint8Array, type: string, filename: string): string {
  const url = URL.createObjectURL(new Blob([data as unknown as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  return url;
}

function count(job: WebJob) {
  for (const k of ["ready", "browser", "failed", "pending"] as const) job[k] = job.items.filter((i) => i.state === k).length;
}

export function startWebExport(
  papers: Paper[],
  mode: ExportMode,
  title: string,
  matched: (uid: string) => string[] | undefined,
): WebJob {
  const job: WebJob = {
    id: Math.random().toString(36).slice(2, 10),
    mode,
    modeLabel: MODE_LABEL[mode],
    title,
    status: "running",
    auto: false,
    total: papers.length,
    ready: 0,
    browser: 0,
    failed: 0,
    pending: papers.length,
    items: papers.map((p) => ({ uid: p.uid, title: plainTitle(p.title), source: p.source, state: "pending" })),
    links: [],
    waitLeftMs: 0,
  };
  pruneJobs();
  jobs.set(job.id, job);
  run(job, papers, matched).catch((e) => {
    job.status = "error";
    job.message = errMsg(e);
    job.finishedAt = new Date().toISOString();
  });
  return job;
}

async function run(job: WebJob, papers: Paper[], matched: (uid: string) => string[] | undefined) {
  const stamp = stampLocal();
  const day = stamp.slice(0, 10);
  const entries: Entry[] = papers.map((p) => ({ paper: p, matched: matched(p.uid) }));
  const subtitle = `${papers.length} 篇 · ${sourceSummary(papers)} · ${day}`;
  const stem = `${stamp} ${safeFilename(job.title, 60)}`;

  if (job.mode === "digest") {
    const html = digestHtml(job.title, subtitle, entries)
      .replace("</body>", "<script>addEventListener('load',()=>setTimeout(()=>print(),400))</script></body>");
    job.output = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    job.openLabel = "打开打印版";
    job.items.forEach((i) => (i.state = "ready"));
    count(job);
    job.status = "done";
    job.message = "点「打开打印版」，在打印窗口里选「另存为 PDF」";
    job.finishedAt = new Date().toISOString();
    return;
  }

  const pdfs: (Uint8Array | null)[] = [];
  for (const [i, p] of papers.entries()) {
    const it = job.items[i];
    const b = await fetchPdf(p);
    if (b) it.state = "ready";
    else if (p.source === "arxiv") {
      it.state = "failed";
      it.note = "下载失败";
    } else {
      it.state = "browser";
      it.note = "网页版只能链接";
    }
    pdfs.push(b);
    count(job);
  }
  job.status = "building";
  function failed(i: number) {
    job.items[i].state = "failed";
    job.items[i].note = "PDF 无法读取，已保留链接";
    pdfs[i] = null;
  }
  if (job.mode === "merged") {
    const bytes = await buildCollection({
      entries,
      title: job.title,
      creator: "PreprintRadar (web)",
      read: (i) => pdfs[i],
      failed,
      cover: () => {
        const full = entries.filter((e) => !e.missing).length;
        return textContents(`${papers.length} preprints, ${day}`, `${full} full texts · ${sourceSummary(papers)}`, entries);
      },
    });
    job.filename = `${stem}.pdf`;
    job.output = download(bytes, "application/pdf", job.filename);
  } else {
    const files: { name: string; data: Uint8Array }[] = [];
    for (const [i, entry] of entries.entries()) {
      const b = pdfs[i];
      if (b) {
        try {
          await loadPaperPdf(b);
          entry.file = paperFilename(entry.paper, i, papers.length);
          files.push({ name: entry.file, data: b });
        } catch {
          failed(i);
        }
      }
      entry.missing = !entry.file;
    }
    const html = digestHtml(job.title, subtitle, entries);
    files.unshift({ name: "00 目录与摘要.html", data: new TextEncoder().encode(html) });
    job.filename = `${stem}.zip`;
    job.output = download(makeZip(files), "application/zip", job.filename);
  }
  count(job);
  job.links = papers.filter((_, i) => entries[i].missing)
    .map((p) => ({ title: plainTitle(p.title), url: externalUrl(p.pdfUrl) || externalUrl(p.url), source: sourceName(p.source) }));
  job.status = "done";
  job.finishedAt = new Date().toISOString();
  job.message = job.links.length ? `已下载；另外 ${job.links.length} 篇请点下面的链接在新标签页打开` : `已下载 ${job.filename}`;
}
