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
export function filterSaved(papers, { query, source, year, order }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const visible = papers.filter((p) => {
    if (!p.starred || (source && p.source !== source) || (year && !p.published.startsWith(year))) return false;
    if (!words.length) return true;
    const text = fold([p.title, ...p.authors, p.doi, p.extId].join(" "));
    return words.every((word) => text.includes(word));
  });
  if (order === "date") visible.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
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

/** One record per UID. Keep original Unicode names and never infer a journal or an unknown year. */
export function citationText(papers, format, sourceName) {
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
