// 文献精览与个人知识库抽屉 — Detail drawer, OpenAlex enrichment, AI summary, notes, tags, similar papers.
import { exportText, formatQuickCitation, publicLink } from "./library.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const STATUS_LABEL = { "": "未标记", reading: "待精读", done: "已精读" };

export async function copyText(text, toast, label = "已复制到剪贴板") {
  try {
    const native = globalThis.webkit?.messageHandlers?.copyRadarText;
    if (native) {
      if (!await native.postMessage({ text })) return toast("未能复制到剪贴板", true);
    } else await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } finally { ta.remove(); }
    toast(copied ? label : "未能复制到剪贴板", !copied);
  }
}

function renderBreakdown(b) {
  if (!b) return "";
  const row = (label, val, cls = "") =>
    `<div class="bd-row"><span>${label}</span><div class="bd-track"><i class="${cls}" style="width:${Math.max(2, Math.min(100, val))}%"></i></div><b>${val}</b></div>`;
  const hits = [
    b.titleHits ? `标题命中 ${b.titleHits}` : "",
    b.abstractHits ? `摘要命中 ${b.abstractHits}` : "",
    b.authorHits ? `作者命中 ${b.authorHits}` : "",
    b.categoryHits ? `分类命中 ${b.categoryHits}` : "",
  ].filter(Boolean).join(" · ");
  return `<section class="drawer-card">
    <div class="drawer-card-head"><h3>相关度评分透视</h3>${hits ? `<small>${esc(hits)}</small>` : ""}</div>
    <div class="bd-list">
      ${row("关键词匹配", b.keyword, "kw")}
      ${row("时效新鲜度", b.recency, "rec")}
      ${b.similarity != null ? row("品味相似度", b.similarity, "sim") : ""}
    </div>
  </section>`;
}

function renderEnrichment(e) {
  if (!e) {
    return `<div class="muted">通过 OpenAlex 和 Crossref 查找发表线索、引用数据、作者机构和开放获取 PDF。请核对题名、作者和 DOI。</div>`;
  }
  const pub = e.publishedIn
    ? `<div class="pub-callout"><b>关联发表记录 · ${esc(e.publishedIn.journal)}</b>${e.publishedIn.year ? ` (${e.publishedIn.year})` : ""}${
      e.publishedIn.url ? ` · <a href="${esc(publicLink(e.publishedIn.url))}" target="_blank" rel="noopener">查看正式版</a>` : ""
    }${e.publishedIn.doi ? ` · <code>${esc(e.publishedIn.doi)}</code>` : ""}</div>`
    : `<div class="muted">尚未找到关联发表记录，可能是上游数据尚未收录。</div>`;
  const metrics = `<div class="enrich-metrics">
    <div><span>被引次数</span><b>${e.citedByCount != null ? e.citedByCount : "—"}</b></div>
    <div><span>参考文献</span><b>${e.referencedWorksCount != null ? e.referencedWorksCount : "—"}</b></div>
    ${e.oaPdfUrl ? `<div><span>开放获取 PDF</span><a class="btn small" href="${esc(publicLink(e.oaPdfUrl))}" target="_blank" rel="noopener">直达 OA PDF</a></div>` : ""}
    ${e.openAlexUrl ? `<div><span>OpenAlex</span><a href="${esc(publicLink(e.openAlexUrl))}" target="_blank" rel="noopener">查看档案</a></div>` : ""}
  </div>`;
  const inst = e.institutions?.length ? `<div class="enrich-sub"><b>机构：</b>${e.institutions.map(esc).join(" · ")}</div>` : "";
  const concepts = e.concepts?.length
    ? `<div class="chips" style="margin-top:6px">${e.concepts.map((c) => `<span class="tag kw">${esc(c)}</span>`).join("")}</div>`
    : "";
  return pub + metrics + inst + concepts;
}

function renderAiSummary(ai, aiReady) {
  if (!ai) {
    if (!aiReady) {
      return `<div class="muted">启用可选 BYOK AI 助手（支持本机免费 Ollama、DeepSeek、OpenAI、Gemini）后，可一键生成结构化中文精要卡片与推荐标签。<a href="#/settings" data-drawer="close-nav">前往设置 →</a></div>`;
    }
    return `<div class="muted">点击上方「AI 中文速读」生成中文标题翻译、核心结论、方法亮点、局限性与推荐标签。结果会保存在本机，重新生成会再次调用模型。</div>`;
  }
  return `<div class="ai-card">
    <div class="ai-zh-title">${esc(ai.zhTitle)}</div>
    <p class="ai-tldr"><b>核心结论：</b>${esc(ai.tldr)}</p>
    ${ai.highlights?.length ? `<ul class="ai-hl">${ai.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}
    ${ai.limitations ? `<div class="ai-lim"><b>边界与局限：</b>${esc(ai.limitations)}</div>` : ""}
    ${
    ai.suggestedTags?.length
      ? `<div class="ai-tags"><span class="muted">推荐标签（点击采纳）：</span>${
        ai.suggestedTags.map((t) => `<button type="button" class="chip" data-drawer="adopt-tag" data-tag="${esc(t)}">+ ${esc(t)}</button>`).join("")
      }</div>`
      : ""
  }
    <small class="muted">模型：${esc(ai.model)} · 已本地缓存</small>
  </div>`;
}

let drawerRequest = 0;
export async function openPaperDrawer(uid, ctx) {
  const { api, state, srcName, fmtDate, I, toast, fail, onPaperUpdated, searchAuthor, trackAuthor, searchSimilar, searchCategory, openOther } = ctx;
  const host = document.querySelector("#drawer");
  if (!host) return;
  const request = ++drawerRequest;
  const active = () => request === drawerRequest && !host.hidden;
  const close = () => {
    if (!active()) return;
    host.hidden = true;
    host.innerHTML = "";
    host.onclick = null;
  };
  host.onclick = (ev) => {
    if (ev.target === host || ev.target.closest('[data-drawer="close"]')) close();
  };
  host.hidden = false;
  host.innerHTML = `<div class="drawer-panel"><header class="drawer-head"><h2>文献精览</h2><button class="btn ghost x" data-drawer="close">${I("x")}</button></header>
    <div class="drawer-body"><div class="banner"><span class="spinner"></span>正在载入文献详情与相似论文…</div></div></div>`;

  let detail;
  try {
    detail = await api(`/api/paper?uid=${encodeURIComponent(uid)}`);
  } catch (e) {
    if (!active()) return;
    const cached = state.papers.get(uid);
    if (!cached) {
      host.hidden = true;
      return fail(e);
    }
    detail = { paper: cached, similar: [], keyTerms: [], suggestedQuery: "" };
  }

  if (!active()) return;
  const p = detail.paper;
  let tags = [...(p.tags ?? [])];
  let note = p.note ?? "";
  let status = p.status ?? "";

  const render = () => {
    // A slow enrichment response must never reopen a closed drawer or discard typing in progress.
    if (!active()) return;
    const oldNote = host.querySelector("#drawer-note");
    const draft = oldNote?.value ?? note;
    const position = host.querySelector(".drawer-body")?.scrollTop ?? 0;
    const refocus = oldNote && oldNote === document.activeElement;
    const link = publicLink(p.url);
    const pdf = publicLink(p.pdfUrl);
    const allTags = (state.app?.tags ?? []).map((x) => x.tag).filter((t) => !tags.some((cur) => cur.toLowerCase() === t.toLowerCase()));
    const alsoOn = (p.alsoOn ?? []).map((a) => {
      const u = publicLink(a.url);
      return u
        ? `<a class="src ${esc(a.source)}" href="${esc(u)}" target="_blank" rel="noopener" title="同文亦收录于 ${esc(srcName(a.source))}">同时收录于 ${esc(srcName(a.source))}</a>`
        : `<span class="src ${esc(a.source)}">${esc(srcName(a.source))}</span>`;
    }).join(" ");

    host.innerHTML = `<div class="drawer-panel" role="dialog" aria-modal="true" aria-label="文献精览">
      <header class="drawer-head">
        <div class="meta">
          <span class="src ${esc(p.source)}">${esc(srcName(p.source))}</span>
          <span>${fmtDate(p.updated || p.published)}</span>
          ${p.version > 1 ? `<span class="ver">v${p.version}</span>` : ""}
          ${p.score != null ? `<span class="score ${p.score >= 65 ? "high" : p.score >= 40 ? "mid" : ""}">${p.score}</span>` : ""}
          ${alsoOn}
        </div>
        <button class="btn ghost x" data-drawer="close" aria-label="关闭">${I("x")}</button>
      </header>
      <div class="drawer-body">
        <h2 class="drawer-title" lang="en">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${p.titleHtml}</a>` : p.titleHtml}</h2>
        ${
      p.authors?.length
        ? `<div class="drawer-authors">${
          p.authors.slice(0, 24).map((a) =>
            `<span class="author-chip"><button type="button" data-drawer="author-search" data-author="${esc(a)}" title="搜索此作者的论文">${esc(a)}</button>` +
            `<button type="button" class="author-track" data-drawer="author-track" data-author="${esc(a)}" title="追踪此作者">+</button></span>`
          ).join("")
        }${p.authors.length > 24 ? `<span class="muted"> 等共 ${p.authors.length} 位作者</span>` : ""}</div>`
        : ""
    }
        <div class="drawer-meta-bar">
          ${p.doi ? `<span>DOI: <code>${esc(p.doi)}</code> <button class="btn small ghost" data-drawer="copy-doi">复制</button></span>` : ""}
          ${p.journalRef ? `<span>期刊备注: ${esc(p.journalRef)}</span>` : ""}
          ${p.comment ? `<span>备注: ${esc(p.comment)}</span>` : ""}
          ${
      p.categories?.length
        ? `<div class="chips">${p.categories.map((c) => `<button type="button" class="chip" data-drawer="cat-search" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div>`
        : ""
    }
        </div>
        <div class="drawer-quick-actions">
          ${link ? `<a class="btn small" href="${esc(link)}" target="_blank" rel="noopener">打开原文页</a>` : ""}
          ${pdf ? `<a class="btn small primary" href="${esc(pdf)}" target="_blank" rel="noopener">${I("file")}打开 PDF</a>` : ""}
          ${p.hasPdf ? `<button class="btn small" data-drawer="local-pdf">${I("folder")}本地 PDF</button>` : ""}
          <button class="btn small${p.starred ? " primary" : ""}" data-drawer="star">${I("star")}${p.starred ? "已收藏" : "收藏"}</button>
          <button class="btn small${p.rating > 0 ? " primary" : ""}" data-drawer="like">${I("up")}相关</button>
          <button class="btn small${p.rating < 0 ? " primary" : ""}" data-drawer="dislike">${I("down")}不相关</button>
        </div>

        <div class="drawer-cite-bar">
          <span class="muted">一键复制：</span>
          <button class="btn small ghost" data-drawer="copy-cite" data-style="bib">BibTeX</button>
          <button class="btn small ghost" data-drawer="copy-cite" data-style="apa">APA</button>
          <button class="btn small ghost" data-drawer="copy-cite" data-style="nature">Nature</button>
          <button class="btn small ghost" data-drawer="copy-cite" data-style="md">Markdown 链接</button>
          <button class="btn small ghost" data-drawer="copy-obsidian">Obsidian 笔记卡片</button>
        </div>

        ${renderBreakdown(p.breakdown)}

        <section class="drawer-card">
          <div class="drawer-card-head">
            <h3>发表状态与被引核验（OpenAlex）</h3>
            <button class="btn small" data-drawer="enrich">${I("refresh")}${p.enrichment ? "重新核验" : "查发表与被引"}</button>
          </div>
          <div id="drawer-enrich-body">${renderEnrichment(p.enrichment)}</div>
        </section>

        <section class="drawer-card">
          <div class="drawer-card-head">
            <h3>AI 中文速读卡片</h3>
            ${
      state.app?.aiReady
        ? `<button class="btn small" data-drawer="ai-sum">${I("spark")}${p.aiSummary ? "重新生成" : "AI 中文速读"}</button>`
        : ""
    }
          </div>
          <div id="drawer-ai-body">${renderAiSummary(p.aiSummary, !!state.app?.aiReady)}</div>
        </section>

        <section class="drawer-card">
          <div class="drawer-card-head"><h3>摘要</h3></div>
          <div class="drawer-abstract" lang="en">${p.abstractHtml || "<p>（上游元数据未提供摘要）</p>"}</div>
        </section>

        <section class="drawer-card">
          <div class="drawer-card-head">
            <h3>个人标签与阅读笔记</h3>
            <div class="status-pills">${
      ["", "reading", "done"].map((st) =>
        `<button type="button" class="chip${status === st ? " on" : ""}" data-drawer="status" data-val="${st}">${STATUS_LABEL[st]}</button>`
      ).join("")
    }</div>
          </div>
          <div class="tag-editor">
            <div class="chips" id="drawer-tags">${
      tags.map((t) => `<span class="tag user-tag">#${esc(t)} <button type="button" data-drawer="rm-tag" data-tag="${esc(t)}" aria-label="移除标签">×</button></span>`).join("")
    }</div>
            <div class="tag-add-row">
              <input type="text" id="drawer-tag-in" placeholder="输入标签按回车添加，如：精读、电催化、综述素材">
              <button type="button" class="btn small" data-drawer="add-tag">添加</button>
            </div>
            ${
      allTags.length
        ? `<div class="chips tag-suggest"><span class="muted">常用标签：</span>${
          allTags.slice(0, 10).map((t) => `<button type="button" class="chip ghost-chip" data-drawer="quick-tag" data-tag="${esc(t)}">+ ${esc(t)}</button>`).join("")
        }</div>`
        : ""
    }
          </div>
          <textarea id="drawer-note" rows="5" placeholder="写下你的批注、实验启发、公式要点或组会讨论记录（支持 Markdown，Ctrl/⌘+S 保存）…">${esc(draft)}</textarea>
          <div class="drawer-note-foot">
            <small class="muted">笔记与标签保存在本机，可随「全库备份」跨设备同步。</small>
            <button type="button" class="btn small primary" data-drawer="save-note">保存笔记</button>
          </div>
        </section>

        <section class="drawer-card">
          <div class="drawer-card-head">
            <h3>相似文献雷达</h3>
            ${
      detail.suggestedQuery
        ? `<button class="btn small" data-drawer="search-similar">${I("search")}全网搜相似</button>`
        : ""
    }
          </div>
          ${
      detail.similar?.length
        ? `<div class="similar-list">${
          detail.similar.map((s) =>
            `<button type="button" class="similar-item" data-drawer="open-other" data-uid="${esc(s.paper.uid)}">
              <span class="sim-pct">${s.similarity}%</span>
              <span class="grow"><b>${esc(s.paper.title)}</b><small>${esc(srcName(s.paper.source))} · ${fmtDate(s.paper.updated || s.paper.published)}</small></span>
            </button>`
          ).join("")
        }</div>`
        : `<div class="muted">本机文献库暂未发现高相似度论文，可点击「全网搜相似」跨平台扩展发现。</div>`
    }
        </section>
      </div>
    </div>`;

    const tagIn = host.querySelector("#drawer-tag-in");
    tagIn?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        addTag(tagIn.value).catch(fail);
      }
    });
    const noteEl = host.querySelector("#drawer-note");
    host.querySelector(".drawer-body").scrollTop = position;
    if (refocus) {
      noteEl.focus({ preventScroll: true });
      noteEl.setSelectionRange(oldNote.selectionStart, oldNote.selectionEnd);
    }
    noteEl?.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        saveNote().catch(fail);
      }
    });
  };

  const persistMark = async (patch, msg) => {
    const r = await api("/api/mark", { method: "POST", body: { uid: p.uid, ...patch } });
    if (r.mark) {
      p.starred = r.mark.starred;
      p.rating = r.mark.rating;
      p.note = r.mark.note ?? "";
      p.tags = r.mark.tags ?? [];
      p.status = r.mark.status ?? "";
      tags = [...p.tags];
      note = p.note;
      status = p.status;
    }
    if (patch.read) p.read = true;
    if (r.tags && state.app) state.app.tags = r.tags;
    onPaperUpdated(p);
    render();
    if (msg) toast(msg);
  };

  const addTag = async (raw) => {
    const clean = String(raw ?? "").trim();
    if (!clean) return;
    const next = [...tags, clean];
    await persistMark({ tags: next }, `已添加标签 #${clean}`);
  };

  const saveNote = async () => {
    const val = host.querySelector("#drawer-note")?.value ?? "";
    await persistMark({ note: val }, "笔记已保存");
  };

  host.onclick = async (ev) => {
    if (ev.target === host) return close();
    const el = ev.target.closest("[data-drawer]");
    if (!el) return;
    const act = el.dataset.drawer;
    try {
      if (act === "close") return close();
      if (act === "close-nav") return close();
      if (act === "star") return await persistMark({ starred: !p.starred }, p.starred ? "已取消收藏" : "已收藏");
      if (act === "like") return await persistMark({ rating: p.rating > 0 ? 0 : 1, read: true }, p.rating > 0 ? "已取消标记" : "已标记相关");
      if (act === "dislike") return await persistMark({ rating: p.rating < 0 ? 0 : -1, read: true }, p.rating < 0 ? "已取消标记" : "已标记不相关");
      if (act === "status") return await persistMark({ status: el.dataset.val }, `已设为「${STATUS_LABEL[el.dataset.val]}」`);
      if (act === "add-tag") return await addTag(host.querySelector("#drawer-tag-in")?.value);
      if (act === "quick-tag" || act === "adopt-tag") return await addTag(el.dataset.tag);
      if (act === "rm-tag") return await persistMark({ tags: tags.filter((t) => t !== el.dataset.tag) }, "已移除标签");
      if (act === "save-note") return await saveNote();
      if (act === "copy-doi") return await copyText(p.doi, toast, "DOI 已复制");
      if (act === "copy-cite") return await copyText(formatQuickCitation(p, el.dataset.style, srcName), toast, `已复制 ${el.dataset.style.toUpperCase()} 引用`);
      if (act === "copy-obsidian") return await copyText(exportText([p], "md", srcName), toast, "已复制 Obsidian Markdown 卡片");
      if (act === "local-pdf") return await api("/api/open", { method: "POST", body: { kind: "pdf", target: p.uid } });
      if (act === "author-search") { close(); return searchAuthor(el.dataset.author); }
      if (act === "author-track") { close(); return trackAuthor(el.dataset.author); }
      if (act === "cat-search") { close(); return searchCategory(el.dataset.cat); }
      if (act === "search-similar") { close(); return searchSimilar(detail.suggestedQuery); }
      if (act === "open-other") return openOther(el.dataset.uid);
      if (act === "enrich") {
        el.disabled = true;
        const box = host.querySelector("#drawer-enrich-body");
        if (box) box.innerHTML = `<div class="banner"><span class="spinner"></span>正在查询 OpenAlex / Crossref 发表状态与被引…</div>`;
        const r = await api("/api/paper/enrich", { method: "POST", body: { uid: p.uid, force: !!p.enrichment } });
        p.enrichment = r.enrichment;
        onPaperUpdated(p);
        render();
        toast(r.enrichment?.publishedIn ? `找到关联记录 · ${r.enrichment.publishedIn.journal}` : "学术信息核验完成");
      }
      if (act === "ai-sum") {
        el.disabled = true;
        const box = host.querySelector("#drawer-ai-body");
        if (box) box.innerHTML = `<div class="banner"><span class="spinner"></span>AI 正在精读摘要并提炼中文卡片…</div>`;
        const r = await api("/api/ai/summarize", { method: "POST", body: { uid: p.uid, force: !!p.aiSummary } });
        p.aiSummary = r.summary;
        onPaperUpdated(p);
        render();
        toast("AI 速读卡片已生成并缓存");
      }
    } catch (e) {
      fail(e);
      render();
    }
  };

  render();
}
