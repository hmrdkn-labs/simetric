"use strict";
(function () {
  var RANGES = [["1h", "1 hour"], ["24h", "24 hours"], ["7d", "7 days"], ["90d", "90 days"], ["all", "All"]];
  var METRICS = [
    { key: "cpu", label: "CPU", col: 1, color: "--cpu" },
    { key: "mem", label: "Memory", col: 2, color: "--mem" },
    { key: "disk", label: "Disk", col: 3, color: "--disk" }
  ];
  var NS = "http://www.w3.org/2000/svg";
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var range = "24h";
  var route = { name: null };
  var data = null;        // last good full answer, its machines' state kept current by state-only answers
  var drawnNow = 0;       // `now` of the answer the charts were drawn from
  var fullAt = 0;         // Date.now() when the last full answer arrived
  var stateReq = 0;
  var failure = null;     // message of the last failed fetch
  var reqId = 0;
  var cursor = null;      // shared cursor of the machine view, a time in seconds
  var cursorApi = null;   // set by the machine view
  var width = 0;

  var main = document.getElementById("main");
  var sentenceEl = document.getElementById("sentence");
  var footEl = document.getElementById("foot");
  var tipEl = document.getElementById("tip");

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
  function pct(v) { return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + "%"; }
  function pct1(v) { return v.toFixed(1) + "%"; }
  function stepWord(s) { return s >= 3600 ? s / 3600 + (s === 3600 ? " hour" : " hours") : s / 60 + " min"; }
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
  function stateLine(m, d) {
    var s = stateOf(m);
    if (m.state === "silent" && m.last) return { cls: "silent", word: "silent since " + when(m.last.ts, d.now) };
    if (m.state === "late") return { cls: "late", word: "late, last sample " + dur(d.now - m.last.ts) + " ago" };
    return s;
  }
  function stateEl(m, d) {
    var s = stateLine(m, d);
    var e = el("span", { "class": "state " + (m.state === "late" || m.state === "silent" ? m.state : "") });
    e.appendChild(el("i", { "class": "dot " + s.cls, "aria-hidden": "true" }));
    e.appendChild(el("span", {}, s.word));
    return e;
  }
  function sentence(d) {
    var ms = d.machines;
    if (!ms.length) return { level: "warn", text: "No machines yet. Add one with: bin/simetric machine add <name>" };
    var revoked = ms.filter(function (m) { return m.state === "revoked"; }).length;
    var live = ms.filter(function (m) { return m.state !== "revoked"; });
    var bad = live.filter(function (m) { return m.state !== "reporting"; });
    var tail = revoked ? " (" + revoked + " revoked)" : "";
    function one(m) { return m.last ? m.name + " has not reported for " + dur(d.now - m.last.ts) : m.name + " has no sample yet"; }
    if (!live.length) return { level: "warn", text: "No active machines" + tail };
    if (!bad.length) return { level: "ok", text: (live.length === 1 ? "The 1 machine is reporting" : "All " + live.length + " machines reporting") + tail };
    var level = bad.some(function (m) { return m.state === "silent"; }) ? "bad" : "warn";
    if (bad.length === 1) return { level: level, text: one(bad[0]) + tail };
    return {
      level: level,
      text: bad.length + " machines are not reporting: " + bad.map(function (m) {
        return m.name + (m.last ? " for " + dur(d.now - m.last.ts) : " (no sample yet)");
      }).join(", ") + tail
    };
  }
  // How long the charts may be older than the state: a full series every minute on 1h, then 10, 30.
  var FULL_EVERY = { "1h": 60000, "24h": 600000, "7d": 1800000, "90d": 1800000, all: 1800000 };
  function renderSentence() {
    var s, level, dotCls = "";
    if (!data) {
      s = failure ? "Could not load data: " + failure : "Loading…";
      level = failure ? "bad" : "";
    } else {
      var base = sentence(data);
      level = base.level;
      s = base.text;
      if (failure) {
        s = "Could not refresh (" + failure + "). Showing the last data, from " + hm(new Date(data.now * 1000)) + ": " + s;
        level = "bad";
      }
      dotCls = level === "ok" ? "" : level === "warn" ? "late" : "silent";
    }
    sentenceEl.className = level;
    sentenceEl.textContent = "";
    if (data) sentenceEl.appendChild(el("i", { "class": "dot " + dotCls, "aria-hidden": "true" }));
    sentenceEl.appendChild(el("span", { "class": "txt" }, s));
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
  function segClass(s) { return s === null ? "null" : s >= 1 ? "full" : s <= 0 ? "none" : "part"; }
  function repBar(m, d, big) {
    var bar = el("div", { "class": "bar" + (big ? " big" : "") });
    m.segments.forEach(function (s, i) {
      var e = el("span", { "class": "seg " + segClass(s) });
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
    if (big) {
      var active = -1;
      bar.setAttribute("tabindex", "0");
      bar.setAttribute("role", "group");
      bar.setAttribute("data-fk", "bar");
      bar.setAttribute("aria-label", "Reporting bar, " + m.segments.length + " segments. Left and right arrow keys read each segment.");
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
      });
      bar.addEventListener("focus", function () { if (active < 0) go(segs.length - 1); });
      bar.addEventListener("blur", function () {
        if (active >= 0) segs[active].classList.remove("on");
        active = -1;
        hideTip();
      });
    }
    return bar;
  }
  function shareEl(m) {
    var s = el("div", { "class": "share" });
    if (m.share === null) { s.textContent = "no reporting data in this range"; return s; }
    s.appendChild(el("b", {}, m.share.toFixed(1) + "%"));
    s.appendChild(document.createTextNode(" reporting"));
    return s;
  }

  // ---------- overview ----------
  function meter(label, v) {
    var lvl = v >= 90 ? "crit" : v >= 80 ? "warn" : "ok";
    var box = el("div", { "class": lvl });
    var l = el("div", { "class": "ml" });
    l.appendChild(el("span", {}, label));
    l.appendChild(el("b", {}, pct(v)));
    if (lvl !== "ok") l.appendChild(el("span", { "class": "flag" }, lvl === "crit" ? "critical" : "high"));
    box.appendChild(l);
    var mt = el("div", { "class": "meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(v)), "aria-label": label });
    var fill = el("i");
    fill.style.width = Math.min(100, Math.max(0, v)) + "%";
    mt.appendChild(fill);
    box.appendChild(mt);
    return box;
  }
  function spark(m, d, mt) {
    var s = svg("svg", { "class": "spark", viewBox: "0 0 100 30", preserveAspectRatio: "none", "aria-hidden": "true" });
    var span = Math.max(1, d.to - d.from);
    var X = function (t) { return 1 + (t - d.from) / span * 98; };
    var Y = function (v) { return 2 + (100 - clampPct(v)) / 100 * 26; };
    s.appendChild(svg("line", { "class": "bl", x1: 0, x2: 100, y1: 29.5, y2: 29.5 }));
    var path = svg("path", { stroke: "var(" + mt.color + ")" });
    path.setAttribute("d", linePath(runs(m.points, 1.5 * d.step), mt.col, X, Y));
    s.appendChild(path);
    return s;
  }
  function row(m, d) {
    var a = el("a", { "class": "row " + (m.state === "late" || m.state === "silent" ? m.state : ""), href: href(m.name), "data-fk": "row:" + m.name });
    var who = el("div", { "class": "who" });
    who.appendChild(el("span", { "class": "name" }, m.name));
    who.appendChild(stateEl(m, d));
    a.appendChild(who);
    var metrics = el("div", { "class": "metrics" });
    if (!m.last) {
      metrics.appendChild(el("div", { "class": "nosample" }, "no sample yet"));
      metrics.style.display = "block";
    } else {
      var l = m.last;
      var vals = [l.cpu_pct, 100 * l.mem_used / l.mem_total, 100 * l.disk_used / l.disk_total];
      METRICS.forEach(function (mt, i) {
        var c = meter(mt.label, vals[i]);
        c.classList.add("mc");
        c.appendChild(spark(m, d, mt));
        metrics.appendChild(c);
      });
    }
    a.appendChild(metrics);
    var rep = el("div", { "class": "rep" });
    rep.appendChild(repBar(m, d, false));
    rep.appendChild(shareEl(m));
    a.appendChild(rep);
    return a;
  }
  function headRow(d) {
    var a = el("div", { "class": "row head", "aria-hidden": "true" });
    a.appendChild(el("div", {}, "Machine"));
    var metrics = el("div", { "class": "metrics" });
    METRICS.forEach(function (mt) {
      var c = el("div", { "class": "mc" });
      c.appendChild(el("div", {}, mt.label));
      var ax = el("div", { "class": "axis" });
      ax.appendChild(el("span", {}, stamp(d.from)));
      ax.appendChild(el("span", {}, "now"));
      c.appendChild(ax);
      metrics.appendChild(c);
    });
    a.appendChild(metrics);
    a.appendChild(el("div", {}, "Reporting, oldest to newest"));
    return a;
  }
  function rank(m) { return m.state === "reporting" ? 1 : 0; }
  function overview(d) {
    var wrap = el("div", { "class": "overview" });
    if (!d.machines.length) {
      var e = el("div", { "class": "empty" });
      e.appendChild(document.createTextNode("No machines yet. Add one with "));
      e.appendChild(el("code", {}, "bin/simetric machine add <name>"));
      e.appendChild(document.createTextNode(", then run the sender on it."));
      wrap.appendChild(e);
      return wrap;
    }
    wrap.appendChild(headRow(d));
    d.machines.slice().sort(function (a, b) {
      return rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    }).forEach(function (m) { wrap.appendChild(row(m, d)); });
    return wrap;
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
    var box = el("div", { "class": "chart" });
    var head = el("div", { "class": "t" });
    head.appendChild(el("b", {}, mt.label + " %"));
    var st = m.stats && m.stats[mt.key];
    var last = m.last;
    if (st) {
      var txt = "Average " + pct1(st.avg) + (st.avg_bytes != null ? " (" + bytes(st.avg_bytes) + ")" : "") +
        " · Peak " + pct1(st.max) + (st.max_bytes != null ? " (" + bytes(st.max_bytes) + ")" : "");
      var total = last && mt.key === "mem" ? last.mem_total : last && mt.key === "disk" ? last.disk_total : 0;
      head.appendChild(el("span", {}, txt + (total ? " · of " + bytes(total) : "")));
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
    ticks(d.from, d.to, Math.max(2, Math.floor((w - L - R) / 64))).forEach(function (t) {
      var x = X(t);
      s.appendChild(svg("line", { "class": "g", x1: x, x2: x, y1: Y(100), y2: Y(0) }));
      if (bottom) {
        var tx = svg("text", { x: x, y: H - 5, "text-anchor": "middle" });
        tx.textContent = tickLabel(t, span);
        s.appendChild(tx);
      }
    });
    var rs = runs(m.points, 1.5 * d.step);
    if (!m.points.length) {
      var ne = svg("text", { "class": "noline", x: (L + w - R) / 2, y: Y(50) });
      ne.textContent = m.last ? "no samples in this range" : "no sample yet";
      s.appendChild(ne);
    } else {
      if (averaged) s.appendChild(svg("path", { "class": "band", d: bandPath(rs, 4 + 2 * (key - 1), 5 + 2 * (key - 1), X, Y), fill: "var(" + mt.color + ")" }));
      s.appendChild(svg("path", { "class": "line", d: linePath(rs, key, X, Y), stroke: "var(" + mt.color + ")" }));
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
  function machineView(m, d) {
    var wrap = el("div", { "class": "machine" });
    var back = el("a", { "class": "back", href: href(null), "data-fk": "back" }, "← All machines");
    wrap.appendChild(back);
    var h = el("div", { "class": "mh" });
    h.appendChild(el("h2", {}, m.name));
    h.appendChild(stateEl(m, d));
    wrap.appendChild(h);

    var rp = el("div", { "class": "panel" });
    rp.appendChild(el("h3", {}, "Reporting: " + (m.first ? "first sample " + stamp(m.first) : "no sample yet")));
    rp.appendChild(repBar(m, d, true));
    rp.appendChild(shareEl(m));
    var lg = el("div", { "class": "legend" });
    [["full", "every minute reported"], ["part", "some minutes missing"], ["none", "nothing reported"], ["null", "before the first sample"]].forEach(function (x) {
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
    var w = inner > 0 ? Math.max(240, Math.floor(inner - 30)) : 640;
    var cursors = [];
    METRICS.forEach(function (mt, i) { charts.appendChild(chart(m, d, mt, w, i === METRICS.length - 1, cursors)); });
    wrap.appendChild(charts);
    if (d.averaged) {
      wrap.appendChild(el("p", { "class": "note" }, "Lines are the average of each " + stepWord(d.step) + "; the faint band behind them runs from the lowest to the highest value in it, so a spike stays visible."));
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
      METRICS.forEach(function (mt) {
        var v = el("span", { "class": "rv" });
        var sw = el("i");
        sw.style.background = "var(" + mt.color + ")";
        v.appendChild(sw);
        var text = mt.label + " " + (p && !gapHit ? pct(p[mt.col]) : "—");
        v.appendChild(document.createTextNode(text));
        if (p && !gapHit && d.averaged) v.appendChild(el("span", { "class": "mm" }, " (" + pct(p[4 + 2 * (mt.col - 1)]) + " to " + pct(p[5 + 2 * (mt.col - 1)]) + ")"));
        readout.appendChild(v);
      });
    }
    cursorApi = {
      set: function (t) { cursor = t; paint(); }
    };
    charts.addEventListener("keydown", function (ev) {
      if (!pts.length) return;
      var k = ev.key;
      if (k === "Escape") { cursor = null; paint(); return; }
      var i = cursor == null ? pts.length - 1 : nearest(pts, cursor);
      if (k === "ArrowLeft") i = cursor == null ? i : i - 1;
      else if (k === "ArrowRight") i = cursor == null ? i : i + 1;
      else if (k === "Home") i = 0;
      else if (k === "End") i = pts.length - 1;
      else return;
      ev.preventDefault();
      cursor = pts[Math.min(pts.length - 1, Math.max(0, i))][0];
      paint();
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
    main.textContent = "";
    if (!data) {
      main.appendChild(el("div", { "class": "empty" }, failure ? "Nothing to show yet." : "Loading…"));
    } else if (data.range !== range) {
      main.appendChild(el("div", { "class": "empty" }, failure ? "Nothing to show for this range." : "Loading…"));
    } else if (route.name != null) {
      var m = data.machines.filter(function (x) { return x.name === route.name; })[0];
      if (!m) {
        var nf = el("div", { "class": "empty" }, "No machine called " + route.name + ". ");
        nf.appendChild(el("a", { href: href(null) }, "Back to all machines"));
        main.appendChild(nf);
      } else main.appendChild(machineView(m, data));
    } else main.appendChild(overview(data));
    footEl.textContent = "Times are in " + zoneName() + ". " +
      (data ? "Updated " + hm(new Date(data.now * 1000)) +
        (hm(new Date(drawnNow * 1000)) !== hm(new Date(data.now * 1000)) ? " (charts drawn " + hm(new Date(drawnNow * 1000)) + ")" : "") +
        ", refreshes every minute while this tab is open. " : "") +
      "Reporting means a sample arrived; simetric cannot tell off from asleep.";
    document.title = (route.name != null ? route.name + " · " : "") + "simetric";
    if (fk) {
      var again = document.querySelector('[data-fk="' + fk.replace(/"/g, '\\"') + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    document.documentElement.scrollTop = scroll;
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
      data = j; drawnNow = j.now; fullAt = Date.now(); failure = null;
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
      data.now = j.now; failure = null;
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
    var prevRange = range, prevName = route.name;
    parseHash();
    if (prevName !== route.name) { cursor = null; document.documentElement.scrollTop = 0; }
    if (prevRange !== range) { failure = null; load(); }
    render();
  }

  var rt = 0;
  window.addEventListener("resize", function () {
    if (route.name == null || window.innerWidth === width) return;
    width = window.innerWidth;
    clearTimeout(rt);
    rt = setTimeout(render, 120);
  });
  window.addEventListener("hashchange", onHash);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
  setInterval(function () { if (!document.hidden) refresh(); }, 60000);

  width = window.innerWidth;
  parseHash();
  render();
  load();
})();
