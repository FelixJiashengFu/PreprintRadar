// 命令面板 (⌘K / Ctrl+K) 与键盘流导航 (j/k/o/e/s/x/u/d/c/?)

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function mountShortcuts(ctx) {
  let focusedUid = null;
  let paletteOpen = false;
  let activeIdx = 0;

  const host = document.querySelector("#cmdk");

  const visibleCards = () => [...document.querySelectorAll("#main .paper")];

  function focusCard(idx) {
    const cards = visibleCards();
    if (!cards.length) return;
    const clamped = Math.max(0, Math.min(cards.length - 1, idx));
    cards.forEach((c) => c.classList.remove("focused"));
    const target = cards[clamped];
    target.classList.add("focused");
    focusedUid = target.dataset.uid;
    target.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function currentCard() {
    const cards = visibleCards();
    if (!cards.length) return null;
    if (focusedUid) {
      const hit = cards.find((c) => c.dataset.uid === focusedUid);
      if (hit) return hit;
    }
    return cards[0];
  }

  function closePalette() {
    paletteOpen = false;
    if (host) {
      host.hidden = true;
      host.innerHTML = "";
    }
  }

  function openHelp() {
    ctx.openShortcutsModal();
  }

  function openPalette() {
    if (!host) return;
    paletteOpen = true;
    activeIdx = 0;
    const items = ctx.getCommands();
    let filtered = items;

    host.hidden = false;
    host.innerHTML = `<div class="cmdk-box" role="dialog" aria-modal="true" aria-label="命令面板">
      <div class="cmdk-top">
        <input type="text" id="cmdk-in" placeholder="输入命令、页面、主题，或直接粘贴 DOI / arXiv 编号回车…" autocomplete="off">
        <kbd>ESC</kbd>
      </div>
      <div class="cmdk-list" id="cmdk-list"></div>
      <div class="cmdk-foot"><span>↑↓ 选择 · Enter 执行</span><span>按 ? 查看全部快捷键</span></div>
    </div>`;

    const input = host.querySelector("#cmdk-in");
    const listEl = host.querySelector("#cmdk-list");

    const draw = () => {
      const q = input.value.trim().toLowerCase();
      filtered = q
        ? items.filter((it) => `${it.label} ${it.hint ?? ""} ${it.keywords ?? ""}`.toLowerCase().includes(q))
        : items;
      if (q) {
        filtered = [
          ...filtered,
          {
            label: `在全网预印本中搜索「${input.value.trim()}」`,
            hint: "直达搜索 / DOI 解析",
            run: () => ctx.quickSearch(input.value.trim()),
          },
        ];
      }
      if (activeIdx >= filtered.length) activeIdx = Math.max(0, filtered.length - 1);
      listEl.innerHTML = filtered.map((it, i) =>
        `<button type="button" class="cmdk-item${i === activeIdx ? " on" : ""}" data-ci="${i}">
          <span>${esc(it.label)}</span>
          ${it.hint ? `<small>${esc(it.hint)}</small>` : ""}
        </button>`
      ).join("") || `<div class="cmdk-empty">没有匹配的命令</div>`;
    };

    const exec = (idx) => {
      const it = filtered[idx];
      if (!it) return;
      closePalette();
      Promise.resolve().then(() => it.run()).catch(ctx.fail);
    };

    input.addEventListener("input", () => {
      activeIdx = 0;
      draw();
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activeIdx = Math.min(filtered.length - 1, activeIdx + 1);
        draw();
        listEl.querySelector(".on")?.scrollIntoView({ block: "nearest" });
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activeIdx = Math.max(0, activeIdx - 1);
        draw();
        listEl.querySelector(".on")?.scrollIntoView({ block: "nearest" });
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        exec(activeIdx);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closePalette();
      }
    });
    host.onclick = (ev) => {
      if (ev.target === host) return closePalette();
      const b = ev.target.closest("[data-ci]");
      if (b) exec(Number(b.dataset.ci));
    };

    draw();
    input.focus();
  }

  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.defaultPrevented) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (paletteOpen) closePalette();
      else openPalette();
      return;
    }
    if (e.key === "Escape") {
      if (paletteOpen) {
        closePalette();
        return;
      }
      const drawer = document.querySelector("#drawer");
      if (drawer && !drawer.hidden) {
        drawer.hidden = true;
        drawer.innerHTML = "";
        return;
      }
    }
    if (paletteOpen || isTypingTarget(document.activeElement)) return;
    const modal = document.querySelector("#modal");
    const drawer = document.querySelector("#drawer");
    if ((modal && !modal.hidden) || (drawer && !drawer.hidden)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === "/") {
      e.preventDefault();
      ctx.focusSearch();
      return;
    }
    if (e.key === "?") {
      e.preventDefault();
      openHelp();
      return;
    }
    if (e.key === "j" || e.key === "k") {
      const cards = visibleCards();
      if (!cards.length) return;
      e.preventDefault();
      const curIdx = focusedUid ? cards.findIndex((c) => c.dataset.uid === focusedUid) : -1;
      const next = e.key === "j"
        ? (curIdx < 0 ? 0 : curIdx + 1)
        : (curIdx <= 0 ? 0 : curIdx - 1);
      focusCard(next);
      return;
    }
    const art = currentCard();
    if (!art) return;
    if (e.key === "Enter" && e.target.closest?.("a, button, summary")) return;
    if (e.key === "o" || e.key === "Enter") {
      e.preventDefault();
      ctx.openDetail(art.dataset.uid);
    } else if (e.key === "e") {
      e.preventDefault();
      art.querySelector('[data-act="toggle"]')?.click();
    } else if (e.key === "s") {
      e.preventDefault();
      art.querySelector('[data-act="star"]')?.click();
    } else if (e.key === "x") {
      e.preventDefault();
      art.querySelector('[data-act="select"]')?.click();
    } else if (e.key === "u") {
      e.preventDefault();
      art.querySelector('[data-act="like"]')?.click();
    } else if (e.key === "d") {
      e.preventDefault();
      art.querySelector('[data-act="dislike"]')?.click();
    } else if (e.key === "c") {
      e.preventDefault();
      ctx.copyBibtex(art.dataset.uid);
    }
  });

  return { openPalette, closePalette };
}
