/** Native WebKit delegates text exports to NSSavePanel. Browsers use a temporary object URL. */
export function saveText(name, text, mime) {
  const handler = globalThis.webkit?.messageHandlers?.saveRadarFile;
  if (handler) return handler.postMessage({ name, text });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime + ";charset=utf-8" }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** A local, portable copy of subscriptions. No machine paths, browsing history or PDFs. */
export function mountTopicTransfer({ api, toast, refresh }) {
  const host = document.querySelector("#topic-transfer");
  if (!host) return;
  const save = document.createElement("button");
  const load = document.createElement("button");
  for (const btn of [save, load]) {
    btn.className = "btn small";
    btn.type = "button";
  }
  save.textContent = "备份主题";
  load.textContent = "导入主题";
  host.replaceChildren(save, " ", load);
  save.onclick = async () => {
    try {
      const rows = await api("/api/topics");
      if (!rows.length) return toast("还没有可备份的主题");
      const topics = rows.map(({ name, query, sources, arxivCats, enabled }) => ({
        name,
        query,
        sources,
        arxivCats,
        enabled,
      }));
      const data = JSON.stringify({ format: "PreprintRadar/topics", version: 1, topics }, null, 2);
      await saveText("PreprintRadar-topics-" + new Date().toISOString().slice(0, 10) + ".json", data, "application/json");
    } catch (e) {
      toast(e.message, true);
    }
  };
  load.onclick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      load.disabled = true;
      try {
        if (file.size > 5 * 1024 * 1024) throw new Error("请选择 5 MB 以内的主题文件");
        const body = JSON.parse(await file.text());
        if (!Array.isArray(body?.topics) || body.format !== "PreprintRadar/topics" || body.version !== 1) {
          throw new Error("请选择预印本雷达导出的主题 JSON 文件");
        }
        if (
          !confirm(
            "文件含 " + body.topics.length +
              " 个主题。导入时会跳过重复项，新增主题默认暂停，原主题保持不变。继续导入？",
          )
        ) return;
        const r = await api("/api/topics/import", { method: "POST", body });
        await refresh();
        toast("已导入 " + r.added + " 个主题，跳过 " + r.skipped + " 个重复项。请按需启用。");
      } catch (e) {
        toast(e instanceof SyntaxError ? "无法读取 JSON 文件" : e.message, true);
      } finally {
        load.disabled = false;
      }
    };
    input.click();
  };
}
