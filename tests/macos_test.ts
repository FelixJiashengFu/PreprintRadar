import assert from "node:assert/strict";
import { join } from "node:path";
import { BrowserTickets } from "../src/macos.ts";
import { DATA_DIR, HOME } from "../src/config.ts";

const mac = Deno.build.os === "darwin";

Deno.test("Browser handoff tickets expire, are scoped to one app and can be exchanged only once", () => {
  const a = new BrowserTickets();
  const t = a.issue(1000);
  assert.equal(new BrowserTickets().take(t, 1001), false);
  assert.equal(a.take(t, 1002), true);
  assert.equal(a.take(t, 1003), false);
  assert.equal(a.take(a.issue(1000), 61001), false);
});

Deno.test("macOS uses the user's Application Support directory", { ignore: !mac }, () => {
  assert.equal(
    DATA_DIR,
    Deno.env.get("PREPRINT_RADAR_HOME") || join(HOME, "Library", "Application Support", "PreprintRadar"),
  );
});

Deno.test("Mac host: authenticated startup, native requests, EOF shutdown and persisted settings", {
  ignore: !mac,
}, async () => {
  const dir = Deno.makeTempDirSync({ prefix: "radar test 中文 " });
  try {
    for (const restart of [false, true]) {
      const binary = Deno.env.get("RADAR_TEST_BINARY");
      const child = new Deno.Command(binary || Deno.execPath(), {
        args: [...(binary ? [] : ["run", "-A", "src/main.ts"]), "--mac-host", "--data=" + dir],
        stdout: "piped",
        stdin: "piped",
      }).spawn();
      const timer = setTimeout(() => child.kill(), 15000);
      const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
      const writer = child.stdin.getWriter();
      let buffer = "";
      const message = async () => {
        while (!buffer.includes("\n")) {
          const { value, done } = await reader.read();
          assert(!done, "unexpected exit");
          buffer += value;
        }
        const i = buffer.indexOf("\n");
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        return JSON.parse(line);
      };
      try {
        const { action, port, session } = await message();
        assert.equal(action, "ready");
        assert(session.length >= 32);
        const url = "http://127.0.0.1:" + port + "/api/";
        const headers = { "X-Radar": "1", "X-Radar-Session": session };
        const descriptor = JSON.parse(Deno.readTextFileSync(join(dir, "instance.json")));
        assert.equal(descriptor.pid, child.pid);
        assert.equal(descriptor.port, port);
        assert(!JSON.stringify(descriptor).includes(session));
        const ping = await (await fetch(url + "ping")).json();
        assert.deepEqual(ping, { app: "PreprintRadar", version: descriptor.version });
        const denied = await fetch(url + "state");
        assert.equal(denied.status, 403);
        await denied.text();
        const state = await (await fetch(url + "state", { headers })).json();
        assert.equal(state.platform, "darwin");
        assert.equal(state.compiled, true);
        assert.equal(state.settings.minScore, restart ? 77 : 25);
        const saved = await fetch(url + "settings", { headers, method: "PUT", body: '{"minScore":77}' });
        assert.equal((await saved.json()).settings.minScore, 77);
        const pending = fetch(url + "pick-folder", { headers, method: "POST", body: "{}" });
        const pick = await message();
        assert.equal(pick.action, "folder");
        const reply = JSON.stringify({ id: pick.id, result: dir }) + "\n";
        await writer.write(new TextEncoder().encode(reply));
        assert.equal((await (await pending).json()).path, dir);
      } finally {
        if (restart) child.kill("SIGTERM");
        else await writer.close();
        const status = await child.status;
        clearTimeout(timer);
        await reader.cancel();
        assert(status.success);
        assert.throws(() => Deno.statSync(join(dir, "instance.json")), Deno.errors.NotFound);
      }
    }
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
