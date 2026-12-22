/** Private newline-delimited JSON over the parent AppKit process's pipes. */
export const macHost = Deno.build.os === "darwin" && Deno.args.includes("--mac-host");
export const macSession = macHost ? crypto.randomUUID() : undefined;
export let loginEnabled = macHost && Deno.args.includes("--login-enabled");

type Result = boolean | string | null;
const pending = new Map<number, (result: Result) => void>();
let seq = 0;

export function startMacHost(port: number, quit: () => void) {
  console.log(JSON.stringify({ action: "ready", port, session: macSession }));
  readReplies().catch((e) => console.error(e)).finally(quit);
}

async function readReplies() {
  let buffer = "";
  for await (const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const end = buffer.indexOf("\n");
      const { id, result } = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (id === 0) loginEnabled = result === true;
      else pending.get(id)?.(result);
    }
  }
}

export function nativeRequest(
  action: "print" | "notify" | "folder" | "login" | "window",
  fields: Record<string, string | boolean>,
  timeout = 120_000,
): Promise<Result> {
  if (!macHost) return Promise.resolve(null);
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), timeout);
    function finish(result: Result) {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, finish);
    console.log(JSON.stringify({ id, action, ...fields }));
  });
}
