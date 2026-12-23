"use strict";
(function () {
  var RANGES = [["1h", "1 hour"], ["24h", "24 hours"], ["7d", "7 days"], ["90d", "90 days"], ["all", "All"]];
  var SPANS = { "1h": "last hour", "24h": "last 24 hours", "7d": "last 7 days", "90d": "last 90 days", all: "all time" };
  var METRICS = [
    { key: "cpu", label: "CPU", col: 1 },
    { key: "mem", label: "Memory", col: 2 },
    { key: "disk", label: "Disk", col: 3 }
  ];
  var BUCKETS = 240;      // most steps in one overview strip
  var NS = "http://www.w3.org/2000/svg";
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var range = "24h";
  var route = { name: null };
  var data = null;        // last good full answer, its machines' state kept current by state-only answers
  var drawnNow = 0;       // `now` of the answer the charts were drawn from
  var fullAt = 0;         // Date.now() when the last full answer arrived
  var okAt = 0;           // Date.now() when any answer last arrived
  var STALE_AFTER = 150000; // ms; a state answer is due every 60 s
  var back = null;        // { name, y }: the row opened from the overview and where it was scrolled to
  var returning = null;   // `back`, to apply at the next overview render
  var stateReq = 0;
  var failure = null;     // message of the last failed fetch
  var reqId = 0;
  var cursor = null;      // shared cursor of the machine view, a time in seconds
  var cursorApi = null;   // set by the machine view
  var width = 0;
  // Row order of the overview. Kept across refreshes and visits to a machine so nothing moves
  // while it is read; dropped on a range change there and when the tab is hidden.
  var order = null;

  var main = document.getElementById("main");
  var sentenceEl = document.getElementById("sentence");
  var footEl = document.getElementById("foot");
  var summaryEl = document.getElementById("summary");
  var tipEl = document.getElementById("tip");
  // what the arrow keys read, for a screen reader; pointer moves are not announced
  var liveEl = el("div", { "class": "sr", "aria-live": "polite" });
  document.body.appendChild(liveEl);

  // ---------- small helpers ----------
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  }
  function svg(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    return e;
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function hm(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function dm(d) { return d.getDate() + " " + MON[d.getMonth()]; }
  function stamp(t) { var d = new Date(t * 1000); return dm(d) + " " + hm(d); }
  function when(t, now) {
    var d = new Date(t * 1000), n = new Date(now * 1000);
    return d.toDateString() === n.toDateString() ? hm(d) : dm(d) + " " + hm(d);
  }
  function dur(sec) {
    var m = Math.max(1, Math.round(sec / 60));
    var nb = "\u00a0";
    if (m < 120) return m + nb + "min";
    var h = Math.floor(m / 60);
    if (h < 48) return h + nb + "h" + (m % 60 ? " " + (m % 60) + nb + "min" : "");
    return Math.round(h / 24) + nb + "days";
  }
  function bytes(n) {
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
    return n.toFixed(i < 3 ? 0 : 1) + "\u00a0" + u[i];
  }
  // "5.3 of 8.0 GB": both in the total's unit
  function usedOf(used, total) {
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0, k = 1;
    while (total / k >= 1000 && i < u.length - 1) { k *= 1000; i++; }
    // in TB one decimal would round 915 GB away
    function n(v, dp) { v /= k; return v.toFixed(i < 3 || v >= 100 ? 0 : dp); }
    return n(used, i < 4 ? 1 : 2) + " of " + n(total, 1) + "\u00a0" + u[i];
  }
  function coresWord(n) { return n + (n === 1 ? " core" : " cores"); }
  function pct(v) { return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + "%"; }
  function pct1(v) { return v.toFixed(1) + "%"; }
  function stepWord(s) { return s >= 3600 ? s / 3600 + (s === 3600 ? " hour" : " hours") : s / 60 + " min"; }
  // Fresh data may say "now"; anything older says when it is from.
  function stale() { return !!data && (failure != null || Date.now() - okAt > STALE_AFTER); }
  function since(t) { return when(t, Date.now() / 1000); }
  function rangeName(r) { return RANGES.filter(function (x) { return x[0] === r; })[0][1]; }
  function zoneName() {
    var tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { /* none */ }
    var off = -new Date().getTimezoneOffset();
    var s = "UTC" + (off < 0 ? "-" : "+") + Math.floor(Math.abs(off) / 60) + (off % 60 ? ":" + pad(Math.abs(off) % 60) : "");
    return tz ? tz + " (" + s + ")" : s;
  }

  // ---------- hash routing: #/?r=24h and #/m/<name>?r=7d ----------
  function parseHash() {
    var h = location.hash.replace(/^#/, ""), q = "", i = h.indexOf("?");
    if (i >= 0) { q = h.slice(i + 1); h = h.slice(0, i); }
    var r = new URLSearchParams(q).get("r");
    range = RANGES.some(function (x) { return x[0] === r; }) ? r : "24h";
    var m = /^\/m\/(.+)$/.exec(h);
    var name = null;
    if (m) { try { name = decodeURIComponent(m[1]); } catch (e) { name = m[1]; } }
    route = { name: name };
  }
  function href(name, r) {
    return "#/" + (name != null ? "m/" + encodeURIComponent(name) : "") + "?r=" + (r || range);
  }

  // ---------- machine state ----------
  function stateOf(m) {
    if (m.state === "revoked") return { cls: "revoked", word: "revoked" };
    if (!m.last) return { cls: "none", word: "no sample yet" };
    return { cls: m.state, word: m.state };
  }
  // The words of the state, as [text, narrow screens may drop it] pieces.
  function stateWords(m, d) {
    if (m.state === "silent" && m.last) return [["silent since " + when(m.last.ts, d.now)]];
    if (m.state === "late") return [["late, "], ["last sample ", true], [dur(d.now - m.last.ts) + " ago"]];
    return [[stateOf(m).word]];
  }
  function stateEl(m, d) {
    var cls = stateOf(m).cls;
    var e = el("span", { "class": "state " + cls });
    e.appendChild(el("i", { "class": "dot", "aria-hidden": "true" }));
    var words = el("span");
    stateWords(m, d).forEach(function (w) { words.appendChild(el("span", w[1] ? { "class": "wide" } : {}, w[0])); });
    e.appendChild(words);
    return e;
  }
  // The head and the end of a long name, so names that differ only at the end stay apart.
  function shorten(name, max) {
    var c = Array.from(name);
    if (c.length <= max) return name;
    var tail = Math.floor(max / 2.5);
    return c.slice(0, max - tail - 1).join("") + "…" + c.slice(c.length - tail).join("");
  }
  // { level, parts: [text | { name, cls, rest? }] }; a name stays with its `rest` on wide screens
  function sentence(d) {
    var ms = d.machines;
    if (!ms.length) return { level: "warn", parts: ["No machines yet."] };
    var revoked = ms.filter(function (m) { return m.state === "revoked"; }).length;
    var live = ms.filter(function (m) { return m.state !== "revoked"; });
    var bad = live.filter(function (m) { return m.state !== "reporting"; });
    var note = revoked ? " (" + revoked + " revoked)" : "";
    if (!live.length) return { level: "warn", parts: ["No active machines" + note] };
    if (!bad.length) return { level: "ok", parts: [(live.length === 1 ? "The 1 machine is reporting" : "All " + live.length + " machines reporting") + note] };
    // beside a list of machines that are not reporting, a revoked one is not one of them
    var tail = revoked ? " (" + revoked + (revoked === 1 ? " other is" : " others are") + " revoked)" : "";
    var level = bad.some(function (m) { return m.state === "silent"; }) ? "bad" : "warn";
    // the sentence has a fixed room, so that a refresh cannot push the rows down
    var narrow = window.innerWidth < 700;
    function name(m) { return { name: shorten(m.name, narrow ? 18 : 28), full: m.name, cls: m.state === "silent" ? "silent" : "late" }; }
    if (bad.length === 1) {
      var m = bad[0];
      return { level: level, parts: [name(m), (m.last ? " has not reported for " + dur(d.now - m.last.ts) : " has no sample yet") + tail] };
    }
    // at 320 there is no line for it; its row says it
    if (window.innerWidth < 360) tail = "";
    var parts = [bad.length + " machines are not reporting: "];
    var used = parts[0].length, i = 0, max = narrow ? 72 : 88;
    // a list that may be cut short names the silent ones first, the most recent silence before older ones
    bad.sort(function (a, b) {
      return (b.state === "silent") - (a.state === "silent") || (b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0);
    });
    for (; i < bad.length; i++) {
      var n = name(bad[i]);
      var rest = bad[i].last ? " for " + dur(d.now - bad[i].last.ts) : " (no sample yet)";
      used += n.name.length + rest.length + 2;
      if (i && used > max) break;
      if (i) parts.push(", ");
      parts.push({ name: n.name, full: n.full, cls: n.cls, rest: rest });
    }
    if (i < bad.length) parts.push(" and " + (bad.length - i) + " more");
    if (tail) parts.push(tail);
    return { level: level, parts: parts };
  }
  // How many are in each state, and the fullest disk. Only the overview has it.
  function renderSummary() {
    summaryEl.textContent = "";
    summaryEl.hidden = route.name != null || (!!data && !data.machines.length);
    if (summaryEl.hidden || !data) return;
    var live = data.machines.filter(function (m) { return m.state !== "revoked"; });
    var count = { reporting: 0, late: 0, silent: 0, none: 0 };
    live.forEach(function (m) { count[stateOf(m).cls]++; });
    // when all report, the sentence has said so
    if (count.reporting < live.length) {
      var counts = el("span", { "class": "counts" });
      [["reporting", "reporting"], ["late", "late"], ["silent", "silent"], ["none", "without a sample"]].forEach(function (x) {
        if (!count[x[0]]) return;
        var s = el("span", { "class": "state " + x[0] });
        s.appendChild(el("i", { "class": "dot", "aria-hidden": "true" }));
        s.appendChild(el("span", {}, count[x[0]] + " " + x[1]));
        counts.appendChild(s);
        counts.appendChild(el("span", { "class": "sr" }, ". "));
      });
      summaryEl.appendChild(counts);
    }
    var full = null, share = 0;
    live.forEach(function (m) {
      if (!m.last) return;
      var v = m.last.disk_used / m.last.disk_total;
      if (!full || v > share) { full = m; share = v; }
    });
    if (full) {
      summaryEl.appendChild(el("span", { "class": "fullest", title: full.name }, "Fullest disk: " + shorten(full.name, window.innerWidth < 700 ? 16 : 28) + ", " +
        pct(100 * share) + ", " + bytes(full.last.disk_total - full.last.disk_used) + " left" + (full.state === "silent" ? " when last heard" : "")));
    }
  }
  // How long the charts may be older than the state: a full series every minute on 1h, then 10, 30.
  var FULL_EVERY = { "1h": 60000, "24h": 600000, "7d": 1800000, "90d": 1800000, all: 1800000 };
  function renderSentence() {
    var parts, level, note = "";
    if (!data) {
      parts = [failure ? "Could not load data: " + failure : "Loading…"];
      level = failure ? "bad" : "";
    } else {
      var base = sentence(data);
      level = base.level;
      parts = base.parts;
      if (stale()) {
        var other = data.range !== range;
        note = (failure ? "Could not " + (other ? "load " + rangeName(range) : "refresh") + " (" + failure + "). " : "") +
          "Showing " + (other ? SPANS[data.range] + ", " : "") + "data from " + since(data.now) + ", " + dur((Date.now() - okAt) / 1000) + " old.";
        level += " stale";
      }
    }
    sentenceEl.className = level;
    sentenceEl.textContent = "";
    if (note) sentenceEl.appendChild(el("span", { "class": "note" }, note + " "));
    var txt = el("span", { "class": "txt" });
    parts.forEach(function (p) {
      if (typeof p === "string") return txt.appendChild(document.createTextNode(p));
      var group = el("span", { "class": "bad-one" });
      group.appendChild(el("span", { "class": "who-bad " + p.cls, title: p.full }, p.name));
      if (p.rest) group.appendChild(document.createTextNode(p.rest));
      txt.appendChild(group);
    });
    sentenceEl.appendChild(txt);
  }

  // ---------- axis ----------
  var STEPS = [300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200];
  var DAYS = [1, 2, 7, 14, 30, 60, 120, 365];
  function ticks(x0, x1, max) {
    var out = [], span = x1 - x0, i, step = 0;
    if (span <= 2 * 86400) for (i = 0; i < STEPS.length; i++) if (span / STEPS[i] <= max) { step = STEPS[i]; break; }
    if (step) {
      var off = -new Date(x0 * 1000).getTimezoneOffset() * 60;
      for (var t = Math.ceil((x0 + off) / step) * step - off; t <= x1; t += step) out.push(t);
      return out;
    }
    var days = DAYS[DAYS.length - 1];
    for (i = 0; i < DAYS.length; i++) if (span / 86400 / DAYS[i] <= max) { days = DAYS[i]; break; }
    var d = new Date(x0 * 1000);
    d.setHours(0, 0, 0, 0);
    if (d.getTime() / 1000 < x0) d.setDate(d.getDate() + 1);
    while (d.getTime() / 1000 <= x1) { out.push(d.getTime() / 1000); d.setDate(d.getDate() + days); }
    return out;
  }
  function tickLabel(t, span) {
    var d = new Date(t * 1000);
    if (span > 2 * 86400 || (d.getHours() === 0 && d.getMinutes() === 0)) return dm(d);
    return hm(d);
  }

  // ---------- paths ----------
  function runs(pts, gap) {
    var out = [], cur = null;
    for (var i = 0; i < pts.length; i++) {
      if (cur && pts[i][0] - cur[cur.length - 1][0] <= gap) cur.push(pts[i]);
      else { cur = [pts[i]]; out.push(cur); }
    }
    return out;
  }
  function f(n) { return n.toFixed(1); }
  function linePath(rs, ci, X, Y) {
    return rs.map(function (r) {
      var s = r.map(function (p, i) { return (i ? "L" : "M") + f(X(p[0])) + " " + f(Y(p[ci])); }).join("");
      return r.length === 1 ? s + "h0.01" : s;
    }).join("");
  }
  function bandPath(rs, lo, hi, X, Y) {
    return rs.filter(function (r) { return r.length > 1; }).map(function (r) {
      var up = r.map(function (p, i) { return (i ? "L" : "M") + f(X(p[0])) + " " + f(Y(p[hi])); }).join("");
      var down = r.slice().reverse().map(function (p) { return "L" + f(X(p[0])) + " " + f(Y(p[lo])); }).join("");
      return up + down + "Z";
    }).join("");
  }
  function clampPct(v) { return Math.min(100, Math.max(0, v)); }

  // ---------- tooltip ----------
  function showTip(text, x, y) {
    tipEl.textContent = text;
    tipEl.hidden = false;
    var w = tipEl.offsetWidth || 200;
    var vw = document.documentElement.clientWidth || 400;
    tipEl.style.left = Math.max(4, Math.min(x - w / 2, vw - w - 4)) + "px";
    tipEl.style.top = Math.max(4, y - 34) + "px";
  }
  function hideTip() { tipEl.hidden = true; }

  // ---------- gaps ----------
  // Seconds segment `i` counts: cut to the range and to the machine's first sample.
  function segLen(m, d, i) {
    var a = d.from + i * d.seg;
    return Math.max(0, Math.min(a + d.seg, d.to) - Math.max(a, m.first || a));
  }
  // Marked when over 1 minute in 10 is missing, or 15 minutes (the limit for silent) could be.
  // The share has three decimals, hence the half step.
  function isGap(s, len) { return s !== null && s < 1 && (s < 0.9 || (1 - s + 0.0005) * len >= 900); }
  // what the checker means at this range; null where a segment is one minute
  function gapWords(d) {
    if (d.seg <= 60) return null;
    if (d.seg / 10 < 900) return "more than " + dur(d.seg / 10) + " in " + dur(d.seg) + " missing";
    return "15 min or more missing in " + (d.seg === 86400 ? "a day" : dur(d.seg));
  }

  // ---------- reporting bar ----------
  function segText(m, d, i) {
    var s = m.segments[i];
    var a = d.from + i * d.seg, b = Math.min(a + d.seg, d.to);
    var span;
    if (d.seg >= 86400) span = dm(new Date(a * 1000));
    else if (new Date(a * 1000).toDateString() === new Date((b - 1) * 1000).toDateString()) span = stamp(a) + " to " + hm(new Date(b * 1000));
    else span = stamp(a) + " to " + stamp(b);
    var what;
    if (s === null) what = "before this machine's first sample";
    else if (s >= 1) what = "reported 100%";
    else if (s <= 0) what = "nothing reported (0%)";
    else what = "partly reported: " + +(s * 100).toFixed(1) + "%";
    return span + ": " + what;
  }
  function segClass(s, len) { return s === null ? "null" : s >= 1 ? "full" : s <= 0 ? "none" : isGap(s, len) ? "part" : "minor"; }
  function repBar(m, d) {
    var bar = el("div", { "class": "bar" });
    m.segments.forEach(function (s, i) {
      var e = el("span", { "class": "seg " + segClass(s, segLen(m, d, i)) });
      e.setAttribute("data-i", i);
      bar.appendChild(e);
    });
    function over(ev) {
      var t = ev.target;
      if (!t.classList || !t.classList.contains("seg")) return hideTip();
      var r = t.getBoundingClientRect();
      showTip(segText(m, d, +t.getAttribute("data-i")), r.left + r.width / 2, r.top);
    }
    bar.addEventListener("pointermove", over);
    bar.addEventListener("pointerdown", over);
    bar.addEventListener("pointerleave", hideTip);
    var active = -1;
    bar.setAttribute("tabindex", "0");
    bar.setAttribute("role", "group");
    bar.setAttribute("data-fk", "bar");
    bar.setAttribute("aria-label", "Uptime bar, " + m.segments.length + " segments. Left and right arrow keys read each segment.");
    var segs = bar.children;
    var go = function (i) {
      if (i < 0 || i >= segs.length) return;
      if (active >= 0) segs[active].classList.remove("on");
      active = i;
      segs[i].classList.add("on");
      var r = segs[i].getBoundingClientRect();
      showTip(segText(m, d, i), r.left + r.width / 2, r.top);
    };
    bar.addEventListener("keydown", function (ev) {
      var k = ev.key;
      if (k === "ArrowRight") go(active < 0 ? 0 : active + 1);
      else if (k === "ArrowLeft") go(active < 0 ? segs.length - 1 : active - 1);
      else if (k === "Home") go(0);
      else if (k === "End") go(segs.length - 1);
      else return;
      ev.preventDefault();
      if (active >= 0) liveEl.textContent = segText(m, d, active);
    });
    bar.addEventListener("focus", function () { if (active < 0) go(segs.length - 1); });
    bar.addEventListener("blur", function () {
      if (active >= 0) segs[active].classList.remove("on");
      active = -1;
      hideTip();
    });
    return bar;
  }
  function shareEl(m) {
    var s = el("div", { "class": "share" });
    if (m.share === null) { s.textContent = "no uptime data in this range"; return s; }
    s.appendChild(el("b", {}, m.share.toFixed(1) + "%"));
    s.appendChild(document.createTextNode(" uptime, " + SPANS[data.range]));
    return s;
  }

  // ---------- overview: one line per machine, one time axis ----------
  function level(v) { return v >= 90 ? "crit" : v >= 80 ? "warn" : ""; }
  function values(l) { return [l.cpu_pct, 100 * l.mem_used / l.mem_total, 100 * l.disk_used / l.disk_total]; }
  function tickMarks(d, max) {
    var span = Math.max(1, d.to - d.from);
    return ticks(d.from, d.to, max).map(function (t) { return [t, (t - d.from) / span]; });
  }
  // CPU over the range in steps, drawn as three layers: up to the highest value (sparse dots),
  // up to the average (dense dots) and the average itself (a line). Steps with no sample are not drawn.
  function cpuPaths(m, d) {
    var span = Math.max(1, d.to - d.from);
    var n = Math.max(1, Math.min(BUCKETS, Math.round(span / d.step)));
    var cells = [], i, p, c;
    for (i = 0; i < m.points.length; i++) {
      p = m.points[i];
      var k = Math.min(n - 1, Math.max(0, Math.floor((p[0] - d.from) / span * n)));
      c = cells[k] || (cells[k] = { sum: 0, n: 0, hi: 0 });
      c.sum += p[1]; c.n++;
      c.hi = Math.max(c.hi, d.averaged ? p[5] : p[1]);
    }
    // cells as [x0, x1, cell], cut where a segment reported nothing: a cell may be wider than the gap
    var w = 1000 / n, holes = [], pieces = [];
    m.segments.forEach(function (s, k) {
      if (s !== null && s <= 0) holes.push([k * d.seg / span * 1000, Math.min((k + 1) * d.seg / span, 1) * 1000]);
    });
    for (i = 0; i < n; i++) {
      if (!cells[i]) continue;
      var x0 = i * w, x1 = (i + 1) * w;
      holes.forEach(function (g) {
        if (g[1] <= x0 || g[0] >= x1) return;
        if (g[0] > x0) pieces.push([x0, g[0], cells[i]]);
        x0 = g[1];
      });
      if (x1 - x0 > 0.01) pieces.push([x0, x1, cells[i]]);
    }
    var hi = "", area = "", edge = "";
    var Y = function (v) { return f(100 - clampPct(v)); };
    for (i = 0; i < pieces.length;) {
      var h = "", a = "", start = f(pieces[i][0]), end;
      do {
        c = pieces[i][2];
        end = pieces[i][1];
        h += (h ? "V" : "L" + start + " ") + Y(c.hi) + "H" + f(end);
        a += (a ? "V" : "L" + start + " ") + Y(c.sum / c.n) + "H" + f(end);
        i++;
      } while (i < pieces.length && pieces[i][0] - end < 0.01);
      hi += "M" + start + " 100" + h + "V100Z";
      area += "M" + start + " 100" + a + "V100Z";
      edge += "M" + a.slice(1);
    }
    return { hi: hi, area: area, edge: edge };
  }
  function strip(m, d, marks) {
    var box = el("span", { "class": "strip", "aria-hidden": "true" });
    var paths = cpuPaths(m, d);
    ["hi", "area", "edge"].forEach(function (layer) {
      var s = svg("svg", { "class": "spark " + layer, viewBox: "0 0 1000 100", preserveAspectRatio: "none" });
      if (layer === "hi") marks.forEach(function (t) { s.appendChild(svg("line", { "class": "tick", x1: f(t[1] * 1000), x2: f(t[1] * 1000), y1: 0, y2: 100 })); });
      s.appendChild(svg("path", { d: paths[layer] }));
      box.appendChild(s);
    });
    // Under the CPU, the uptime bar, in blocks of one segment: reported, partly missing (isGap) or nothing; bare before
    // the first sample. Equal neighbours are one piece.
    var rail = el("span", { "class": "bar rail" });
    var span = Math.max(1, d.to - d.from);
    rail.style.setProperty("--block", (d.seg / span * 100) + "%");
    var kinds = m.segments.map(function (s, k) { return s === null ? "" : s <= 0 ? "none" : isGap(s, segLen(m, d, k)) ? "part" : "ok"; });
    for (var i = 0, j; i < kinds.length; i = j) {
      for (j = i + 1; j < kinds.length && kinds[j] === kinds[i]; j++);
      if (!kinds[i]) continue;
      var seg = el("i", { "class": "seg " + kinds[i] });
      seg.style.left = (i * d.seg / span * 100) + "%";
      seg.style.width = ((Math.min(j * d.seg, span) - i * d.seg) / span * 100) + "%";
      rail.appendChild(seg);
    }
    box.appendChild(rail);
    return box;
  }
  // Filled to the value on a track to 100, with ticks at 80 and 90.
  function levelBar(v) {
    var bar = el("i", { "class": "lvl", "aria-hidden": "true" });
    var fill = el("i", { "class": "fill" });
    fill.style.width = (v == null ? 0 : clampPct(v)) + "%";
    bar.appendChild(fill);
    [80, 90].forEach(function (at) {
      var t = el("i", { "class": "tk" });
      t.style.left = at + "%";
      bar.appendChild(t);
    });
    return bar;
  }
  function levelWord(lvl) { return lvl === "crit" ? "critical" : lvl === "warn" ? "high" : ""; }
  function cell(mt, v, m) {
    var lvl = v == null || m.state === "revoked" ? "" : level(v);
    var c = el("span", { "class": "m " + mt.key + (lvl ? " " + lvl : "") });
    c.appendChild(el("span", { "class": "sr" }, ", " + mt.label + " "));
    var num = el("span", { "class": "num" });
    if (lvl) num.appendChild(el("em", { "class": "lv" }, levelWord(lvl)));
    num.appendChild(el("b", {}, v == null ? "—" : pct(v)));
    c.appendChild(num);
    c.appendChild(levelBar(v));
    var l = m.last;
    var of = !l ? "" : mt.key === "cpu" ? "of " + coresWord(l.cpu_cores) : usedOf(l[mt.key + "_used"], l[mt.key + "_total"]);
    c.appendChild(el("span", { "class": "of" }, of));
    return c;
  }
  // CPU's peak, which the small picture hides, and the uptime beside its bar
  function extras(m) {
    var x = el("span", { "class": "fx", "aria-hidden": "true" });
    x.appendChild(el("span", { "class": "peak" }, m.stats ? "CPU peak " + pct(m.stats.cpu.max) : ""));
    x.appendChild(el("b", { "class": "up" }, m.share === null ? "—" : m.share.toFixed(1) + "%"));
    return x;
  }
  // what the strip shows, in words
  function facts(m, d) {
    var s = ". " + SPANS[d.range] + ": ";
    if (m.share === null) return s + "no uptime data";
    s += "uptime " + m.share.toFixed(1) + "%";
    if (m.stats) s += ", CPU average " + pct(m.stats.cpu.avg) + ", peak " + pct(m.stats.cpu.max);
    return s;
  }
  function row(m, d, marks) {
    var a = el("a", { "class": "row " + stateOf(m).cls, href: href(m.name), "data-fk": "row:" + m.name });
    var who = el("span", { "class": "who" });
    var name = el("span", { "class": "name" });
    var c = Array.from(m.name);
    if (c.length > 12) {
      a.title = m.name;
      name.appendChild(el("span", { "class": "h" }, c.slice(0, -6).join("")));
      name.appendChild(el("span", { "class": "t" }, c.slice(-6).join("")));
    } else name.textContent = m.name;
    who.appendChild(name);
    var id = el("span", { "class": "id" });
    id.appendChild(who);
    id.appendChild(stateEl(m, d));
    a.appendChild(id);
    var vals = m.last ? values(m.last) : [null, null, null];
    METRICS.forEach(function (mt, i) { a.appendChild(cell(mt, vals[i], m)); });
    a.appendChild(strip(m, d, marks));
    a.appendChild(extras(m));
    a.appendChild(el("span", { "class": "sr" }, facts(m, d)));
    var li = el("li");
    li.appendChild(a);
    return li;
  }
  function headRow(d, loading) {
    var a = el("div", { "class": "row head", "aria-hidden": "true" });
    a.appendChild(el("span", { "class": "who" }, "Machine"));
    a.appendChild(el("span", { "class": "state" }, "State"));
    METRICS.forEach(function (mt) { a.appendChild(el("span", { "class": "m " + mt.key }, mt.label)); });
    var t = el("span", { "class": "strip" });
    t.appendChild(el("span", { "class": "cap" }, loading ? "Loading " + rangeName(range) + "…" : "CPU, " + SPANS[d.range]));
    t.appendChild(el("span", { "class": "axis" }));
    a.appendChild(t);
    a.appendChild(el("span", { "class": "fx" }, "Uptime"));
    return a;
  }
  // as many labels as the strip has room for; none touches its neighbour, the end or the edge
  function fillAxis(ax, d, marks) {
    var span = d.to - d.from;
    var end = el("span", { "class": "now" }, stale() ? since(d.now) : "now");
    ax.appendChild(end);
    var labels = marks.map(function (mk) {
      var s = el("span", { "class": "at" }, tickLabel(mk[0], span));
      s.style.left = (mk[1] * 100) + "%";
      ax.appendChild(s);
      return s;
    });
    if (!ax.clientWidth) return;
    var limit = end.getBoundingClientRect().left - 8, taken = -Infinity;
    labels.forEach(function (s) {
      var r = s.getBoundingClientRect();
      if (r.right > limit || r.left < taken) ax.removeChild(s);
      else taken = r.right + 8;
    });
  }
  // not reporting first, revoked last, then by name
  function rank(m) { return m.state === "silent" ? 0 : m.state === "reporting" ? 2 : m.state === "revoked" ? 3 : 1; }
  function inOrder(ms) {
    if (!order || ms.length !== order.size || !ms.every(function (m) { return order.has(m.name); })) {
      order = new Map(ms.slice().sort(function (a, b) {
        return rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      }).map(function (m, i) { return [m.name, i]; }));
    }
    return ms.slice().sort(function (a, b) { return order.get(a.name) - order.get(b.name); });
  }
  // Appends to `into` itself: the ticks depend on the width the strip gets there.
  function overview(d, into, loading) {
    var wrap = el("div", { "class": "overview" });
    into.appendChild(wrap);
    if (!d.machines.length) {
      var e = el("div", { "class": "empty" });
      e.appendChild(el("p", {}, "Add one with"));
      e.appendChild(el("code", {}, "bin/simetric machine add <name>"));
      e.appendChild(el("p", {}, "then run the sender on it. Its line appears here after the first sample."));
      wrap.appendChild(e);
      return;
    }
    var head = headRow(d, loading);
    wrap.appendChild(head);
    var ax = head.querySelector(".axis");
    var marks = tickMarks(d, ax.clientWidth ? Math.max(1, Math.min(5, Math.floor(ax.clientWidth / 60))) : 5);
    var list = el("ul", { "class": "rows" });
    inOrder(d.machines).forEach(function (m) { list.appendChild(row(m, d, marks)); });
    wrap.appendChild(list);
    fillAxis(ax, d, marks);
    var key = el("p", { "class": "key" });
    var oneSample = (d.to - d.from) / BUCKETS <= d.step;
    function item(mark, words) {
      var s = el("span", { "class": "k" });
      if (mark) s.appendChild(mark);
      s.appendChild(document.createTextNode(words));
      key.appendChild(s);
    }
    function swatch(cls) { return el("i", { "class": "seg " + cls, "aria-hidden": "true" }); }
    function barSwatch(cls, v) {
      var s = el("span", { "class": "m cpu " + cls, "aria-hidden": "true" });
      s.appendChild(levelBar(v));
      return s;
    }
    item(barSwatch("", 50), "used, with ticks at 80% and 90%");
    item(barSwatch("warn", 85), "80% or more");
    item(barSwatch("crit", 95), "90% or more");
    item(swatch("ok"), "reported");
    if (gapWords(d)) item(swatch("part"), gapWords(d));
    item(swatch("none"), "nothing reported");
    item(null, "Blank: before the first sample.");
    if (oneSample) item(null, "CPU is drawn only where the machine reported.");
    item(null, "Sparse dots above the line are the highest value.");
    item(null, "Grey numbers are the last ones received.");
    wrap.appendChild(key);
  }
  // What the segments prove: the run of fully reported segments up to now. The share has three
  // decimals, so a segment of 2000 minutes or more could hide one.
  function unbroken(m, d) {
    if (m.state !== "reporting" || d.seg * 0.0005 >= 60) return null;
    var i = m.segments.length;
    while (i > 0 && m.segments[i - 1] === 1) i--;
    if (i === m.segments.length) return null;
    if (i === 0) return "Every minute reported in the " + SPANS[d.range] + ".";
    if (m.segments[i - 1] === null) return "Every minute reported since the first sample.";
    return "Every minute reported since " + since(d.from + i * d.seg) + ".";
  }

  // ---------- machine view ----------
  function nearest(pts, t) {
    var best = -1;
    for (var i = 0; i < pts.length; i++) if (best < 0 || Math.abs(pts[i][0] - t) < Math.abs(pts[best][0] - t)) best = i;
    return best;
  }
  function chart(m, d, mt, w, bottom, cursors) {
    var key = mt.col, averaged = d.averaged;
    var L = 36, R = 10, T = 8, B = bottom ? 20 : 4, H = 118 + B;
    var box = el("div", { "class": "chart " + mt.key });
    var head = el("div", { "class": "t" });
    head.appendChild(el("h3", {}, mt.label + " %"));
    var st = m.stats && m.stats[mt.key];
    var last = m.last;
    if (st) {
      var txt = "Average " + pct1(st.avg) + (st.avg_bytes != null ? " (" + bytes(st.avg_bytes) + ")" : "") +
        " · Peak " + pct1(st.max) + (st.max_bytes != null ? " (" + bytes(st.max_bytes) + ")" : "");
      var total = last && mt.key === "mem" ? last.mem_total : last && mt.key === "disk" ? last.disk_total : 0;
      if (total) {
        var free = total - last[mt.key + "_used"];
        txt += " · " + bytes(free) + " free of " + bytes(total) + " at last sample";
      } else if (last && mt.key === "cpu") txt += " · " + coresWord(last.cpu_cores);
      head.appendChild(el("span", {}, txt));
    } else head.appendChild(el("span", {}, "no samples in this range"));
    box.appendChild(head);

    var s = svg("svg", { width: w, height: H, viewBox: "0 0 " + w + " " + H, role: "img", "aria-label": m.name + " " + mt.label + " percent over time" });
    var span = Math.max(1, d.to - d.from);
    var X = function (t) { return L + (t - d.from) / span * (w - L - R); };
    var Y = function (v) { return T + (100 - clampPct(v)) / 100 * (H - T - B); };
    [0, 50, 100].forEach(function (v) {
      s.appendChild(svg("line", { "class": "g", x1: L, x2: w - R, y1: Y(v), y2: Y(v) }));
      var tx = svg("text", { x: L - 6, y: Y(v) + 4, "text-anchor": "end" });
      tx.textContent = v;
      s.appendChild(tx);
    });
    var taken = -Infinity;
    ticks(d.from, d.to, Math.max(2, Math.floor((w - L - R) / 64))).forEach(function (t) {
      var x = X(t);
      s.appendChild(svg("line", { "class": "g", x1: x, x2: x, y1: Y(100), y2: Y(0) }));
      if (bottom) {
        // about 8px a character at 13px: a label that would be cut at the right edge ends there instead
        var label = tickLabel(t, span), half = label.length * 4, cut = x + half > w;
        if ((cut ? x - 2 * half : x - half) < taken) return;
        taken = (cut ? x : x + half) + 6;
        var tx = svg("text", { x: x, y: H - 5, "text-anchor": cut ? "end" : "middle" });
        tx.textContent = label;
        s.appendChild(tx);
      }
    });
    var rs = runs(m.points, 1.5 * d.step);
    if (!m.points.length) {
      var ne = svg("text", { "class": "noline", x: (L + w - R) / 2, y: Y(50) });
      ne.textContent = m.last ? "no samples in this range" : "no sample yet";
      s.appendChild(ne);
    } else {
      // dots: the band from lowest to highest on averages, else the room under the line
      var id = "dots-" + mt.key;
      var defs = svg("defs");
      var pat = svg("pattern", { id: id, width: 4, height: 4, patternUnits: "userSpaceOnUse" });
      pat.appendChild(svg("rect", { width: 2, height: 2 }));
      if (averaged) pat.appendChild(svg("rect", { x: 2, y: 2, width: 2, height: 2 }));
      defs.appendChild(pat);
      s.appendChild(defs);
      var fill = averaged
        ? bandPath(rs, 4 + 2 * (key - 1), 5 + 2 * (key - 1), X, Y)
        : rs.map(function (r) { return "M" + f(X(r[0][0])) + " " + f(Y(0)) + "L" + linePath([r], key, X, Y).slice(1) + "V" + f(Y(0)) + "Z"; }).join("");
      s.appendChild(svg("path", { "class": averaged ? "band" : "under", d: fill, fill: "url(#" + id + ")" }));
      s.appendChild(svg("path", { "class": "line", d: linePath(rs, key, X, Y) }));
    }
    var cur = svg("line", { "class": "cursor", y1: Y(100), y2: Y(0), visibility: "hidden" });
    s.appendChild(cur);
    cursors.push(cur);

    function timeAt(ev) {
      var r = s.getBoundingClientRect();
      var x = (ev.clientX - r.left) * (w / (r.width || w));
      return d.from + Math.min(1, Math.max(0, (x - L) / (w - L - R))) * span;
    }
    function move(ev) {
      if (!m.points.length) return;
      cursorApi.set(timeAt(ev));
    }
    s.addEventListener("pointermove", move);
    s.addEventListener("pointerdown", move);
    s.addEventListener("pointerleave", function (ev) { if (ev.pointerType !== "touch") cursorApi.set(null); });
    cursors.X = X;
    box.appendChild(s);
    return box;
  }
  function machineView(m, d, loading) {
    var wrap = el("div", { "class": "machine" });
    var h = el("div", { "class": "mh" });
    h.appendChild(el("a", { "class": "back", href: href(null), "data-fk": "back" }, "← All machines"));
    h.appendChild(el("h2", {}, m.name));
    h.appendChild(stateEl(m, d));
    wrap.appendChild(h);

    var rp = el("div", { "class": "panel" });
    var rh = el("div", { "class": "t" });
    rh.appendChild(el("h3", {}, "Uptime"));
    rh.appendChild(el("span", {}, loading ? "Loading " + rangeName(range) + "…" : m.first ? "first sample " + stamp(m.first) : "no sample yet"));
    rp.appendChild(rh);
    rp.appendChild(repBar(m, d));
    rp.appendChild(shareEl(m));
    // always there, so a change of state moves nothing
    rp.appendChild(el("p", { "class": "run" }, loading ? "" : unbroken(m, d) || ""));
    var lg = el("div", { "class": "legend" });
    [["full", "every minute reported"], ["minor", gapWords(d) && "a few minutes missing"], ["part", gapWords(d)], ["none", "nothing reported"], ["null", "before the first sample"]].forEach(function (x) {
      if (!x[1]) return;
      var sp = el("span");
      var i = el("i", { "class": "seg " + x[0] });
      sp.appendChild(i);
      sp.appendChild(document.createTextNode(x[1]));
      lg.appendChild(sp);
    });
    rp.appendChild(lg);
    wrap.appendChild(rp);

    var readout = el("div", { "class": "readout", "aria-live": "off" });
    wrap.appendChild(readout);
    var charts = el("div", { "class": "charts", tabindex: "0", role: "group", "data-fk": "charts",
      "aria-label": "Charts for " + m.name + ". Left and right arrow keys move the cursor through the samples." });
    var cs = window.getComputedStyle(main);
    var inner = main.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    var w = inner > 0 ? Math.max(240, Math.floor(inner)) : 640;
    var cursors = [];
    METRICS.forEach(function (mt, i) { charts.appendChild(chart(m, d, mt, w, i === METRICS.length - 1, cursors)); });
    wrap.appendChild(charts);
    if (d.averaged) {
      wrap.appendChild(el("p", { "class": "note" }, "Lines are the average of each " + stepWord(d.step) + "; the dotted band behind them runs from the lowest to the highest value in it, so a spike stays visible."));
    }

    var pts = m.points, gap = 1.5 * d.step;
    var X = cursors.X;
    function paint() {
      readout.textContent = "";
      var i = pts.length ? (cursor == null ? pts.length - 1 : nearest(pts, cursor)) : -1;
      var p = i >= 0 ? pts[i] : null;
      var gapHit = p && cursor != null && Math.abs(p[0] - cursor) > gap;
      cursors.forEach(function (c) {
        if (cursor == null || !p) c.setAttribute("visibility", "hidden");
        else {
          var x = X(gapHit ? cursor : p[0]);
          c.setAttribute("x1", x); c.setAttribute("x2", x);
          c.setAttribute("visibility", "visible");
        }
      });
      var label;
      if (!p) label = "No samples in this range";
      else if (gapHit) label = stamp(cursor) + ": no sample";
      else label = (cursor == null ? "Latest: " : "") + stamp(p[0]) + (d.averaged ? " to " + hm(new Date(Math.min(p[0] + d.step, d.to) * 1000)) : "");
      readout.appendChild(el("span", { "class": "rt" }, label));
      var said = [label];
      METRICS.forEach(function (mt) {
        var shown = p && !gapHit;
        var lvl = shown && m.state !== "revoked" ? level(p[mt.col]) : "";
        var word = levelWord(lvl);
        var v = el("span", { "class": "rv " + mt.key + (lvl ? " " + lvl : "") });
        var k = el("span", { "class": "k" }, mt.label + " ");
        if (word) k.appendChild(el("em", { "class": "lv" }, word));
        v.appendChild(k);
        v.appendChild(el("b", {}, shown ? pct(p[mt.col]) : "—"));
        v.appendChild(levelBar(shown ? p[mt.col] : null));
        said.push(mt.label + " " + (shown ? pct(p[mt.col]) : "no sample") + (word ? " " + word : ""));
        if (d.averaged) v.appendChild(el("span", { "class": "mm" }, p && !gapHit ? " " + pct(p[4 + 2 * (mt.col - 1)]) + " to " + pct(p[5 + 2 * (mt.col - 1)]) : " —"));
        readout.appendChild(v);
      });
      return said.join(", ");
    }
    cursorApi = {
      set: function (t) { cursor = t; paint(); }
    };
    charts.addEventListener("keydown", function (ev) {
      if (!pts.length) return;
      var k = ev.key;
      if (k === "Escape") { cursor = null; liveEl.textContent = paint(); return; }
      var i = cursor == null ? pts.length - 1 : nearest(pts, cursor);
      if (k === "ArrowLeft") i = cursor == null ? i : i - 1;
      else if (k === "ArrowRight") i = cursor == null ? i : i + 1;
      else if (k === "Home") i = 0;
      else if (k === "End") i = pts.length - 1;
      else return;
      ev.preventDefault();
      cursor = pts[Math.min(pts.length - 1, Math.max(0, i))][0];
      liveEl.textContent = paint();
    });
    paint();
    return wrap;
  }

  // ---------- render ----------
  function renderRanges() {
    var box = document.getElementById("ranges");
    box.textContent = "";
    RANGES.forEach(function (r) {
      var b = el("button", { type: "button", "data-fk": "range:" + r[0], "aria-pressed": String(r[0] === range) }, r[1]);
      b.addEventListener("click", function () { location.hash = href(route.name, r[0]); });
      box.appendChild(b);
    });
  }
  function render() {
    var scroll = document.documentElement.scrollTop;
    var ae = document.activeElement;
    var fk = ae && ae.getAttribute ? ae.getAttribute("data-fk") : null;
    cursorApi = null;
    hideTip();
    renderRanges();
    renderSentence();
    renderSummary();
    main.textContent = "";
    // on a range change the old picture stays, dimmed, until the new one is here
    var loading = !!data && data.range !== range && failure == null;
    main.className = (route.name != null ? "one" : "all") + (loading ? " loading" : "");
    main.setAttribute("aria-busy", String(loading));
    if (!data) {
      main.appendChild(el("div", { "class": "empty" }, failure ? "Nothing to show yet." : "Loading…"));
    } else if (route.name != null) {
      var m = data.machines.filter(function (x) { return x.name === route.name; })[0];
      if (!m) {
        var nf = el("div", { "class": "empty" }, "No machine called " + route.name + ". ");
        nf.appendChild(el("a", { href: href(null) }, "Back to all machines"));
        main.appendChild(nf);
      } else main.appendChild(machineView(m, data, loading));
    } else overview(data, main, loading);
    footEl.textContent = "Times are in " + zoneName() + ". " +
      (data ? "Updated " + since(data.now) +
        (since(drawnNow) !== since(data.now) ? " (charts drawn " + since(drawnNow) + ")" : "") +
        ", refreshes every minute while this tab is open. " : "") +
      "Uptime is the share of minutes in which a sample arrived; off, asleep and offline look the same.";
    document.title = (route.name != null ? route.name + " · " : "") + "simetric";
    if (fk) {
      var again = document.querySelector('[data-fk="' + fk.replace(/"/g, '\\"') + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    document.documentElement.scrollTop = scroll;
    if (returning && route.name == null && data) {
      document.documentElement.scrollTop = returning.y;
      var opened = document.querySelector('[data-fk="row:' + returning.name.replace(/"/g, '\\"') + '"]');
      if (opened) {
        opened.focus({ preventScroll: true });
        if (opened.scrollIntoView) opened.scrollIntoView({ block: "nearest" });
      }
      returning = null;
    }
  }

  function fail(e) {
    if (e && e.status) return e.status === 401 || e.status === 403 ? "not signed in, " + e.status : "server answered " + e.status;
    return "no connection";
  }
  function ask(asked, only) {
    try {
      return Promise.resolve(window.SIMETRIC_SOURCE
        ? window.SIMETRIC_SOURCE(asked, only)
        : fetch("/api/series?range=" + asked + (only ? "&only=" + only : ""), { credentials: "same-origin", cache: "no-store" }).then(function (r) {
            if (!r.ok) { var err = new Error("status"); err.status = r.status; throw err; }
            return r.json();
          }));
    } catch (e) { return Promise.reject(e); }
  }
  function load() {
    var id = ++reqId, asked = range;
    ask(asked).then(function (j) {
      if (id !== reqId) return;
      data = j; drawnNow = j.now; fullAt = okAt = Date.now(); failure = null;
    }, function (e) {
      if (id !== reqId) return;
      failure = fail(e);
      if (window.console) console.warn("simetric: fetch failed", e);
    }).then(function () { if (id === reqId) render(); });
  }
  // The state of every machine, a few rows on the server. Charts stay as drawn.
  function loadState() {
    var id = reqId, sid = ++stateReq, asked = range;
    ask(asked, "state").then(function (j) {
      if (id !== reqId || sid !== stateReq) return;
      var byName = {};
      j.machines.forEach(function (m) { byName[m.name] = m; });
      var same = data.range === asked && j.machines.length === data.machines.length &&
        data.machines.every(function (m) { return byName[m.name]; });
      if (!same) return load();
      data.machines.forEach(function (m) {
        var s = byName[m.name];
        m.state = s.state; m.first = s.first; m.last = s.last;
      });
      data.now = j.now; okAt = Date.now(); failure = null;
      render();
    }, function (e) {
      if (id !== reqId || sid !== stateReq) return;
      failure = fail(e);
      if (window.console) console.warn("simetric: fetch failed", e);
      render();
    });
  }
  function refresh() {
    if (data && data.range === range && Date.now() - fullAt < FULL_EVERY[range] - 5000) loadState();
    else load();
  }

  function onHash() {
    var prevRange = range, prevName = route.name, y = document.documentElement.scrollTop;
    parseHash();
    if (prevName === null && route.name === null && prevRange !== range) order = null;
    if (prevName !== route.name) {
      cursor = null;
      liveEl.textContent = "";
      if (route.name == null) returning = back && back.name === prevName ? back : null;
      else {
        if (prevName == null) back = { name: route.name, y: y };
        document.documentElement.scrollTop = 0;
      }
    }
    if (prevRange !== range) { failure = null; load(); }
    render();
  }

  var rt = 0;
  window.addEventListener("resize", function () {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    clearTimeout(rt);
    rt = setTimeout(render, 120);
  });
  window.addEventListener("hashchange", onHash);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) order = null;
    else wake();
  });
  setInterval(function () { if (!document.hidden) wake(); }, 60000);
  // old data says so before the answer arrives, or if none does
  function wake() {
    if (stale()) render();
    refresh();
  }

  // the page restores its own place: the content is not there when the browser would
  if (window.history) history.scrollRestoration = "manual";
  width = window.innerWidth;
  parseHash();
  render();
  load();
})();
