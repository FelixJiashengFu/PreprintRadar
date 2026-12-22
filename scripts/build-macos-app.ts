/**
 * Optional browser-hosted Mac variant for the v2.0 workflow. Use deno task mac for the native release.
 *
 *   deno run -A scripts/build-macos-app.ts [--out=/path/to/PreprintRadar.app]
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_ID, APP_NAME, VERSION } from "../src/meta.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HOME = Deno.env.get("HOME") ?? ".";
const outArg = Deno.args.find((a) => a.startsWith("--out="))?.slice(6);
const APP_PATH = outArg || join(ROOT, "dist", "browser", `${APP_ID}.app`);
if (!APP_PATH.endsWith(".app")) throw new Error("--out 需要指定 .app 路径");

function findChrome(): string {
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    join(HOME, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    join(HOME, "Applications", "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error("未找到 Google Chrome 或 Microsoft Edge，无法渲染应用图标");
  return hit;
}

async function run(cmd: string, args: string[], cwd = ROOT) {
  const out = await new Deno.Command(cmd, { args, cwd, stdout: "piped", stderr: "piped" }).output();
  if (!out.success) {
    const err = new TextDecoder().decode(out.stderr) || new TextDecoder().decode(out.stdout);
    throw new Error(`${cmd} ${args.join(" ")} 失败 (code ${out.code}):\n${err}`);
  }
  return new TextDecoder().decode(out.stdout);
}

async function buildIcns(destIcns: string, tmp: string) {
  const svg = Deno.readTextFileSync(join(ROOT, "web", "icon.svg"));
  const html = join(tmp, "icon.html");
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  Deno.writeTextFileSync(
    html,
    `<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;background:transparent">` +
      `<img src="${src}" style="display:block;width:1024px;height:1024px"></body></html>`,
  );
  const png1024 = join(tmp, "icon-1024.png");
  const chrome = findChrome();
  await run(chrome, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--default-background-color=00000000",
    `--user-data-dir=${join(tmp, "chrome-profile")}`,
    "--window-size=1024,1024",
    `--screenshot=${png1024}`,
    pathToFileURL(html).href,
  ]);
  const iconset = join(tmp, `${APP_ID}.iconset`);
  Deno.mkdirSync(iconset, { recursive: true });
  const specs: [number, string][] = [
    [16, "icon_16x16.png"],
    [32, "icon_16x16@2x.png"],
    [32, "icon_32x32.png"],
    [64, "icon_32x32@2x.png"],
    [128, "icon_128x128.png"],
    [256, "icon_128x128@2x.png"],
    [256, "icon_256x256.png"],
    [512, "icon_256x256@2x.png"],
    [512, "icon_512x512.png"],
    [1024, "icon_512x512@2x.png"],
  ];
  for (const [size, name] of specs) {
    await run("sips", ["-z", String(size), String(size), png1024, "--out", join(iconset, name)]);
  }
  await run("iconutil", ["-c", "icns", iconset, "-o", destIcns]);
}

function infoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${APP_ID}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>com.felixjiashengfu.preprintradar</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIconFile</key>
  <string>${APP_ID}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

const LAUNCH_SCRIPT = `#!/bin/zsh
set -euo pipefail
DIR="\${0:A:h}"
nohup "$DIR/${APP_ID}" "$@" </dev/null >/dev/null 2>&1 &
`;

async function main() {
  if (Deno.build.os !== "darwin") throw new Error("此脚本仅用于 macOS");
  const distDir = join(ROOT, "dist");
  Deno.mkdirSync(distDir, { recursive: true });
  const binPath = join(distDir, APP_ID);

  console.log("1/4 编译 Deno 可执行文件…");
  await run(Deno.execPath(), [
    "compile",
    "-A",
    ...[...Deno.readDirSync(join(ROOT, "web"))].filter((f) => f.isFile && !f.name.startsWith("."))
      .flatMap((f) => ["--include", join("web", f.name)]),
    "--include",
    "assets/icon.png",
    "--output",
    binPath,
    "src/main.ts",
  ]);

  const tmp = Deno.makeTempDirSync({ prefix: "radar-mac-build-" });
  try {
    console.log("2/4 生成 macOS .icns 图标…");
    const icns = join(tmp, `${APP_ID}.icns`);
    await buildIcns(icns, tmp);

    console.log("3/4 组装 .app Bundle…");
    const staged = join(tmp, `${APP_ID}.app`);
    const contents = join(staged, "Contents");
    const macos = join(contents, "MacOS");
    const resources = join(contents, "Resources");
    Deno.mkdirSync(macos, { recursive: true });
    Deno.mkdirSync(resources, { recursive: true });

    Deno.writeTextFileSync(join(contents, "Info.plist"), infoPlist());
    Deno.copyFileSync(binPath, join(macos, APP_ID));
    Deno.chmodSync(join(macos, APP_ID), 0o755);
    const launchPath = join(macos, "launch");
    Deno.writeTextFileSync(launchPath, LAUNCH_SCRIPT);
    Deno.chmodSync(launchPath, 0o755);
    Deno.copyFileSync(icns, join(resources, `${APP_ID}.icns`));

    console.log(`4/4 安装到 ${APP_PATH}…`);
    Deno.mkdirSync(dirname(APP_PATH), { recursive: true });
    if (existsSync(APP_PATH)) {
      const id = await run("plutil", ["-extract", "CFBundleIdentifier", "raw", join(APP_PATH, "Contents", "Info.plist")]);
      if (id.trim() !== "com.felixjiashengfu.preprintradar") throw new Error("目标已有其他应用，请换用空目录");
      const backup = `${APP_PATH}.bak-${Date.now()}`;
      Deno.renameSync(APP_PATH, backup);
      try {
        await run("ditto", [staged, APP_PATH]);
        Deno.removeSync(backup, { recursive: true });
      } catch (e) {
        if (existsSync(APP_PATH)) Deno.removeSync(APP_PATH, { recursive: true });
        Deno.renameSync(backup, APP_PATH);
        throw e;
      }
    } else {
      await run("ditto", [staged, APP_PATH]);
    }
    const stat = Deno.statSync(join(APP_PATH, "Contents", "MacOS", APP_ID));
    const arch = (await run("file", [join(APP_PATH, "Contents", "MacOS", APP_ID)])).trim();
    console.log(`完成: ${APP_PATH} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
    console.log(arch);
  } finally {
    try {
      Deno.removeSync(tmp, { recursive: true });
    } catch { /* ignore */ }
  }
}

main();
