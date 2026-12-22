// ./check page: the built page runs in a headless DOM (jsdom) on the demo generator's data.
// Run with: node --test test/page/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { generate } = createRequire(import.meta.url)(join(root, "page", "demo-data.js"));

const RANGES = ["1h", "24h", "7d", "90d", "all"];
const NOW = 1766240012;
const workerHtml = (() => {
  const ts = readFileSync(join(root, "src", "page-html.ts"), "utf8");
  return JSON.parse(ts.slice(ts.indexOf("= ") + 2, ts.lastIndexOf(";"))).replaceAll("__NONCE__", "abc123");
})();
const demoHtml = readFileSync(join(root, "site", "demo", "index.html"), "utf8");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) {
  for (let i = 0; i < 100; i++) {
    const v = fn();
    if (v) return v;
    await sleep(20);
  }
  assert.fail("timed out waiting for " + what);
}

// html: the page; source: window.SIMETRIC_SOURCE (null: the page's own, as in site/demo)
function open(html, source, hash = "") {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.stack || String(e)));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(html, {
    url: "http://localhost/" + hash,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      w.addEventListener("error", (e) => errors.push(String(e.error || e.message)));
      if (source) w.SIMETRIC_SOURCE = source;
    },
  });
  return { dom, w: dom.window, doc: dom.window.document, errors, close: () => dom.window.close() };
}
const demoSource = (r) => Promise.resolve(generate(r, NOW, 0));

function checkOverview(p, n = 5) {
  const rows = [...p.doc.querySelectorAll("#main a.row")];
  assert.equal(rows.length, n, "one row per machine");
  const sentence = p.doc.querySelector("#sentence .txt").textContent;
  assert.match(sentence, /machines? (reporting|are not reporting)|has not reported|has no sample|No machines/, "status sentence");
  for (const r of rows) {
    assert.match(r.getAttribute("href"), /^#\/m\/.+\?r=/);
    assert.equal(r.querySelectorAll(".m b").length, 3, "three values");
    for (const b of r.querySelectorAll(".m b")) assert.match(b.textContent, /^\d+(\.\d)?%$/);
    for (const l of r.querySelectorAll(".spark path")) assert.match(l.getAttribute("d"), /^M/, "empty strip");
    assert.match(r.textContent, /\d+\.\d% of minutes reported/, "the strip in words");
    assert.ok(r.querySelector(".state").textContent.trim().length > 0, "a word beside the dot");
  }
  return rows;
}
function checkMachine(p, averaged) {
  const charts = [...p.doc.querySelectorAll("#main .chart")];
  assert.equal(charts.length, 3, "three charts");
  for (const c of charts) {
    assert.match(c.querySelector("path.line").getAttribute("d"), /^M.{20,}/, "empty chart");
    assert.match(c.querySelector(".t").textContent, /Average .*Peak /);
    assert.equal(c.querySelectorAll("path.band").length, averaged ? 1 : 0);
    if (averaged) assert.match(c.querySelector("path.band").getAttribute("d"), /^M.*Z/);
  }
  assert.match(charts[1].querySelector(".t").textContent, /\d\sGB/, "memory in bytes");
  assert.match(charts[2].querySelector(".t").textContent, /\d\s(GB|TB)/, "disk in bytes");
  assert.ok(p.doc.querySelectorAll(".panel .bar .seg").length >= 24, "reporting bar");
  assert.match(p.doc.querySelector(".panel .share").textContent, /\d+\.\d% reporting/);
  assert.equal(p.doc.querySelectorAll(".readout .rv").length, 3, "cursor readout reads all three");
  assert.ok(p.doc.querySelector("a.back"), "way back");
}

for (const [label, html, source] of [["Worker page", workerHtml, demoSource], ["site/demo page", demoHtml, null]]) {
  test(`${label}: overview and machine view render without a script error`, async () => {
    const p = open(html, source);
    try {
      await until(() => p.doc.querySelectorAll("#main a.row").length, "overview rows");
      checkOverview(p);
      p.w.location.hash = "#/m/edge?r=7d";
      await until(() => p.doc.querySelector("#main .chart") && p.doc.querySelector(".mh h2")?.textContent === "edge", "machine view");
      await until(() => p.doc.querySelector("path.band"), "7d data");
      checkMachine(p, true);
      p.w.location.hash = "#/m/edge?r=24h";
      await until(() => p.doc.querySelector("#main .chart") && !p.doc.querySelector("path.band"), "24h data");
      checkMachine(p, false);
      assert.deepEqual(p.errors, []);
    } finally { p.close(); }
  });
}

test("every range draws in both views", async () => {
  const p = open(workerHtml, demoSource);
  try {
    for (const r of RANGES) {
      p.w.location.hash = `#/?r=${r}`;
      await until(() => p.doc.querySelector("#ranges [aria-pressed=true]")?.getAttribute("data-fk") === "range:" + r && p.doc.querySelectorAll("#main a.row .spark path").length >= 15 &&
        p.doc.querySelector("#sentence .txt").textContent !== "Loading…", "overview " + r);
      const rows = p.doc.querySelectorAll("#main a.row");
      assert.equal(rows.length, 5, r);
      p.w.location.hash = `#/m/web-1?r=${r}`;
      await until(() => p.doc.querySelector("#main .chart path.line"), "machine " + r);
      checkMachine(p, r !== "1h" && r !== "24h");
    }
    assert.deepEqual(p.errors, []);
  } finally { p.close(); }
});

test("overview: silent first, then late, then by name; machines named in the sentence", async () => {
  const p = open(workerHtml, demoSource);
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length, "rows");
    const names = [...p.doc.querySelectorAll("a.row .name")].map((e) => e.textContent);
    assert.deepEqual(names, ["nas", "laptop", "db-1", "edge", "web-1"]);
    const s = p.doc.querySelector("#sentence .txt").textContent;
    assert.match(s, /2 machines are not reporting: nas for .+, laptop for \d+\s+min/);
  } finally { p.close(); }
});

test("overview: the marks under a strip are only what is missing", async () => {
  const p = open(workerHtml, demoSource);
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    const row = (name) => [...p.doc.querySelectorAll("a.row")].find((a) => a.querySelector(".name").textContent === name);
    assert.ok(row("web-1").querySelector(".rail .seg.none"), "web-1's gap is marked");
    assert.ok(row("nas").querySelector(".rail .seg.none"), "the silence is marked");
    assert.equal(row("db-1").querySelectorAll(".rail .seg.none").length, 0);
    assert.equal(row("edge").querySelectorAll(".rail .seg.none").length, 0, "nothing before the first sample");
    // the line over the CPU breaks at web-1's gap
    assert.equal(row("web-1").querySelector(".spark.edge path").getAttribute("d").split("M").length, 3);
  } finally { p.close(); }
});

test("overview: a refresh keeps the order of the rows; hiding the page sorts them again", async () => {
  let gone = false;
  const p = open(workerHtml, (r, only) => {
    const d = generate(r, NOW, 0, only);
    if (gone) Object.assign(d.machines.find((m) => m.name === "web-1"), { state: "silent" });
    return Promise.resolve(d);
  });
  const names = () => [...p.doc.querySelectorAll("a.row .name")].map((e) => e.textContent);
  const visibility = (hidden) => {
    Object.defineProperty(p.doc, "hidden", { configurable: true, get: () => hidden });
    p.doc.dispatchEvent(new p.w.Event("visibilitychange"));
  };
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    gone = true;
    visibility(false);
    await until(() => /^3 machines/.test(p.doc.querySelector("#sentence .txt").textContent), "state answer");
    assert.deepEqual(names(), ["nas", "laptop", "db-1", "edge", "web-1"]);
    visibility(true);
    visibility(false);
    await until(() => names().slice(0, 3).join() === "nas,web-1,laptop", "sorted again");
  } finally { p.close(); }
});

test("shared cursor: keys move it and the readout and all three charts follow", async () => {
  const p = open(workerHtml, demoSource, "#/m/db-1?r=24h");
  try {
    await until(() => p.doc.querySelector("#main .chart path.line"), "charts");
    const box = p.doc.querySelector(".charts");
    const readout = () => p.doc.querySelector(".readout").textContent;
    assert.match(readout(), /^Latest:/);
    const key = (k) => box.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    key("Home");
    const first = readout();
    assert.doesNotMatch(first, /Latest/);
    key("ArrowRight");
    assert.notEqual(readout(), first);
    const lines = [...p.doc.querySelectorAll("line.cursor")];
    assert.equal(lines.length, 3);
    assert.ok(lines.every((l) => l.getAttribute("visibility") === "visible" && l.getAttribute("x1") === lines[0].getAttribute("x1")));
    key("Escape");
    assert.match(readout(), /^Latest:/);
  } finally { p.close(); }
});

test("a failed refresh says so at the top and keeps the last data", async () => {
  let fail = false;
  const p = open(workerHtml, (r) => (fail ? Promise.reject(new Error("down")) : demoSource(r)));
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    fail = true;
    p.w.document.dispatchEvent(new p.w.Event("visibilitychange"));
    await until(() => /Could not refresh/.test(p.doc.querySelector("#sentence").textContent), "failure sentence");
    assert.equal(p.doc.querySelectorAll("#main a.row").length, 5);
    assert.match(p.doc.querySelector("#sentence").textContent, /Showing the last data/);
  } finally { p.close(); }
});

test("a machine with no sample says so; zero machines says how to add one", async () => {
  const d = generate("24h", NOW, 0);
  const m = d.machines[0];
  Object.assign(m, { state: "silent", first: null, last: null, points: [], segments: m.segments.map(() => null), share: null, stats: null });
  const p = open(workerHtml, () => Promise.resolve(d));
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    assert.match(p.doc.querySelector("a.row").textContent, /no sample yet/);
    assert.match(p.doc.querySelector("#sentence .txt").textContent, /has no sample yet|not reporting/);
    p.w.location.hash = "#/m/db-1?r=24h";
    await until(() => p.doc.querySelector("#main .chart"), "machine view");
    assert.match(p.doc.querySelector("#main").textContent, /no sample yet/);
  } finally { p.close(); }
  const z = open(workerHtml, () => Promise.resolve({ ...d, machines: [] }));
  try {
    await until(() => /machine add/.test(z.doc.querySelector("#main").textContent), "empty state");
    assert.match(z.doc.querySelector("#sentence .txt").textContent, /No machines yet/);
  } finally { z.close(); }
  assert.deepEqual([p.errors, z.errors], [[], []]);
});

test("demo data has the contract's shape and the five cases", () => {
  for (const r of RANGES) {
    const d = generate(r, NOW, 0);
    assert.equal(d.to, Math.floor(NOW / 60) * 60);
    assert.deepEqual(d.machines.map((m) => m.name), ["db-1", "edge", "laptop", "nas", "web-1"]);
    for (const m of d.machines) {
      assert.equal(m.segments.length, Math.ceil((d.to - d.from) / d.seg), r);
      assert.ok(m.segments.length <= 91 && m.segments.length >= 24, `${r} segments ${m.segments.length}`);
      for (const p of m.points) assert.equal(p.length, d.averaged ? 10 : 4);
      assert.ok(m.points.every((p, i) => i === 0 || p[0] > m.points[i - 1][0]));
      assert.ok(m.points.length <= 1500);
    }
  }
  const d = generate("24h", NOW, 0);
  const by = Object.fromEntries(d.machines.map((m) => [m.name, m]));
  assert.equal(by.nas.state, "silent");
  assert.equal(by.laptop.state, "late");
  assert.equal(by.edge.state, "reporting");
  assert.equal(by.edge.segments[0], null, "added mid-range: empty before its first sample");
  assert.ok(by["web-1"].segments.some((s) => s !== null && s < 0.5), "a gap in the middle");
  assert.ok(by["db-1"].last.disk_used / by["db-1"].last.disk_total > 0.9);
});

test("refresh: the full series once, then only the state each minute, the full series again at 10 minutes (24h)", async () => {
  let clock = 0;
  let tick = null;
  const calls = [];
  const silentAfter = { at: Infinity };
  const source = (r, only) => {
    calls.push([r, only]);
    const d = generate(r, NOW + clock / 1000, 0, only);
    if (clock >= silentAfter.at) {
      const m = d.machines.find((x) => x.name === "edge");
      m.state = "silent";
      m.last = { ...m.last, ts: NOW - 3600 };
    }
    return Promise.resolve(d);
  };
  const errors = [];
  const dom = new JSDOM(workerHtml, {
    url: "http://localhost/",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    beforeParse(w) {
      w.SIMETRIC_SOURCE = source;
      w.Date.now = () => NOW * 1000 + clock;
      w.setInterval = (fn) => { tick = fn; return 1; };
      w.addEventListener("error", (e) => errors.push(String(e.error || e.message)));
    },
  });
  const doc = dom.window.document;
  try {
    await until(() => doc.querySelectorAll("#main a.row").length === 5, "rows");
    assert.deepEqual(calls, [["24h", undefined]]);
    const sentence = () => doc.querySelector("#sentence .txt").textContent;
    assert.match(sentence(), /^2 machines are not reporting/);
    for (let i = 1; i <= 9; i++) {
      clock = i * 60000;
      if (i === 5) silentAfter.at = clock;
      tick();
      await until(() => calls.length === i + 1, "request " + i);
      if (i === 5) await until(() => /^3 machines are not reporting.*edge for /.test(sentence()), "sentence after a state-only answer");
    }
    assert.deepEqual(calls.slice(1), new Array(9).fill(["24h", "state"]));
    assert.match(doc.querySelector("#foot").textContent, /charts drawn/);
    clock = 10 * 60000;
    tick();
    await until(() => calls.length === 11, "full request at 10 minutes");
    assert.deepEqual(calls[10], ["24h", undefined]);
    await until(() => !/charts drawn/.test(doc.querySelector("#foot").textContent), "footer after a full answer");
    assert.deepEqual(errors, []);
  } finally { dom.window.close(); }
});

test("demo data: only=state keeps name, state, first, last and drops the rest", () => {
  const d = generate("7d", NOW, 0, "state");
  for (const m of d.machines) assert.deepEqual(Object.keys(m), ["name", "state", "first", "last"]);
});
