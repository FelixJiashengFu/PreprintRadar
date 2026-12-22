/** Pure helpers shared by the desktop and web UIs. */
export function publicLink(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return "";
  try {
    const url = new URL(value);
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}

const plain = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const fold = (value) => value.normalize("NFKC").toLowerCase();

/** Match every word, including across fields. Ignore publication timezone when testing a calendar year. */
export function filterSaved(papers, { query = "", source = "", year = "", order = "saved", tag = "", scope = "starred", rating = "", pdf = "" }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const tagKey = fold(tag);
  const visible = papers.filter((p) => {
    const inScope = scope === "library"
      ? (p.starred || !!p.note?.trim() || !!(p.tags?.length) || !!p.status || !!p.rating)
      : scope === "noted"
      ? !!p.note?.trim()
      : scope === "reading"
      ? p.status === "reading"
      : scope === "done"
      ? p.status === "done"
      : scope === "liked"
      ? p.rating > 0
      : !!p.starred;
    if (!inScope || (source && p.source !== source) || (year && !p.published.startsWith(year))) return false;
    if (rating && String(p.rating ?? 0) !== rating) return false;
    if (pdf && !!p.hasPdf !== (pdf === "yes")) return false;
    if (tagKey && !(p.tags ?? []).some((t) => fold(t) === tagKey)) return false;
    if (!words.length) return true;
    const text = fold([p.title, ...(p.authors ?? []), p.doi, p.extId, p.abstractPlain ?? p.abstract, ...(p.tags ?? []), p.note].join(" "));
    return words.every((word) => text.includes(word));
  });
  if (order === "date") visible.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  if (order === "updated") visible.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
  if (order === "title") visible.sort((a, b) => a.title.localeCompare(b.title));
  if (order === "score") visible.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return visible;
}

/** Providers can repeat a UID across pages and return older metadata on a later request. */
export function latestRevision(previous, incoming) {
  if (!previous) return incoming;
  const difference = (incoming.version ?? 1) - (previous.version ?? 1);
  if (difference !== 0) return difference > 0 ? incoming : previous;
  return Date.parse(incoming.updated) > Date.parse(previous.updated) ? incoming : previous;
}

/** A retry only covers the failed sources of the current page. Keep previous results, notes and pagination. */
export function mergeSearch(previous, response, page, retry, sourceName) {
  const papers = new Map((page || retry ? previous.results : []).map((p) => [p.uid, p]));
  for (const p of response.papers) papers.set(p.uid, latestRevision(papers.get(p.uid), p));
  const diagnostics = new Map((retry ? previous.diagnostics : []).map((d) => [d.source, d]));
  const oldNotes = retry
    ? previous.notes.filter((note) =>
      !previous.diagnostics.some((d) => d.status === "error" && note.startsWith(sourceName(d.source)))
    )
    : [];
  for (const d of response.diagnostics ?? []) diagnostics.set(d.source, d);
  const results = [...papers.values()];
  results.sort((a, b) =>
    (previous.sort === "relevance" ? b.score - a.score : 0) ||
    Date.parse(b.updated) - Date.parse(a.updated) || a.uid.localeCompare(b.uid)
  );
  return {
    page,
    results,
    interpreted: response.interpreted,
    hasMore: response.hasMore || (retry && previous.hasMore),
    diagnostics: [...diagnostics.values()],
    notes: [...new Set([...oldNotes, ...response.notes])],
  };
}

const specials = {
  "\\": "\\textbackslash{}",
  "{": "\\textbraceleft{}",
  "}": "\\textbraceright{}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};
const latex = (s) => plain(s).replace(/[\\{}~^%&#$_]/g, (c) => specials[c] ?? "\\" + c);

// Treat article metadata as text even if a title starts with a spreadsheet formula prefix.
const csvField = (value) => {
  const text = plain(value);
  return '"' + (/^[=+\-@＝＋－＠]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
};
const mdField = (value) =>
  plain(value).replace(/([\\*_~|[\]`])/g, "\\$1").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function reviewFile(papers, format, sourceName) {
  const unique = new Map();
  for (const p of papers) unique.set(p.uid, latestRevision(unique.get(p.uid), p));
  if (format === "csv") {
    const rows = [["题名", "作者", "来源", "首次发表", "更新日期", "版本", "DOI", "编号", "链接", "摘要"]];
    for (const p of unique.values()) {
      rows.push([
        p.title, p.authors.join(" · "), sourceName(p.source), p.published?.slice(0, 10), p.updated?.slice(0, 10),
        p.version, p.doi, p.extId, publicLink(p.url), p.abstractPlain ?? p.abstract,
      ]);
    }
    return "\uFEFF" + rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
  }
  const lines = ["# 预印本阅读清单", ""];
  for (const p of unique.values()) {
    const url = publicLink(p.url).replaceAll("(", "%28").replaceAll(")", "%29");
    const title = mdField(p.title);
    lines.push("## " + (url ? "[" + title + "](" + url + ")" : title), "");
    if (p.authors.length) lines.push(mdField(p.authors.join(", ")), "");
    lines.push([sourceName(p.source), p.updated?.slice(0, 10), p.doi || p.extId].filter(Boolean).map(mdField).join(" · "), "");
    if (p.abstract) lines.push("> " + mdField(p.abstractPlain ?? p.abstract), "");
    lines.push("- [ ] 已读", "- 笔记", "");
  }
  return lines.join("\n");
}

/** One record per UID. Keep original Unicode names and never infer a journal or an unknown year. */
export function citationText(papers, format, sourceName) {
  if (format === "csv" || format === "md") return reviewFile(papers, format, sourceName);
  const ids = new Set();
  const keys = new Set();
  const records = [];
  for (const p of papers) {
    if (ids.has(p.uid)) continue;
    ids.add(p.uid);
    const year = /^\d{4}/.exec(p.published)?.[0];
    const authors = p.authors.map(plain).filter(Boolean);
    const url = publicLink(p.url);
    const source = sourceName(p.source);
    if (format === "ris") {
      const fields = [
        ["TY", "UNPB"],
        ["TI", p.title],
        ...authors.map((a) => ["AU", a]),
        ["PY", year],
        ["PB", source],
        ["DO", p.doi],
        ["UR", url],
        ["M3", "Preprint"],
      ];
      records.push(fields.filter(([, v]) => v).map(([k, v]) => k + "  - " + plain(v)).join("\r\n") + "\r\nER  - ");
    } else {
      const stem = p.uid.replace(/[^A-Za-z0-9:.-]+/g, "-");
      let key = stem;
      for (let i = 2; keys.has(key.toLowerCase()); i++) key = stem + "-" + i;
      keys.add(key.toLowerCase());
      const fields = [
        ["title", "{" + latex(p.title) + "}"],
        ["author", authors.map((a) => latex(a).replace(/\band\b/gi, (word) => "{" + word + "}")).join(" and ")],
        ["year", year],
        ["howpublished", latex(source) + " preprint"],
        ["doi", latex(p.doi)],
        ["url", latex(url)],
      ];
      if (p.source === "arxiv") fields.push(["archivePrefix", "arXiv"], ["eprint", latex(p.extId)]);
      records.push(
        "@misc{" + key + ",\n" +
          fields.filter(([, v]) => v).map(([k, v]) => "  " + k + " = {" + v + "}").join(",\n") + "\n}",
      );
    }
  }
  const eol = format === "ris" ? "\r\n" : "\n";
  return records.join(eol + eol) + eol;
}

const csvCell = (v) => {
  const raw = String(v ?? "").replace(/\r\n/g, "\n");
  const s = typeof v === "string" && /^[=+\-@＝＋－＠]/u.test(raw.trimStart()) ? "'" + raw : raw;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Extended academic export formats: CSL-JSON (Zotero/Typst/Pandoc), UTF-8 BOM CSV, Obsidian Markdown. */
export function exportText(papers, format, sourceName) {
  if (format === "bib" || format === "ris") return citationText(papers, format, sourceName);
  if (format === "reading") return citationText(papers, "md", sourceName);
  if (format === "sheet") return citationText(papers, "csv", sourceName);
  const byId = new Map();
  for (const p of papers) byId.set(p.uid, latestRevision(byId.get(p.uid), p));
  const unique = [...byId.values()];
  if (format === "csl") {
    const items = unique.map((p) => {
      const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(p.published ?? "");
      const dateParts = m ? [m.slice(1).filter(Boolean).map(Number)] : undefined;
      const author = (p.authors ?? []).map(plain).filter(Boolean).map((name) => {
        const parts = name.split(/\s+/);
        return parts.length > 1
          ? { given: parts.slice(0, -1).join(" "), family: parts[parts.length - 1] }
          : { literal: name };
      });
      const url = publicLink(p.url);
      return {
        id: p.uid.replace(/[^A-Za-z0-9:.-]+/g, "-"),
        type: "article",
        genre: "preprint",
        title: plain(p.title),
        ...(author.length ? { author } : {}),
        ...(dateParts ? { issued: { "date-parts": dateParts } } : {}),
        publisher: sourceName(p.source),
        ...(p.doi ? { DOI: plain(p.doi) } : {}),
        ...(url ? { URL: url } : {}),
        ...(p.abstract ? { abstract: plain(p.abstract) } : {}),
        ...(p.note ? { note: p.note } : {}),
      };
    });
    return JSON.stringify(items, null, 2) + "\n";
  }
  if (format === "csv") {
    const header = ["Title", "Authors", "Source", "Published", "Updated", "Version", "DOI", "URL", "PDF", "Categories", "Tags", "Status", "Rating", "Note"];
    const rows = unique.map((p) => [
      plain(p.title),
      (p.authors ?? []).map(plain).join("; "),
      sourceName(p.source),
      (p.published ?? "").slice(0, 10),
      (p.updated ?? "").slice(0, 10),
      p.version ?? 1,
      p.doi ?? "",
      publicLink(p.url),
      publicLink(p.pdfUrl),
      (p.categories ?? []).join("; "),
      (p.tags ?? []).join("; "),
      p.status ?? "",
      p.rating ?? 0,
      p.note ?? "",
    ]);
    return "\ufeff" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  }
  // Obsidian / Notion ready Markdown with YAML frontmatter
  const blocks = unique.map((p) => {
    const url = publicLink(p.url);
    const pdf = publicLink(p.pdfUrl);
    const yamlStr = (s) => JSON.stringify(plain(s));
    const fm = [
      "---",
      `title: ${yamlStr(p.title)}`,
      `source: ${yamlStr(sourceName(p.source))}`,
      `uid: ${yamlStr(p.uid)}`,
      `date: ${(p.published ?? "").slice(0, 10) || ""}`,
      ...(p.doi ? [`doi: ${yamlStr(p.doi)}`] : []),
      ...(url ? [`url: ${yamlStr(url)}`] : []),
      ...(pdf ? [`pdf: ${yamlStr(pdf)}`] : []),
      ...(p.authors?.length ? [`authors: [${p.authors.map(yamlStr).join(", ")}]`] : []),
      ...(p.tags?.length ? [`tags: [${p.tags.map(yamlStr).join(", ")}]`] : []),
      ...(p.status ? [`status: ${yamlStr(p.status)}`] : []),
      "---",
    ].join("\n");
    const lines = [
      fm,
      "",
      `# ${plain(p.title)}`,
      "",
      `**Authors**: ${(p.authors ?? []).map(plain).join(", ") || "—"}  `,
      `**Source**: ${sourceName(p.source)} · **Date**: ${(p.updated || p.published || "").slice(0, 10)}${p.doi ? ` · **DOI**: \`${p.doi}\`` : ""}`,
      ...(url ? [`**Links**: [Preprint](${url})${pdf ? ` · [PDF](${pdf})` : ""}`] : []),
      ...(p.enrichment?.publishedIn ? [`**Published in**: ${p.enrichment.publishedIn.journal}${p.enrichment.publishedIn.year ? ` (${p.enrichment.publishedIn.year})` : ""}`] : []),
      ...(p.aiSummary ? ["", "## AI 速读", "", `> **${p.aiSummary.zhTitle}**`, ">", `> ${p.aiSummary.tldr}`, "", ...p.aiSummary.highlights.map((h) => `- ${h}`)] : []),
      ...(p.note?.trim() ? ["", "## Notes", "", p.note.trim()] : []),
      ...(p.abstract ? ["", "## Abstract", "", p.abstract.trim()] : []),
    ];
    return lines.join("\n");
  });
  return blocks.join("\n\n---\n\n") + "\n";
}

/** One-click single-paper formatted citation for quick clipboard copy. */
export function formatQuickCitation(p, style, sourceName) {
  const year = /^\d{4}/.exec(p.published ?? "")?.[0] ?? "n.d.";
  const authors = (p.authors ?? []).map(plain).filter(Boolean);
  const url = publicLink(p.url);
  const src = sourceName(p.source);
  if (style === "bib") return citationText([p], "bib", sourceName).trim();
  if (style === "ris") return citationText([p], "ris", sourceName).trim();
  if (style === "md") {
    const first = authors[0] ? `${authors[0]}${authors.length > 1 ? " et al." : ""}` : src;
    return url ? `[${plain(p.title)}](${url}) — ${first} (${year}, ${src})` : `${plain(p.title)} — ${first} (${year}, ${src})`;
  }
  if (style === "apa") {
    const au = authors.length > 6
      ? `${authors.slice(0, 5).join(", ")}, ..., & ${authors[authors.length - 1]}`
      : authors.length > 1
      ? `${authors.slice(0, -1).join(", ")}, & ${authors[authors.length - 1]}`
      : (authors[0] ?? src);
    const id = p.doi ? `https://doi.org/${p.doi}` : url;
    return `${au} (${year}). ${plain(p.title)}. ${src}.${id ? " " + id : ""}`;
  }
  // nature / science style
  const au = authors.length > 5 ? `${authors[0]} et al.` : (authors.join(", ") || src);
  const id = p.doi ? `https://doi.org/${p.doi}` : url;
  return `${au} ${plain(p.title)}. ${src} (${year}).${id ? " " + id : ""}`;
}
