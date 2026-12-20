import assert from "node:assert/strict";
import { fetchJson, fetchText, HttpError } from "../src/http.ts";
import { parseQuery } from "../src/query.ts";
import { arxivWindow, searchArxiv } from "../src/sources/arxiv.ts";
import { crossrefSearch, crossrefToPaper, crossrefWindow } from "../src/sources/crossref.ts";
import { arxivViaDatacite, dataciteToPaper } from "../src/sources/datacite.ts";
import { repoToPaper, repoWindow } from "../src/sources/repository.ts";

const since = new Date("2026-10-21T09:00:00Z");
const until = new Date("2026-10-21T13:00:00Z");
const at = (hour: string) => `2026-10-21T${hour}:00:00Z`;
const chem = (id: string, hour = "10") => ({
  DOI: `10.26434/chemrxiv.${id}`,
  title: ["Catalyst"],
  created: { "date-time": at(hour) },
});
const dc = (id: string, hour = "10", category = "physics.chem-ph") => ({
  id: `10.48550/arxiv.2610.${id}`,
  attributes: {
    titles: [{ title: "Quantum chemistry" }],
    created: at(hour),
    subjects: [{ subject: `Category (${category})`, subjectScheme: "arXiv" }],
  },
});

/** Mock at the fetch boundary, including the provider's normal throttling and response handling. */
async function withFetch(mock: typeof fetch, test: () => Promise<void>) {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = mock;
    await test();
  } finally {
    globalThis.fetch = original;
  }
}

Deno.test("invalid metadata cannot silently become today's paper or an active-content link", () => {
  assert.equal(crossrefToPaper("chemrxiv", { ...chem("1"), created: null, posted: { "date-parts": [["bad"]] } }), null);
  assert.equal(crossrefToPaper("chemrxiv", { ...chem("1"), created: null }), null);
  assert.equal(crossrefToPaper("osf", { ...chem("1"), DOI: "10.31235/osf.io/ur5y3_v1" }), null);
  assert.equal(dataciteToPaper({ ...dc("12345"), id: "10.12345/arxiv.2610.12345" }), null);
  assert.equal(dataciteToPaper({ ...dc("12345"), attributes: { titles: [{ title: "No date" }] } }), null);
  const paper = crossrefToPaper("chemrxiv", {
    ...chem("1"),
    resource: { primary: { URL: "javascript:alert(1)" } },
    link: [{ URL: "file:///doi/pdf/secret" }],
  })!;
  assert.equal(paper.url, "https://doi.org/10.26434/chemrxiv.1");
  assert.equal(paper.pdfUrl, "https://chemrxiv.org/doi/pdf/10.26434/chemrxiv.1");
  const rec = dc("11223");
  const p = repoToPaper("kcworks", {
    id: "10.17613/hello",
    attributes: { ...rec.attributes, types: { resourceTypeGeneral: "Text" }, url: "data:text/html,hi" },
  })!;
  assert.equal(p.url, "https://works.hcommons.org/doi/10.17613/hello");
});

Deno.test("a capped Crossref cache cannot hide older hits on a larger request, and dates are exact", async () => {
  const rows = [
    chem("10/v1", "14"),
    chem("11/v2", "12"),
    chem("11/v1", "11"),
    chem("12/v1", "09"),
    chem("13/v1", "08"),
  ];
  let calls = 0;
  await withFetch((url) => {
    calls++;
    const n = Number(new URL(String(url)).searchParams.get("rows"));
    return Promise.resolve(Response.json({ message: { items: rows.slice(0, n), "total-results": rows.length } }));
  }, async () => {
    const tiny = await crossrefWindow("chemrxiv", since, { cap: 2, until });
    assert.equal(tiny.truncated, true);
    assert.deepEqual(tiny.papers.map((p) => p.uid), ["chemrxiv:11"]);
    const full = await crossrefWindow("chemrxiv", since, { cap: 5, until });
    assert.equal(full.truncated, false);
    assert.deepEqual(full.papers.map((p) => p.uid), ["chemrxiv:11", "chemrxiv:12"]);
    assert.equal(full.papers[0].version, 2);
    const narrow = await crossrefWindow("chemrxiv", new Date(at("11")), { cap: 1, until });
    assert.equal(narrow.truncated, true);
    assert.equal(narrow.papers.length, 0);
    assert.equal(calls, 2);
    const direct = await crossrefSearch("chemrxiv", "catalyst", { from: since, rows: 5 });
    assert.deepEqual(direct.papers.map((p) => p.uid), ["chemrxiv:10", "chemrxiv:11", "chemrxiv:12"]);
  });
});

Deno.test("simultaneous sources sharing a DOI prefix use one request and independent deadlines", async () => {
  const short = new AbortController();
  const items = [
    { ...chem("1"), DOI: "10.64898/2026.10.16.26364574" },
    { ...chem("2"), DOI: "10.64898/2026.10.12.758574" },
  ];
  let calls = 0;
  await withFetch(() => {
    calls++;
    return Promise.resolve(Response.json({ message: { items, "total-results": items.length } }));
  }, async () => {
    const cancelled = crossrefWindow("biorxiv", since, { until, signal: short.signal });
    const med = crossrefWindow("medrxiv", since, { until });
    const bio = crossrefWindow("biorxiv", since, { until });
    short.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    assert.deepEqual((await med).papers.map((p) => p.uid), ["medrxiv:2026.10.16.26364574"]);
    assert.deepEqual((await bio).papers.map((p) => p.uid), ["biorxiv:2026.10.12.758574"]);
    assert.equal(calls, 1);
  });
});

Deno.test("DataCite enforces arXiv categories, precise dates and small page caps", async () => {
  const records = [dc("10000", "14"), dc("10001", "12", "cs.LG"), dc("10002", "10"), dc("10003", "08")];
  await withFetch(
    () => Promise.resolve(Response.json({ data: records, meta: { total: records.length } })),
    async () => {
      const papers = await arxivViaDatacite.window(null, ["physics.chem-ph"], since, until, 4);
      assert.deepEqual(papers.map((p) => p.uid), ["arxiv:2610.10002"]);
      const one = await arxivViaDatacite.window(parseQuery("chemistry"), [], since, until, 1);
      assert.ok(one.length <= 1);
      const r = await arxivViaDatacite.search(parseQuery("chemistry")!, {
        from: since,
        page: 0,
        size: 4,
        sort: "date",
      });
      assert.equal(r.papers.length, 3);
    },
  );
});

Deno.test("repository windows keep different authors who use the same title and respect the cutoff", async () => {
  const data = ["14", "13", "12", "11", "08"].map((hour, i) => ({
    id: `10.17613/work-${i}`,
    attributes: {
      titles: [{ title: "Introduction" }],
      creators: [{ name: i === 2 ? "Roe, Dana" : "Doe, Jane" }],
      types: { resourceTypeGeneral: "Text" },
      created: at(hour),
    },
  }));
  await withFetch((url) => {
    const query = new URL(String(url)).searchParams.get("query")!;
    assert.match(query, /types\.resourceTypeGeneral:\(Preprint OR JournalArticle OR Text/);
    return Promise.resolve(Response.json({ data, meta: { total: data.length } }));
  }, async () => {
    const r = await repoWindow("kcworks", since, { until });
    assert.deepEqual(r.papers.map((p) => p.uid), ["kcworks:work-1", "kcworks:work-2"]);
  });
});

Deno.test("Atom: query dates are minute-based, apply precise bounds and preserve standard entities", async () => {
  const entries = [at("10"), at("13").replace(":00Z", ":30Z")].map((published, i) =>
    `<entry><id>http://arxiv.org/abs/2610.2000${i}v2</id><title>CO &amp; H&#x2082;</title>
    <published>${published}</published><category term="physics.chem-ph"/></entry>`
  );
  const xml = `<feed><opensearch:totalResults>2</opensearch:totalResults>${entries.join("")}</feed>`;
  await withFetch(() => Promise.resolve(new Response(xml)), async () => {
    const papers = await arxivWindow(null, ["physics.chem-ph"], since, until, 2);
    assert.equal(papers.length, 1);
    assert.equal(papers[0].title, "CO & H₂");
    assert.equal(papers[0].version, 2);
  });
});

Deno.test("Atom rejects custom entity definitions", async () => {
  const xml = '<!DOCTYPE feed [<!ENTITY custom "unexpected">]><feed><title>&custom;</title></feed>';
  await withFetch(() => Promise.resolve(new Response(xml)), async () => {
    await assert.rejects(searchArxiv({ query: "all:energy" }), /arXiv/);
  });
});

Deno.test("HTTP cancellation removes queued calls without retrying or waiting for the active call", async () => {
  const first = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  let calls = 0;
  await withFetch(() => {
    calls++;
    started.resolve();
    return first.promise;
  }, async () => {
    const active = fetchText("https://queue.test/a");
    await started.promise;
    const queued = fetchText("https://queue.test/b", { signal: controller.signal });
    controller.abort();
    try {
      await assert.rejects(queued, { name: "AbortError" });
    } finally {
      first.resolve(new Response("ok"));
      assert.equal(await active, "ok");
    }
    assert.equal(calls, 1);
    await assert.rejects(fetchJson("https://queue.test/c", { signal: controller.signal }), { name: "AbortError" });
    assert.equal(calls, 1);
  });
});

Deno.test("HTTP rejects malformed JSON or permanent errors once when retries are disabled", async () => {
  let calls = 0;
  await withFetch(
    () => Promise.resolve(++calls === 1 ? new Response("") : new Response("bad", { status: 404 })),
    async () => {
      await assert.rejects(fetchJson("https://empty.test/", { retries: 0 }), /empty response/);
      await assert.rejects(fetchJson("https://missing.test/"), HttpError);
      assert.equal(calls, 2);
    },
  );
});
