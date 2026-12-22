/**
 * 预印本雷达 PreprintRadar — entry point.
 *
 *   PreprintRadar.exe               start (or focus the running instance) and open the window
 *   PreprintRadar.exe --background  start in the tray only (used for autostart)
 *   --port=N --no-tray --no-window  for development and tests
 */
import { macHost, macSession, startMacHost } from "./macos.ts";
import process from "node:process";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ID, APP_NAME, ASSET_DIR, DATA_DIR, DEFAULT_PORT, DEFAULT_SETTINGS, VERSION } from "./config.ts";
import * as db from "./db.ts";
import { startExport } from "./exporter.ts";
import { onBrief } from "./brief.ts";
import { log } from "./log.ts";
import { onRunFinished, type RunSummary } from "./recommend.ts";
import { startScheduler } from "./scheduler.ts";
import { makeHandler } from "./server.ts";
import { autostartEnabled, knownFolders, openAppWindow, showToast } from "./system.ts";
import { useArxivProvider } from "./engine.ts";
import { configureHttp } from "./http.ts";
import { arxivApi } from "./sources/arxiv.ts";
import { plainTitle } from "./text.ts";
import { httpClient, initTls } from "./tls.ts";
import { queueBalloon, startTray, stopTray } from "./tray.ts";

const flags = new Set(Deno.args);
const portArg = Number(Deno.args.find((a) => a.startsWith("--port="))?.slice(7)) || 0;
const INSTANCE = join(DATA_DIR, "instance.json");

async function runningInstance(): Promise<number | null> {
  try {
    const { port, pid } = JSON.parse(Deno.readTextFileSync(INSTANCE));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (Deno.build.os === "darwin" && Number.isInteger(pid) && pid > 0) {
      // A stale instance file must not mistake a different library on this port for our own.
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") return null;
      }
    }
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    return (await r.json()).app === APP_ID ? port : null;
  } catch {
    return null;
  }
}

async function initSettings() {
  const stored = db.kvGet<Record<string, unknown> | null>("settings", null);
  if (!stored) {
    const s = { ...DEFAULT_SETTINGS };
    const k = await knownFolders().catch(() => ({} as { documents?: string; downloads?: string }));
    if (k.documents) s.exportDir = join(k.documents, APP_ID);
    if (k.downloads) s.downloadsDir = k.downloads;
    db.saveSettings(s);
  }
  const s = db.getSettings();
  if (s.autostart !== autostartEnabled()) db.saveSettings({ ...s, autostart: autostartEnabled() });
}

/** The tray and toasts run outside this process, so give them real files (a compiled exe embeds its assets). */
function installIcons() {
  const out = { ico: join(DATA_DIR, "icon.ico"), png: join(DATA_DIR, "icon.png") };
  for (const [src, dst] of [["icon.ico", out.ico], ["icon.png", out.png]]) {
    try {
      copyFileSync(join(ASSET_DIR, src), dst);
    } catch (e) {
      log(`cannot install ${src}`, e);
    }
  }
  return out;
}

function afterRun(s: RunSummary, port: number, iconPng: string) {
  if (!s.nNew) return;
  const settings = db.getSettings();
  if (settings.notify && s.trigger !== "manual") {
    const title = `${APP_NAME}：${s.nNew} 篇新推荐`;
    const body = s.top.slice(0, 2).map((p) => "• " + plainTitle(p.title).slice(0, 90)).join("\n");
    showToast(title, body, `http://127.0.0.1:${port}/#/feed`, iconPng).then((ok) => ok || queueBalloon(title, body));
  }
  if (settings.autoExport !== "off") {
    const d = new Date();
    startExport(s.uids, settings.autoExport, `自动推荐 ${d.getMonth() + 1}月${d.getDate()}日`, true);
  }
}

function listen(ctxBase: { iconPng: string; quit: () => void }) {
  const first = portArg || DEFAULT_PORT;
  for (let port = first; port < first + 10; port++) {
    try {
      const server = Deno.serve({ hostname: "127.0.0.1", port, onListen: () => {} }, makeHandler({ ...ctxBase, port, session: macSession }));
      return { server, port };
    } catch (e) {
      if (!(e instanceof Deno.errors.AddrInUse)) throw e;
    }
  }
  throw new Error("找不到可用端口");
}

async function main() {
  Deno.mkdirSync(DATA_DIR, { recursive: true });
  // Launch Services handles reopen. Never attach a native window to an unrelated process.
  const lock = macHost ? Deno.openSync(join(DATA_DIR, "mac.lock"), { create: true, write: true }) : null;
  if (lock && !lock.tryLockSync(true)) throw new Error("已有预印本雷达正在使用这个资料库");
  const existing = await runningInstance();
  if (macHost && existing) throw new Error("另一个版本正在使用这个资料库，请先退出原来的后台服务");
  if (existing) {
    if (!flags.has("--background") && !flags.has("--no-window")) {
      await fetch(`http://127.0.0.1:${existing}/api/window`, { method: "POST", headers: { "X-Radar": "1" } }).catch(() => {});
    }
    return;
  }

  db.openDb();
  db.closeStaleRuns();
  await initTls();
  configureHttp({ client: httpClient(), log });
  useArxivProvider(arxivApi);
  await initSettings();
  const icons = Deno.build.os === "windows" ? installIcons() : { ico: "", png: "" };

  let shutdown = () => {};
  const { server, port } = listen({ iconPng: icons.png, quit: () => shutdown() });
  let closing = false;
  shutdown = () => {
    if (closing) return;
    closing = true;
    log("quit");
    stopTray();
    try {
      const current = JSON.parse(Deno.readTextFileSync(INSTANCE));
      if (current.pid === Deno.pid) Deno.removeSync(INSTANCE);
    } catch { /* gone */ }
    server.shutdown().finally(() => {
      db.closeDb();
      lock?.close();
      Deno.exit(0);
    });
    setTimeout(() => Deno.exit(0), 1500);
  };
  Deno.writeTextFileSync(INSTANCE, JSON.stringify({ port, pid: Deno.pid, version: VERSION }));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    if (Deno.build.os === "windows" && signal === "SIGTERM") continue;
    try {
      Deno.addSignalListener(signal, shutdown);
    } catch (e) {
      // GUI-only Windows builds can start without a console for SIGINT.
      log("signal listener unavailable", signal, e);
    }
  }
  log(`${APP_NAME} ${VERSION} on http://127.0.0.1:${port}/ (data: ${DATA_DIR})`);

  onRunFinished((s) => afterRun(s, port, icons.png));
  onBrief((r) => {
    if (!r.n || !db.getSettings().notify) return;
    const title = `${APP_NAME}：今日简报`;
    const body = `${r.n} 篇新推荐 · 已生成到导出文件夹`;
    showToast(title, body, `http://127.0.0.1:${port}/#/exports`, icons.png).then((ok) => ok || queueBalloon(title, body));
  });
  startScheduler();
  if (macHost) return startMacHost(port, shutdown);
  if (Deno.build.os === "windows" && !flags.has("--no-tray")) startTray(port, icons.ico);
  if (!flags.has("--background") && !flags.has("--no-window")) {
    openAppWindow(`http://127.0.0.1:${port}/`, db.getSettings().uiBrowser);
  }
}

main().catch((e) => {
  log("fatal", e);
  Deno.exit(1);
});
