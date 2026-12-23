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
        !p.doc.querySelector("#main.loading"), "overview " + r);
      const rows = p.doc.querySelectorAll("#main a.row");
      assert.equal(rows.length, 5, r);
      p.w.location.hash = `#/m/web-1?r=${r}`;
      await until(() => p.doc.querySelector("#main:not(.loading) .chart path.line"), "machine " + r);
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

test("overview: the reporting bar marks what is missing", async () => {
  const p = open(workerHtml, demoSource);
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    const row = (name) => [...p.doc.querySelectorAll("a.row")].find((a) => a.querySelector(".name").textContent === name);
    assert.ok(row("web-1").querySelector(".rail .seg.none"), "web-1's gap is marked");
    assert.ok(row("nas").querySelector(".rail .seg.none"), "the silence is marked");
    assert.equal(row("db-1").querySelectorAll(".rail .seg.none").length, 0);
    assert.ok(row("db-1").querySelector(".rail .seg.ok"), "reported time is drawn");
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
    assert.match(p.doc.querySelector("#sentence").textContent, /Showing data from .+ old\./);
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

const row = (p, name) => [...p.doc.querySelectorAll("a.row")].find((a) => a.querySelector(".name").textContent === name);
const text = (p, sel) => p.doc.querySelector(sel).textContent.replaceAll("\u00a0", " ");
const press = (p, el, key) => el.dispatchEvent(new p.w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const wake = (p) => p.doc.dispatchEvent(new p.w.Event("visibilitychange"));
// opens the demo data, changed by `edit`, and waits for its rows
async function withData(edit, hash = "#/?r=24h", now = NOW) {
  const p = open(workerHtml, (r) => {
    const d = generate(r, now, 0);
    edit?.(d, Object.fromEntries(d.machines.map((m) => [m.name, m])));
    return Promise.resolve(d);
  }, hash);
  await until(() => p.doc.querySelector("#main a.row, #main .chart, #main .empty code"), "page");
  return p;
}

test("back returns to the scroll position and the opened row, also after a range change", async () => {
  const p = await withData();
  try {
    for (const leave of [() => p.w.history.back(), () => p.doc.querySelector("a.back").click()]) {
      p.doc.documentElement.scrollTop = 500;
      row(p, "edge").click();
      await until(() => p.doc.querySelector(".mh h2")?.textContent === "edge", "machine view");
      assert.equal(p.doc.documentElement.scrollTop, 0, "going in starts at the top");
      leave();
      await until(() => p.doc.activeElement === row(p, "edge"), "focus on the opened row");
      assert.equal(p.doc.documentElement.scrollTop, 500);
    }
    row(p, "edge").click();
    await until(() => p.doc.querySelector(".mh h2"), "machine view");
    p.doc.querySelector('[data-fk="range:7d"]').click();
    await until(() => p.doc.querySelector("path.band"), "7d");
    p.doc.querySelector("a.back").click();
    await until(() => p.doc.activeElement === row(p, "edge"), "focus after a range change");
    assert.equal(p.doc.documentElement.scrollTop, 500);
  } finally { p.close(); }
});

test("old data says its date and age, and the axis does not end in now", async () => {
  let clock = 0, fail = false;
  const real = NOW * 1000;
  const p = open(workerHtml, (r, only) => (fail ? Promise.reject(new Error("down")) : Promise.resolve(generate(r, NOW, 0, only))));
  p.w.Date.now = () => real + clock;
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    assert.equal(text(p, ".axis .now"), "now");
    fail = true;
    clock = 30 * 3600000;
    wake(p);
    await until(() => /Could not refresh/.test(text(p, "#sentence")), "notice");
    assert.match(text(p, "#sentence"), /Showing data from \d+ Dec \d\d:\d\d, 30 h old/);
    assert.match(text(p, ".axis .now"), /^\d+ Dec \d\d:\d\d$/);
    assert.match(text(p, "#foot"), /Updated \d+ Dec \d\d:\d\d/);
    clock += 3600000;
    wake(p);
    await until(() => /31 h old/.test(text(p, "#sentence")), "age recounted");
  } finally { p.close(); }
});

test("90 days: 2 hours of silence are marked and the key says what a mark means", async () => {
  let at = 0;
  const p = await withData((d, m) => {
    m["db-1"].segments = m["db-1"].segments.map((s) => (s === null ? s : 1));
    m["db-1"].segments[40] = 0.917;
    m.edge.segments[50] = 0;
    m.edge.first = d.from;
    const a = d.from + 50 * d.seg;
    m.edge.points = [];
    for (let t = d.from; t < d.to; t += d.step) if (t < a || t >= a + d.seg) m.edge.points.push([t, 20, 40, 30, 10, 30, 39, 41, 30, 30]);
    at = [(50 * d.seg) / (d.to - d.from) * 1000, (51 * d.seg) / (d.to - d.from) * 1000];
  }, "#/?r=90d");
  try {
    assert.ok(row(p, "db-1").querySelector(".rail .seg.part"), "2 h missing in a day");
    const runs = [...row(p, "edge").querySelector(".spark.area path").getAttribute("d").matchAll(/M([\d.]+) 100(.*?)V100Z/g)]
      .map((x) => [+x[1], +[...x[2].matchAll(/H([\d.]+)/g)].at(-1)[1]]);
    assert.ok(runs.every(([a, b]) => b <= at[0] + 0.1 || a >= at[1] - 0.1), "no CPU across the silent day: " + JSON.stringify(runs));
    assert.match(text(p, ".key"), /15 min or more missing in a day/);
    assert.doesNotMatch(text(p, ".key"), /only where/);
    p.w.location.hash = "#/m/db-1?r=90d";
    await until(() => p.doc.querySelector("#main:not(.loading) .panel .bar"), "bar");
    assert.ok(p.doc.querySelector(".panel .bar .seg.part"), "same rule on the machine page");
  } finally { p.close(); }
});

test("a few missing minutes get the fainter mark, not the checker", async () => {
  const p = await withData((d, m) => { m["db-1"].segments[10] = 0.999; }, "#/m/db-1?r=90d");
  try {
    assert.equal(p.doc.querySelectorAll(".panel .bar .seg")[10].className, "seg minor");
  } finally { p.close(); }
});

test("a time label at the right edge of a chart ends there instead of being cut", async () => {
  const p = await withData(null, "#/m/db-1?r=24h", new Date(2025, 11, 23, 0, 1).getTime() / 1000);
  try {
    const last = [...p.doc.querySelectorAll(".chart:last-child svg text")].at(-1);
    assert.equal(last.textContent, "23 Dec");
    assert.equal(last.getAttribute("text-anchor"), "end");
  } finally { p.close(); }
});

test("a revoked machine's numbers are not flagged", async () => {
  const p = await withData((d, m) => { m["db-1"].state = "revoked"; });
  try {
    assert.equal(row(p, "db-1").querySelectorAll(".crit, .warn, .lv").length, 0);
  } finally { p.close(); }
});

test("the machine page says critical, and the arrow keys are announced", async () => {
  const p = await withData(null, "#/m/db-1?r=24h");
  try {
    assert.match(text(p, ".readout .rv.crit"), /Disk critical/);
    const live = p.doc.querySelector('body > [aria-live="polite"]');
    assert.equal(live.textContent, "", "nothing before a key press");
    press(p, p.doc.querySelector(".charts"), "Home");
    assert.match(live.textContent, /CPU [\d.]+%.*Disk [\d.]+% critical/);
    press(p, p.doc.querySelector(".panel .bar"), "Home");
    assert.match(live.textContent, /reported|first sample/);
  } finally { p.close(); }
});

test("the sentence names the most recent silence first and keeps a revoked machine apart", async () => {
  const p = await withData((d, m) => {
    Object.assign(m["web-1"], { state: "silent", last: { ...m["web-1"].last, ts: d.to - 1200 } });
    m["db-1"].state = "revoked";
  });
  try {
    assert.match(text(p, "#sentence .txt"), /^3 machines are not reporting: web-1 for .+, nas for .+ \(1 other is revoked\)$/);
  } finally { p.close(); }
});

test("a range change keeps the old picture, marked as loading", async () => {
  let release;
  const p = open(workerHtml, (r) => (r === "7d" ? new Promise((done) => { release = () => done(generate(r, NOW, 0)); }) : demoSource(r)));
  try {
    await until(() => p.doc.querySelectorAll("#main a.row").length === 5, "rows");
    p.doc.querySelector('[data-fk="range:7d"]').click();
    await until(() => p.doc.querySelector("#main.loading"), "loading");
    assert.equal(p.doc.querySelectorAll("#main a.row").length, 5);
    assert.match(text(p, ".row.head"), /Loading 7 days/);
    release();
    await until(() => !p.doc.querySelector("#main.loading") && /last 7 days/.test(text(p, ".row.head")), "7 days");
  } finally { p.close(); }
});

test("no machines: said once", async () => {
  const p = await withData((d) => { d.machines = []; });
  try {
    assert.equal(p.doc.body.textContent.split("No machines yet").length - 1 - [...p.doc.querySelectorAll("script")].reduce((n, s) => n + s.textContent.split("No machines yet").length - 1, 0), 1);
  } finally { p.close(); }
});

test("each level bar is filled to its number, with its level", async () => {
  const p = await withData();
  try {
    const cells = [...p.doc.querySelectorAll("a.row .m")];
    assert.equal(cells.length, 15);
    for (const c of cells) {
      const shown = parseFloat(c.querySelector("b").textContent);
      const fill = parseFloat(c.querySelector(".lvl .fill").style.width);
      assert.ok(Math.abs(fill - shown) <= (shown < 10 ? 0.05 : 0.5), `${fill} against ${shown}`);
      assert.equal(c.classList.contains("crit"), fill >= 90);
      assert.equal(c.classList.contains("warn"), fill >= 80 && fill < 90);
    }
  } finally { p.close(); }
});

test("used of total, cores, peak and the share come from the data", async () => {
  let data;
  const p = await withData((d, m) => {
    data = m;
    Object.assign(m["db-1"].last, { mem_used: 5.3e9, mem_total: 8e9, disk_used: 412e9, disk_total: 500e9, cpu_cores: 1 });
    m["db-1"].share = 99.4;
    m["db-1"].stats.cpu.max = 87;
  });
  try {
    const of = (name) => [...row(p, name).querySelectorAll(".of")].map((e) => e.textContent.replaceAll("\u00a0", " "));
    assert.deepEqual(of("db-1"), ["of 1 core", "5.3 of 8.0 GB", "412 of 500 GB"]);
    const l = data.nas.last;
    assert.equal(of("nas")[2], `${(l.disk_used / 1e12).toFixed(2)} of 8.0 TB`);
    assert.equal(row(p, "db-1").querySelector(".fx").textContent, "peak 87%99.4% reported");
  } finally { p.close(); }
});

test("the summary counts the states and names the fullest disk", async () => {
  const p = await withData((d, m) => { Object.assign(m["db-1"].last, { disk_used: 920e9, disk_total: 1000e9 }); });
  try {
    const s = text(p, "#summary");
    assert.match(s, /3 reporting.*1 late.*1 silent/);
    assert.match(s, /Fullest disk: db-1, 92%, 80\.0 GB left$/);
    p.w.location.hash = "#/m/db-1?r=24h";
    await until(() => p.doc.querySelector("#summary").hidden, "no summary on the machine page");
    assert.match(text(p, ".chart.disk .t"), /80\.0 GB free of 1\.0 TB at last sample/);
    assert.match(text(p, ".chart.cpu .t"), /8 cores/);
  } finally { p.close(); }
  const all = await withData((d) => { d.machines = d.machines.filter((m) => m.state === "reporting"); });
  try {
    assert.equal(all.doc.querySelector("#summary .counts"), null, "the sentence already says all report");
  } finally { all.close(); }
});

test("a fuller disk of a silent machine is said to be from when it was last heard", async () => {
  const p = await withData((d, m) => { m.nas.last.disk_used = m.nas.last.disk_total * 0.99; });
  try {
    assert.match(text(p, "#summary"), /Fullest disk: nas, 99%, .+ left when last heard/);
  } finally { p.close(); }
});

test("an unbroken run is claimed only when the segments prove it", async () => {
  const run = async (edit, range = "24h") => {
    const p = await withData((d, m) => edit(m["db-1"], d), `#/m/db-1?r=${range}`);
    try { return p.doc.querySelector(".run").textContent || null; } finally { p.close(); }
  };
  const full = (m) => { m.segments = m.segments.map(() => 1); };
  assert.equal(await run(full), "Every minute reported in the last 24 hours.");
  assert.match(await run((m) => { full(m); m.segments[10] = 0.95; }), /^Every minute reported since .*\d\d:\d\d\.$/);
  assert.equal(await run((m) => { full(m); m.segments[m.segments.length - 1] = 0.95; }), null);
  assert.equal(await run((m) => { full(m); m.state = "late"; }), null);
  assert.equal(await run((m, d) => { full(m); d.seg = 200000; }, "all"), null, "too coarse to prove");
});
