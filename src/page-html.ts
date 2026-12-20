export const PAGE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>simetric</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f6f7f9; --card: #fff; --fg: #1a1d21; --muted: #667085; --line: #e3e6eb; --grid: #e9ecf0;
  --cpu: #2563eb; --mem: #7c3aed; --disk: #d97706; --ok: #16a34a; --stale: #d97706; --off: #dc2626;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101216; --card: #181b21; --fg: #e8eaee; --muted: #9aa3b2; --line: #2a2f38; --grid: #272c34;
    --cpu: #60a5fa; --mem: #a78bfa; --disk: #fbbf24; --ok: #4ade80; --stale: #fbbf24; --off: #f87171;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 12px 20px; }
h1 { font-size: 16px; margin: 0; font-weight: 650; }
.ranges { display: flex; gap: 2px; background: var(--line); padding: 2px; border-radius: 8px; }
.ranges button { font: inherit; border: 0; background: transparent; color: var(--muted); padding: 4px 10px; border-radius: 6px; cursor: pointer; }
.ranges button[aria-pressed="true"] { background: var(--card); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,.15); }
#status { color: var(--muted); font-size: 12px; margin-left: auto; }
main { padding: 0 20px 24px; display: grid; gap: 10px; }
.machine { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 10px 14px; display: grid; grid-template-columns: 170px 1fr; gap: 6px 16px; align-items: start; }
.info h2 { font-size: 15px; margin: 0; display: flex; align-items: center; gap: 6px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex: none; }
.dot.stale { background: var(--stale); } .dot.off { background: var(--off); }
.seen { color: var(--muted); font-size: 12px; margin: 2px 0 6px; }
.info dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 0 8px; font-size: 12px; }
.info dt { color: var(--muted); } .info dd { margin: 0; font-variant-numeric: tabular-nums; }
.charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px; }
.chart .t { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
.chart .t b { color: var(--fg); font-weight: 600; font-variant-numeric: tabular-nums; }
svg { width: 100%; height: auto; display: block; overflow: visible; touch-action: none; }
svg text { fill: var(--muted); font-size: 9px; font-family: inherit; }
.g { stroke: var(--grid); stroke-width: 1; }
.cursor { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 2 2; }
.empty { color: var(--muted); padding: 40px 0; text-align: center; }
.err { color: var(--off); }
@media (max-width: 720px) { .machine { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header>
  <h1>simetric</h1>
  <div class="ranges" id="ranges" role="group" aria-label="Time range"></div>
  <div id="status" role="status"></div>
</header>
<main id="main"><div class="empty">Loading…</div></main>
<script nonce="__NONCE__">
"use strict";
(function () {
  var RANGES = [["1h", "1 hour"], ["24h", "24 hours"], ["7d", "7 days"], ["90d", "90 days"], ["all", "All"]];
  var METRICS = [["cpu", "CPU", 1, "--cpu"], ["mem", "Memory", 2, "--mem"], ["disk", "Disk", 3, "--disk"]];
  var NS = "http://www.w3.org/2000/svg";
  var W = 300, H = 118, L = 26, R = 6, T = 6, B = 16;
  var range = (location.hash || "").slice(1);
  if (!RANGES.some(function (r) { return r[0] === range; })) range = "24h";
  var data = null, loading = false;
  var main = document.getElementById("main");
  var statusEl = document.getElementById("status");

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
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function hm(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function dm(d) { return d.getDate() + " " + MON[d.getMonth()]; }
  function full(t) { var d = new Date(t * 1000); return dm(d) + " " + hm(d); }
  function ago(sec) {
    if (sec < 90) return "just now";
    if (sec < 5400) return Math.round(sec / 60) + " min ago";
    if (sec < 172800) return Math.round(sec / 3600) + " h ago";
    return Math.round(sec / 86400) + " days ago";
  }
  function bytes(n) {
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
    return (n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)) + " " + u[i];
  }
  function pct(v) { return v.toFixed(v < 10 ? 1 : 0) + "%"; }

  var TICKS = [300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2592000, 7776000, 15552000, 31536000];
  function ticks(x0, x1) {
    var step = TICKS[TICKS.length - 1];
    for (var i = 0; i < TICKS.length; i++) if ((x1 - x0) / TICKS[i] <= 5) { step = TICKS[i]; break; }
    var off = -new Date(x0 * 1000).getTimezoneOffset() * 60;
    var out = [];
    for (var t = Math.ceil((x0 + off) / step) * step - off; t <= x1; t += step) out.push([t, step]);
    return out;
  }
  function tickLabel(t, step) {
    var d = new Date(t * 1000);
    if (step >= 86400) return dm(d);
    return d.getHours() === 0 && d.getMinutes() === 0 ? dm(d) : hm(d);
  }

  function chart(m, metric, x0, x1, step) {
    var key = metric[2], color = "var(" + metric[3] + ")";
    var box = el("div", { "class": "chart" });
    var head = el("div", { "class": "t" });
    head.appendChild(el("span", {}, metric[1] + " %"));
    var val = el("b", {}, "");
    head.appendChild(val);
    box.appendChild(head);

    var s = svg("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": m.name + " " + metric[1] + " percent over time" });
    var span = Math.max(1, x1 - x0);
    function X(t) { return L + (t - x0) / span * (W - L - R); }
    function Y(v) { v = Math.min(100, Math.max(0, v)); return T + (100 - v) / 100 * (H - T - B); }
    [0, 50, 100].forEach(function (v) {
      s.appendChild(svg("line", { "class": "g", x1: L, x2: W - R, y1: Y(v), y2: Y(v) }));
      var tx = svg("text", { x: L - 4, y: Y(v) + 3, "text-anchor": "end" });
      tx.textContent = v;
      s.appendChild(tx);
    });
    ticks(x0, x1).forEach(function (k) {
      var x = X(k[0]);
      s.appendChild(svg("line", { "class": "g", x1: x, x2: x, y1: Y(100), y2: Y(0) }));
      var tx = svg("text", { x: x, y: H - 3, "text-anchor": "middle" });
      tx.textContent = tickLabel(k[0], k[1]);
      s.appendChild(tx);
    });

    var pts = m.points, gap = step * 2.5, d = "", dots = [], prev = null;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (prev !== null && p[0] - prev[0] <= gap) {
        d += "L" + X(p[0]).toFixed(1) + " " + Y(p[key]).toFixed(1);
      } else {
        d += "M" + X(p[0]).toFixed(1) + " " + Y(p[key]).toFixed(1);
        var next = pts[i + 1];
        if (!next || next[0] - p[0] > gap) dots.push(p);
      }
      prev = p;
    }
    s.appendChild(svg("path", { d: d, fill: "none", stroke: color, "stroke-width": 1.5, "stroke-linejoin": "round" }));
    dots.forEach(function (p) { s.appendChild(svg("circle", { cx: X(p[0]), cy: Y(p[key]), r: 1.8, fill: color })); });

    var cur = svg("line", { "class": "cursor", y1: Y(100), y2: Y(0), visibility: "hidden" });
    s.appendChild(cur);
    var latest = pts.length ? pts[pts.length - 1] : null;
    function showLatest() {
      cur.setAttribute("visibility", "hidden");
      val.textContent = latest ? pct(latest[key]) : "";
    }
    showLatest();
    s.addEventListener("pointermove", function (ev) {
      var r = s.getBoundingClientRect();
      var t = x0 + ((ev.clientX - r.left) / r.width * W - L) / (W - L - R) * span;
      var best = null;
      for (var j = 0; j < pts.length; j++) if (best === null || Math.abs(pts[j][0] - t) < Math.abs(best[0] - t)) best = pts[j];
      if (!best || Math.abs(best[0] - t) > Math.max(gap, span / 40)) return showLatest();
      cur.setAttribute("x1", X(best[0])); cur.setAttribute("x2", X(best[0]));
      cur.setAttribute("visibility", "visible");
      val.textContent = full(best[0]) + "  " + pct(best[key]);
    });
    s.addEventListener("pointerleave", showLatest);
    box.appendChild(s);
    return box;
  }

  function machine(m, d) {
    var card = el("section", { "class": "machine" });
    var info = el("div", { "class": "info" });
    var h = el("h2");
    var l = m.last;
    var age = l ? d.now - l.ts : null;
    var cls = m.revoked ? "dot off" : age === null ? "dot off" : age > 900 ? "dot off" : age > 180 ? "dot stale" : "dot";
    h.appendChild(el("span", { "class": cls }));
    h.appendChild(el("span", {}, m.name));
    info.appendChild(h);
    info.appendChild(el("div", { "class": "seen" }, (m.revoked ? "revoked · " : "") + (l ? "reported " + ago(age) : "no recent samples")));
    if (l) {
      var dl = el("dl");
      [["CPU", pct(l.cpu_pct) + " · " + l.cpu_cores + (l.cpu_cores === 1 ? " core" : " cores")],
       ["Memory", pct(100 * l.mem_used / l.mem_total) + " · " + bytes(l.mem_used) + " of " + bytes(l.mem_total)],
       ["Disk", pct(100 * l.disk_used / l.disk_total) + " · " + bytes(l.disk_used) + " of " + bytes(l.disk_total)]
      ].forEach(function (r) { dl.appendChild(el("dt", {}, r[0])); dl.appendChild(el("dd", {}, r[1])); });
      info.appendChild(dl);
    }
    card.appendChild(info);
    var charts = el("div", { "class": "charts" });
    var x0 = d.range === "all" ? d.from : d.now - ({ "1h": 3600, "24h": 86400, "7d": 604800, "90d": 7776000 })[d.range];
    METRICS.forEach(function (mt) { charts.appendChild(chart(m, mt, x0, d.now, d.step)); });
    card.appendChild(charts);
    return card;
  }

  function render() {
    if (!data) return;
    main.textContent = "";
    if (!data.machines.length) main.appendChild(el("div", { "class": "empty" }, "No samples in this range yet."));
    data.machines.forEach(function (m) { main.appendChild(machine(m, data)); });
    statusEl.className = "";
    statusEl.textContent = "Updated " + hm(new Date());
  }

  function buttons() {
    var box = document.getElementById("ranges");
    box.textContent = "";
    RANGES.forEach(function (r) {
      var b = el("button", { type: "button", "aria-pressed": String(r[0] === range) }, r[1]);
      b.addEventListener("click", function () { range = r[0]; location.hash = range; buttons(); load(); });
      box.appendChild(b);
    });
  }

  function load() {
    if (loading) return;
    loading = true;
    var asked = range;
    fetch("/api/series?range=" + asked, { credentials: "same-origin", cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Not signed in (" + r.status + ")" : "Server answered " + r.status);
        return r.json();
      })
      .then(function (j) { if (asked === range) { data = j; render(); } })
      .catch(function (e) { statusEl.className = "err"; statusEl.textContent = e.message || "Could not load"; })
      .then(function () { loading = false; if (asked !== range) load(); });
  }

  buttons();
  load();
  setInterval(function () { if (!document.hidden) load(); }, 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
})();
</script>
</body>
</html>
`;
