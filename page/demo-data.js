// Made-up data in the exact shape of GET /api/series (docs/CONTRACT.md, "Slice 2").
// Used by the demo page and by ./check page. Deterministic for (range, now, seed).
(function () {
  "use strict";

  var DAY = 86400;

  function hash(a, b, c) {
    var h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(Math.floor(c) | 0, 0xc2b2ae3d);
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function clamp(v) { return Math.min(100, Math.max(0, v)); }
  function r2(v) { return Math.round(v * 100) / 100; }
  function r1(v) { return Math.round(v * 10) / 10; }

  // Machines are described relative to "now" (E = now floored to the minute).
  //  first    seconds before E that the first sample arrived
  //  stop     seconds before E after which no sample arrived (0 = still reporting)
  //  outages  [from, to] seconds before E (no samples inside)
  //  drop     chance that a single minute has no sample
  var MACHINES = [
    { name: "db-1", id: 1, first: 60 * DAY, stop: 0, outages: [], drop: 0.0005, cores: 8, memTotal: 32e9, diskTotal: 1e12,
      cpu: [22, 8, 6], mem: [71, 4, 2], disk: [91.5, 0.4], spike: 0.004 },
    { name: "edge", id: 2, first: 14 * 3600, stop: 0, outages: [], drop: 0.004, cores: 2, memTotal: 2e9, diskTotal: 20e9,
      cpu: [14, 10, 6], mem: [48, 6, 3], disk: [37, 0.3], spike: 0.01 },
    { name: "laptop", id: 3, first: 20 * DAY, stop: 6 * 60, outages: [], drop: 0.003, cores: 10, memTotal: 16e9, diskTotal: 500e9,
      cpu: [26, 18, 9], mem: [66, 10, 4], disk: [58, 0.2], spike: 0.012 },
    { name: "nas", id: 4, first: 45 * DAY, stop: 3 * 3600 + 12 * 60, outages: [], drop: 0.0008, cores: 4, memTotal: 8e9, diskTotal: 8e12,
      cpu: [6, 3, 2], mem: [34, 3, 1], disk: [72, 0.3], spike: 0.002 },
    { name: "web-1", id: 5, first: 60 * DAY, stop: 0, outages: [[15 * 3600, 12.5 * 3600], [4.2 * DAY, 4.0 * DAY]], drop: 0.0008, cores: 4, memTotal: 8e9, diskTotal: 80e9,
      cpu: [31, 14, 8], mem: [58, 5, 3], disk: [46, 0.5], spike: 0.006 }
  ];

  function value(m, k, t) {
    // k: 0 cpu, 1 mem, 2 disk
    var day = Math.sin((2 * Math.PI * (t - m.id * 3600)) / DAY);
    var slow = Math.sin((2 * Math.PI * t) / (DAY * (3 + m.id)));
    var noise = hash(m.id, k, Math.floor(t / 60)) - 0.5;
    if (k === 0) {
      var v = m.cpu[0] + m.cpu[1] * day + m.cpu[2] * 2 * noise;
      if (hash(m.id, 9, Math.floor(t / 300)) < m.spike) v += 30 + 40 * hash(m.id, 8, Math.floor(t / 300));
      return clamp(v);
    }
    if (k === 1) return clamp(m.mem[0] + m.mem[1] * slow + m.mem[2] * 2 * noise);
    return clamp(m.disk[0] + m.disk[1] * slow);
  }

  function present(m, E, t) {
    if (t < E - m.first || t >= E - m.stop) return false;
    for (var i = 0; i < m.outages.length; i++) if (t >= E - m.outages[i][0] && t < E - m.outages[i][1]) return false;
    return hash(m.id, 7, t / 60) >= m.drop;
  }

  function plan(range, E, machines) {
    var out = { step: 60, averaged: false, seg: 1200, from: E - DAY, hourly: false };
    if (range === "1h") { out.from = E - 3600; out.seg = 60; }
    else if (range === "24h") { /* defaults */ }
    else if (range === "7d") { out.step = 3600; out.averaged = true; out.seg = 7200; out.hourly = true; out.from = Math.floor((E - 7 * DAY) / 3600) * 3600; }
    else if (range === "90d") { out.step = 7200; out.averaged = true; out.seg = DAY; out.hourly = true; out.from = Math.floor((E - 90 * DAY) / 3600) * 3600; }
    else {
      var earliest = E;
      machines.forEach(function (m) { earliest = Math.min(earliest, E - m.first); });
      var span = E - earliest;
      if (span <= 25 * 3600) { out.step = 60; out.averaged = false; }
      else { out.step = Math.max(1, Math.ceil(span / 3600 / 1500)) * 3600; out.averaged = true; out.hourly = true; }
      out.from = Math.floor(earliest / out.step) * out.step;
      var unit = out.hourly ? 3600 : 60;
      out.seg = Math.ceil(span / 90 / unit) * unit;
    }
    return out;
  }

  function generate(range, nowSeconds, seed, only) {
    var now = nowSeconds;
    var E = Math.floor(now / 60) * 60;
    var p = plan(range, E, MACHINES);
    var salt = seed | 0;
    var nSeg = Math.ceil((E - p.from) / p.seg);

    var machines = MACHINES.map(function (m0) {
      var m = Object.assign({}, m0, { id: m0.id + salt * 100 });
      var first = E - m.first;
      var segCount = [], segRep = [];
      for (var i = 0; i < nSeg; i++) { segCount.push(0); segRep.push(0); }
      var counted = 0, reported = 0;
      var buckets = new Map();
      var sum = [0, 0, 0], max = [0, 0, 0], n = 0;
      var last = null;

      var t0 = Math.max(p.from, first);
      t0 = Math.ceil(t0 / 60) * 60;
      for (var t = t0; t < E; t += 60) {
        var si = Math.floor((t - p.from) / p.seg);
        counted++; segCount[si]++;
        if (!present(m, E, t)) continue;
        reported++; segRep[si]++;
        var v = [value(m, 0, t), value(m, 1, t), value(m, 2, t)];
        n++;
        for (var k = 0; k < 3; k++) { sum[k] += v[k]; if (v[k] > max[k]) max[k] = v[k]; }
        var b = Math.floor((t - p.from) / p.step) * p.step + p.from;
        var acc = buckets.get(b);
        if (!acc) { acc = { n: 0, sum: [0, 0, 0], min: [101, 101, 101], max: [-1, -1, -1] }; buckets.set(b, acc); }
        acc.n++;
        for (var j = 0; j < 3; j++) {
          acc.sum[j] += v[j];
          if (v[j] < acc.min[j]) acc.min[j] = v[j];
          if (v[j] > acc.max[j]) acc.max[j] = v[j];
        }
      }

      // newest sample overall (it may lie before the range)
      for (var tl = E - 60 - m.stop; tl >= E - m.first && tl > E - 3 * DAY - m.stop; tl -= 60) {
        if (tl % 60 === 0 && present(m, E, tl)) { last = tl; break; }
      }
      var lastRow = null;
      if (last !== null) {
        var lv = [value(m, 0, last), value(m, 1, last), value(m, 2, last)];
        lastRow = {
          ts: last, cpu_pct: r2(lv[0]), cpu_cores: m.cores,
          mem_used: Math.round(m.memTotal * lv[1] / 100), mem_total: m.memTotal,
          disk_used: Math.round(m.diskTotal * lv[2] / 100), disk_total: m.diskTotal
        };
      }

      var keys = Array.from(buckets.keys()).sort(function (a, b) { return a - b; });
      var points = keys.map(function (b) {
        var a = buckets.get(b);
        var row = [b, r2(a.sum[0] / a.n), r2(a.sum[1] / a.n), r2(a.sum[2] / a.n)];
        if (p.averaged) row.push(r2(a.min[0]), r2(a.max[0]), r2(a.min[1]), r2(a.max[1]), r2(a.min[2]), r2(a.max[2]));
        return row;
      });

      var age = lastRow ? now - lastRow.ts : Infinity;
      var state = age < 180 ? "reporting" : age <= 900 ? "late" : "silent";

      var stats = null;
      if (n > 0) {
        stats = {};
        [["cpu", 0, null, null], ["mem", 1, m.memTotal], ["disk", 2, m.diskTotal]].forEach(function (d) {
          var o = { avg: r1(sum[d[1]] / n), max: r1(max[d[1]]) };
          if (d[2]) { o.avg_bytes = Math.round(d[2] * sum[d[1]] / n / 100); o.max_bytes = Math.round(d[2] * max[d[1]] / 100); }
          stats[d[0]] = o;
        });
      }

      return {
        name: m.name, state: state, first: first, last: lastRow, points: points,
        segments: segCount.map(function (c, i) { return c ? Math.round(segRep[i] / c * 1000) / 1000 : null; }),
        share: counted ? r1(reported / counted * 100) : null,
        stats: stats
      };
    });

    if (only === "state") {
      machines = machines.map(function (m) { return { name: m.name, state: m.state, first: m.first, last: m.last }; });
    }
    return {
      range: range, now: now, from: p.from, to: E, step: p.step, averaged: p.averaged, seg: p.seg,
      machines: machines
    };
  }

  // Raw rows for seeding a real D1 (bin/screenshots): the same five machines, minute rows for
  // the last `days` days. Node only.
  function seedRows(nowSeconds, days) {
    var E = Math.floor(nowSeconds / 60) * 60;
    var out = [];
    MACHINES.forEach(function (m) {
      var samples = [];
      var begin = Math.max(E - days * DAY, E - m.first);
      for (var t = Math.ceil(begin / 60) * 60; t < E; t += 60) {
        if (!present(m, E, t)) continue;
        samples.push([
          t, r2(value(m, 0, t)), m.cores,
          Math.round(m.memTotal * value(m, 1, t) / 100), m.memTotal,
          Math.round(m.diskTotal * value(m, 2, t) / 100), m.diskTotal
        ]);
      }
      out.push({ name: m.name, created_at: Math.max(E - days * DAY, E - m.first), samples: samples });
    });
    return out;
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { generate: generate, seedRows: seedRows };
  if (typeof window !== "undefined") {
    window.SIMETRIC_SOURCE = function (range, only) {
      return Promise.resolve(generate(range, Math.floor(Date.now() / 1000), 0, only));
    };
  }
})();
