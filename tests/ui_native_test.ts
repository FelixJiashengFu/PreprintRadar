import assert from "node:assert/strict";
import { exportWorkspaceJson, saveText } from "../web/topic-transfer.js";
import { copyText } from "../web/drawer.js";
import { renderInsightsView } from "../web/insights.js";

Deno.test("Native text exports and notes use WebKit, cancellation never claims a saved backup", async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "webkit");
  const messages: unknown[] = [];
  const toasts: string[] = [];
  const toast = (msg: string) => toasts.push(msg);
  const webkit = {
    messageHandlers: {
      saveRadarFile: {
        postMessage(fields: unknown) {
          messages.push(fields);
          return Promise.resolve(false);
        },
      },
      copyRadarText: {
        postMessage(fields: unknown) {
          messages.push(fields);
          return Promise.resolve(true);
        },
      },
    },
  };
  try {
    Object.defineProperty(globalThis, "webkit", { configurable: true, value: webkit });
    await saveText("Paper.csl.json", "[]", "application/json");
    assert.deepEqual(messages[0], { name: "Paper.csl.json", text: "[]" });
    await exportWorkspaceJson({
      api: () => Promise.resolve({ topics: [{ name: "Catalysis" }], library: [] }),
      toast,
    });
    assert.deepEqual(toasts, []);
    await copyText("文献", toast, "copied");
    assert.deepEqual(messages[2], { text: "文献" });
    assert.deepEqual(toasts, ["copied"]);
  } finally {
    if (old) Object.defineProperty(globalThis, "webkit", old);
    else Reflect.deleteProperty(globalThis, "webkit");
  }
});

Deno.test("Activity charts never round 0.5 papers into a second 1 on the count axis", () => {
  const chart = renderInsightsView({
    kpi: { totalPapers: 1 },
    dailyActivity: [{ count: 1, label: "10/30", day: "2026-10-30" }],
    sourceStats: [],
    topicStats: [],
    trendingTerms: [],
    topAuthors: [],
    topCategories: [],
    topTags: [],
    tasteProfile: { positive: [], negative: [] },
  }, { srcName: (name: string) => name, I: () => "" });
  assert.equal(chart.match(/class="chart-axis">1<\/text>/g)?.length, 1);
});
