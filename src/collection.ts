/** Shared assembly for desktop and web. Count only pages we actually managed to copy. */
import { PDFDocument, type PDFPage } from "pdf-lib";
import { addOutline, textPlaceholder } from "./pdftext.ts";
import type { Entry } from "./templates.ts";
import { plainTitle, safeFilename, surname } from "./text.ts";
import type { Paper } from "./types.ts";

export function pdfMarkers(head: Uint8Array, tail = head): boolean {
  const decode = new TextDecoder("latin1");
  return /%PDF-\d\.\d/.test(decode.decode(head.subarray(0, 1031))) &&
    decode.decode(tail.subarray(-4096)).includes("%%EOF");
}

export async function loadPaperPdf(bytes: Uint8Array): Promise<PDFDocument> {
  if (!pdfMarkers(bytes)) throw new Error("PDF 文件不完整");
  // pdf-lib cannot decrypt protected content. Ignoring encryption produces unreadable pages.
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  if (!doc.getPageCount()) throw new Error("PDF 文件没有页面");
  return doc;
}

export function paperFilename(p: Paper, index: number, total: number): string {
  const number = String(index + 1).padStart(Math.max(2, String(total).length), "0");
  const year = (p.published || p.updated).slice(0, 4);
  const who = p.authors.length ? surname(p.authors[0]) + " " : "";
  return `${number} ${safeFilename(`${who}${year} - ${p.title}`, 100)}.pdf`;
}

interface CollectionOptions {
  title: string;
  creator: string;
  entries: Entry[];
  read: (index: number) => Uint8Array | null;
  failed: (index: number, error: unknown) => void;
  cover: () => Promise<PDFDocument>;
  placeholders?: (missing: Entry[]) => Promise<PDFDocument | null>;
}

export async function buildCollection(options: CollectionOptions): Promise<Uint8Array> {
  const { entries } = options;
  const out = await PDFDocument.create();
  const pages: PDFPage[][] = [];
  for (const [i, entry] of entries.entries()) {
    pages[i] = [];
    try {
      const bytes = options.read(i);
      if (bytes) {
        const doc = await loadPaperPdf(bytes);
        pages[i] = await out.copyPages(doc, doc.getPageIndices());
      }
    } catch (e) {
      options.failed(i, e);
    }
    entry.missing = !pages[i].length;
  }

  const missing = entries.filter((entry) => entry.missing);
  const placeholders = missing.length ? await options.placeholders?.(missing) : null;
  let ph = 0;
  for (const [i, entry] of entries.entries()) {
    if (!entry.missing) continue;
    if (placeholders && placeholders.getPageCount() === missing.length) {
      pages[i] = await out.copyPages(placeholders, [ph++]);
    } else {
      const doc = await textPlaceholder(entry.paper);
      pages[i] = await out.copyPages(doc, doc.getPageIndices());
    }
  }

  // The table of contents can itself grow by a page as its page numbers get longer.
  let coverPages = 1;
  for (let pass = 0; ; pass++) {
    let page = coverPages + 1;
    entries.forEach((entry, i) => {
      entry.startPage = page;
      page += pages[i].length;
    });
    const cover = await options.cover();
    if (cover.getPageCount() === coverPages) {
      for (const pg of await out.copyPages(cover, cover.getPageIndices())) out.addPage(pg);
      break;
    }
    if (pass >= 3) throw new Error("无法确定目录页码");
    coverPages = cover.getPageCount();
  }
  const marks = [{ title: "目录 Contents", page: 0 }];
  for (const [i, entry] of entries.entries()) {
    marks.push({ title: `${i + 1}. ${plainTitle(entry.paper.title)}`, page: out.getPageCount() });
    for (const pg of pages[i]) out.addPage(pg);
  }
  addOutline(out, marks);
  out.setTitle(options.title);
  out.setCreator(options.creator);
  out.setProducer("PreprintRadar + pdf-lib");
  return await out.save();
}
