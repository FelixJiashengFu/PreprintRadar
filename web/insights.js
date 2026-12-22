// 雷达洞察 — Research intelligence dashboard (zero external chart dependencies, 书香 SVG).

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function activityChartSvg(days) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const w = 680;
  const h = 156;
  const padL = 28;
  const padR = 10;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / Math.max(1, days.length);
  const barW = Math.max(8, Math.min(22, step * 0.62));

  const ticks = max > 1 ? [0, Math.floor(max / 2), max] : [0, 1];
  const grid = ticks.map((val) => {
    const y = padT + plotH * (1 - val / max);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid"/>` +
      `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis">${val}</text>`;
  }).join("");

  const bars = days.map((d, i) => {
    const bh = d.count / max * plotH;
    const x = padL + i * step + (step - barW) / 2;
    const y = padT + plotH - bh;
    const cls = d.count ? "chart-bar" : "chart-bar zero";
    const showLabel = i === 0 || i === days.length - 1 || i % 3 === 0;
    return `<g><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" class="${cls}">` +
      `<title>${esc(d.day)}：${d.count} 篇</title></rect>` +
      (d.count ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(11, y - 4).toFixed(1)}" text-anchor="middle" class="chart-val">${d.count}</text>` : "") +
      (showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" class="chart-axis">${esc(d.label)}</text>` : "") +
      `</g>`;
  }).join("");

  return `<svg class="activity-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="最近 21 天文献趋势">${grid}${bars}</svg>`;
}

export function renderInsightsView(data, { srcName, I }) {
  const k = data.kpi;
  const kpis = [
    ["收录文献", k.totalPapers, `${k.coveredSources} 个来源`],
    ["未读推荐", k.unreadCount, `累计推荐 ${k.totalRecs} 篇`],
    ["个人收藏", k.starredCount, `笔记 ${k.notedCount} · 标签 ${k.taggedCount}`],
    ["相关性反馈", k.likedCount + k.dislikedCount, `相关 ${k.likedCount} / 不相关 ${k.dislikedCount}`],
    ["活跃主题", k.activeTopics, "定时追踪中"],
  ];

  const srcRows = data.sourceStats.slice(0, 14).map((s) => {
    const maxCount = Math.max(1, data.sourceStats[0]?.count ?? 1);
    const pct = Math.max(4, Math.round((s.count / maxCount) * 100));
    return `<tr>
      <td><span class="src ${esc(s.source)}">${esc(srcName(s.source))}</span></td>
      <td><div class="mini-bar"><span style="width:${pct}%"></span><b>${s.count}</b></div></td>
      <td class="num">${s.avgScore != null ? s.avgScore : "—"}</td>
      <td class="num">${s.liked}</td>
      <td class="num">${s.starred}</td>
    </tr>`;
  }).join("");

  const topicRows = data.topicStats.map((t) => `<tr>
    <td><button type="button" class="link-btn" data-act="insight-topic" data-id="${t.id}">${esc(t.name)}</button>${t.enabled ? "" : ' <span class="pill gone">已停用</span>'}</td>
    <td class="num">${t.count}</td>
    <td class="num">${t.unread}</td>
    <td class="num">${t.avgScore != null ? t.avgScore : "—"}</td>
    <td class="num">${t.liked}</td>
  </tr>`).join("");

  const terms = data.trendingTerms.map((t) =>
    `<button type="button" class="term-pill${t.rising ? " rising" : ""}" data-act="insight-search" data-q="${esc(t.term)}" title="近 7 天出现 ${t.recentCount} 次${t.rising ? `（较前期升温 ${t.lift}×）` : ""}">` +
    `${t.rising ? '<span class="rise-dot" aria-hidden="true">↑</span>' : ""}${esc(t.term)}<small>${t.recentCount}</small></button>`
  ).join("");

  const authors = data.topAuthors.map((a) => `<div class="author-row">
    <div class="grow">
      <button type="button" class="link-btn" data-act="insight-author" data-author="${esc(a.name)}"><b>${esc(a.name)}</b></button>
      <div class="muted">${a.count} 篇 · ${a.sources.slice(0, 3).map(srcName).map(esc).join("、")}${a.latestDate ? ` · 最近 ${esc(a.latestDate)}` : ""}</div>
    </div>
    <button type="button" class="btn small ghost" data-act="track-author" data-author="${esc(a.name)}" title="创建针对此作者的持续订阅主题">${I("plus")}追踪</button>
  </div>`).join("");

  const cats = data.topCategories.map((c) =>
    `<button type="button" class="chip" data-act="insight-search" data-q="${esc(`cat:${c.category}`)}" title="按分类检索">${esc(c.category)} <small>${c.count}</small></button>`
  ).join("");

  const tags = data.topTags.map((t) =>
    `<button type="button" class="chip on" data-act="insight-tag" data-tag="${esc(t.tag)}">#${esc(t.tag)} <small>${t.count}</small></button>`
  ).join("");

  const taste = data.tasteProfile;
  const maxPos = Math.max(0.01, ...(taste.positive.map((x) => x.weight)));
  const maxNeg = Math.max(0.01, ...(taste.negative.map((x) => x.weight)));
  const tasteHtml = taste.active
    ? `<div class="taste-cols">
        <div>
          <h4>偏好加权词（👍）</h4>
          <div class="taste-bars">${
      taste.positive.map((x) =>
        `<button type="button" class="taste-row pos" data-act="insight-search" data-q="${esc(x.term)}">` +
        `<span>${esc(x.term)}</span><div class="bar"><i style="width:${Math.round((x.weight / maxPos) * 100)}%"></i></div></button>`
      ).join("")
    }</div>
        </div>
        <div>
          <h4>降权排除词（👎）</h4>
          ${
      taste.negative.length
        ? `<div class="taste-bars">${
          taste.negative.map((x) =>
            `<div class="taste-row neg"><span>${esc(x.term)}</span><div class="bar"><i style="width:${Math.round((x.weight / maxNeg) * 100)}%"></i></div></div>`
          ).join("")
        }</div>`
        : `<p class="muted">还没有标记「不相关」的论文，点 👎 后会在这里显示模型学到的降权特征词。</p>`
    }
        </div>
      </div>`
    : `<div class="muted">在推荐或搜索卡片上点击「相关 / 不相关」后，TF-IDF 个性化画像会在这里透明展示学到的正向与负向特征词。</div>`;

  const emptyNote = !k.totalPapers
    ? `<div class="empty"><img src="icon.svg" alt=""><h2>暂无文献数据</h2><p>添加兴趣主题或搜索并收藏论文后，就可以查看近 21 天的趋势、热门关键词和推荐偏好。</p>
      <div class="more"><a class="btn primary" href="#/topics">去添加兴趣主题</a> <a class="btn" href="#/search">去搜索</a></div></div>`
    : "";

  return `<div class="page">
    <div class="page-head">
      <div>
        <h1>雷达洞察</h1>
        <div class="sub">根据本机文献库统计近期论文、常见关键词、活跃作者和推荐偏好。</div>
      </div>
      <div class="tools">
        <button class="btn" data-act="refresh-insights">${I("refresh")}刷新统计</button>
      </div>
    </div>
    ${
    emptyNote || `
    <div class="kpi-grid">
      ${
      kpis.map(([label, val, sub]) =>
        `<div class="kpi-card"><span class="kpi-label">${esc(label)}</span><b class="kpi-val">${val}</b><small>${esc(sub)}</small></div>`
      ).join("")
    }
    </div>
    <section class="section insight-box">
      <h2>近 21 天${k.totalRecs ? "每日推荐篇数" : "论文更新篇数"}</h2>
      <div class="chart-box">${activityChartSvg(data.dailyActivity)}</div>
    </section>
    <div class="insight-grid">
      <section class="section insight-box">
        <h2>近期热门关键词</h2>
        <p class="muted">↑ 表示近 7 天提及该词的论文占比至少为前期估计值的 1.5 倍。点击关键词开始搜索。</p>
        <div class="term-cloud">${terms || '<span class="muted">积累更多论文后会自动提取热词。</span>'}</div>
      </section>
      <section class="section insight-box">
        <h2>活跃作者</h2>
        <p class="muted">点击作者名可按作者检索，点「追踪」可一键创建该作者的定时订阅主题。</p>
        <div class="author-list">${authors || '<span class="muted">暂无重复出现的作者。</span>'}</div>
      </section>
    </div>
    <section class="section insight-box">
      <h2>推荐偏好（TF-IDF）</h2>
      ${tasteHtml}
    </section>
    <div class="insight-grid">
      <section class="section insight-box">
        <h2>来源分布与平均推荐分</h2>
        ${
      srcRows
        ? `<table class="insight-table"><thead><tr><th>平台</th><th>篇数</th><th class="num">均分</th><th class="num">👍</th><th class="num">★</th></tr></thead><tbody>${srcRows}</tbody></table>`
        : '<p class="muted">暂无来源记录。</p>'
    }
      </section>
      <section class="section insight-box">
        <h2>主题表现与自定义标签</h2>
        ${
      topicRows
        ? `<table class="insight-table"><thead><tr><th>主题</th><th class="num">推荐</th><th class="num">未读</th><th class="num">均分</th><th class="num">👍</th></tr></thead><tbody>${topicRows}</tbody></table>`
        : '<p class="muted">尚未创建兴趣主题。</p>'
    }
        ${tags ? `<h3 class="sub-h">我的标签</h3><div class="chips">${tags}</div>` : ""}
        ${cats ? `<h3 class="sub-h">高频学科分类</h3><div class="chips">${cats}</div>` : ""}
      </section>
    </div>`
  }
  </div>`;
}
