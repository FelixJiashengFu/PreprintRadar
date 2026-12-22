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

/** Portable export/import of subscriptions (v1) and full workspace knowledge base (v2: topics + library + notes + tags). */
export async function exportWorkspaceJson({ api, toast }) {
  try {
    const data = await api("/api/backup");
    if (!data.topics?.length && !data.library?.length) return toast("当前还没有可备份的主题或收藏");
    const filename = "PreprintRadar-workspace-" + new Date().toISOString().slice(0, 10) + ".json";
    if (await saveText(filename, JSON.stringify(data, null, 2), "application/json") === false) return;
    toast(`已备份 ${data.topics.length} 个主题与 ${data.library.length} 篇个人文献（不含 API Key 与本机路径）`);
  } catch (e) {
    toast(e.message, true);
  }
}

export function importBackupJson({ api, toast, refresh, btn }) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    if (btn) btn.disabled = true;
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("请选择 15 MB 以内的备份文件");
      const body = JSON.parse(await file.text());
      const isWorkspace = body?.format === "PreprintRadar/workspace" && body?.version === 2;
      const isTopics = body?.format === "PreprintRadar/topics" && body?.version === 1 && Array.isArray(body?.topics);
      if (!isWorkspace && !isTopics) {
        throw new Error("请选择预印本雷达导出的工作区备份或主题 JSON 文件");
      }
      if (isWorkspace) {
        const nTopics = Array.isArray(body.topics) ? body.topics.length : 0;
        const nLib = Array.isArray(body.library) ? body.library.length : 0;
        if (
          !confirm(
            `备份含 ${nTopics} 个主题与 ${nLib} 篇文献（含收藏、标签与笔记）。导入时会自动合并去重，新增主题默认暂停。继续导入？`,
          )
        ) return;
        const r = await api("/api/backup/import", { method: "POST", body });
        await refresh();
        toast(`已导入 ${r.addedTopics} 个新主题（跳过 ${r.skippedTopics} 个重复）、合并 ${r.mergedPapers} 篇文献记录`);
      } else {
        if (
          !confirm(
            "文件含 " + body.topics.length +
              " 个主题。导入时会跳过重复项，新增主题默认暂停，原主题保持不变。继续导入？",
          )
        ) return;
        const r = await api("/api/topics/import", { method: "POST", body });
        await refresh();
        toast("已导入 " + r.added + " 个主题，跳过 " + r.skipped + " 个重复项。请按需启用。");
      }
    } catch (e) {
      toast(e instanceof SyntaxError ? "无法读取 JSON 文件" : e.message, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  input.click();
}

export function mountTopicTransfer({ api, toast, refresh }) {
  const host = document.querySelector("#topic-transfer");
  if (!host) return;
  const save = document.createElement("button");
  const full = document.createElement("button");
  const load = document.createElement("button");
  for (const btn of [save, full, load]) {
    btn.className = "btn small";
    btn.type = "button";
  }
  save.textContent = "备份主题";
  full.textContent = "全库备份";
  full.title = "导出全部兴趣主题、收藏、评分、标签与个人笔记（不含 API Key 和本机路径）";
  load.textContent = "导入备份";
  load.title = "兼容主题备份（v1）与全库备份（v2）";
  host.replaceChildren(save, " ", full, " ", load);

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
  full.onclick = () => exportWorkspaceJson({ api, toast });
  load.onclick = () => importBackupJson({ api, toast, refresh, btn: load });
}
