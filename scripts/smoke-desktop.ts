/** Exercise a packaged desktop service in a fresh profile. No tray, default profile, or network providers. */
import { strict as assert } from "node:assert";
import { join, resolve } from "node:path";
import { VERSION } from "../src/meta.ts";

const dir = Deno.makeTempDirSync({ prefix: "Radar smoke 中文 " });
const binary = Deno.args[0];
const child = new Deno.Command(binary ? resolve(binary) : Deno.execPath(), {
  args: [
    ...(binary ? [] : ["run", "-A", "src/main.ts"]),
    "--no-window",
    "--no-tray",
    "--data=" + dir,
  ],
  env: { PREPRINT_RADAR_NO_BROWSER: "1" },
  stdin: "null",
}).spawn();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let base = "";
  for (let i = 0; i < 450; i++) {
    try {
      const { port, pid } = JSON.parse(Deno.readTextFileSync(join(dir, "instance.json")));
      if (pid === child.pid) {
        base = "http://127.0.0.1:" + port;
        break;
      }
    } catch { /* still starting */ }
    await wait(200);
  }
  assert.ok(base, "Desktop executable failed to start");
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(base + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Radar": "1", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    assert.equal(res.status, 200, path);
    return await res.json();
  };
  const state = await call("state");
  assert.equal(state.version, VERSION);
  assert.equal(state.sources.length, 32);
  assert.equal(state.web, false);
  assert.equal(state.aiReady, false);
  for (const module of ["app", "library", "insights", "shortcuts", "drawer", "topic-transfer"]) {
    const res = await fetch(base + "/" + module + ".js");
    assert.equal(res.status, 200);
    assert((await res.text()).length > 100);
  }
  const topic = { name: "催化", query: "catalysis", sources: ["chemrxiv"], enabled: false };
  await call("topics", topic);
  assert.equal((await call("topics"))[0].name, topic.name);
  assert.equal((await call("insights")).kpi.activeTopics, 0);
  assert.equal((await call("backup")).topics.length, 1);
  await call("quit", {});
  const timeout = setTimeout(() => {
    try {
      child.kill();
    } catch { /* already exited */ }
  }, 10_000);
  const status = await child.status;
  clearTimeout(timeout);
  assert(status?.success, "Desktop service did not exit cleanly");
  console.log("Desktop smoke passed", VERSION, Deno.build.os);
} finally {
  try {
    child.kill();
  } catch { /* normal exit */ }
  await child.status;
  Deno.removeSync(dir, { recursive: true });
}
