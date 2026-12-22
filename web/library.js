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
export function filterSaved(papers, { query, source, year, order, rating = "", pdf = "" }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const visible = papers.filter((p) => {
    if (!p.starred || (source && p.source !== source) || (year && !p.published.startsWith(year))) return false;
    if (rating && String(p.rating ?? 0) !== rating) return false;
    if (pdf && !!p.hasPdf !== (pdf === "yes")) return false;
    if (!words.length) return true;
    const text = fold([p.title, ...p.authors, p.doi, p.extId, p.abstract].join(" "));
    return words.every((word) => text.includes(word));
  });
  if (order === "date") visible.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  if (order === "updated") visible.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
  if (order === "title") visible.sort((a, b) => a.title.localeCompare(b.title));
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
        p.version, p.doi, p.extId, publicLink(p.url), p.abstract,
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
    if (p.abstract) lines.push("> " + mdField(p.abstract), "");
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
