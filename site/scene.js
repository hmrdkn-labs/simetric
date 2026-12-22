// The made-up scene on the landing page: five machines, one of them silent. It holds the facts and
// the words; the page draws them. The states and the sentence are the product's own (page/page.js).
// Times are whole minutes; 0 is when the page opened.
(function () {
  "use strict";
  var DAY = 1440;
  var reduced = matchMedia("(prefers-reduced-motion: reduce)");
  // gaps: [first minute with no sample, first minute with one again]; null = still silent.
  var machines = [
    { name: "db-1", kind: "server", cpu: 22, gaps: [] },
    { name: "edge", kind: "server", cpu: 14, gaps: [] },
    { name: "laptop", kind: "laptop", cpu: 26, gaps: [[-900, -480]] },
    { name: "nas", kind: "nas", cpu: 8, gaps: [[-194, null]] },
    { name: "web-1", kind: "server", cpu: 31, gaps: [] }
  ];
  var now = 0, timer = 0, listeners = [];

  function find(name) { return machines.filter(function (m) { return m.name === name; })[0]; }
  function open(m) { var g = m.gaps[m.gaps.length - 1]; return g && g[1] === null ? g : null; }
  function silentFor(name) { var g = open(find(name)); return g ? now - g[0] : 0; }
  function state(name) { var s = silentFor(name); return s < 3 ? "reporting" : s <= 15 ? "late" : "silent"; }
  function dur(m) {
    m = Math.max(1, m);
    if (m < 120) return m + "\u00a0min";
    return Math.floor(m / 60) + "\u00a0h" + (m % 60 ? " " + (m % 60) + "\u00a0min" : "");
  }
  function sentence() {
    var bad = machines.filter(function (m) { return state(m.name) !== "reporting"; });
    if (!bad.length) return { level: "ok", text: "All " + machines.length + " machines reporting" };
    var level = bad.some(function (m) { return state(m.name) === "silent"; }) ? "bad" : "warn";
    if (bad.length === 1) return { level: level, text: bad[0].name + " has not reported for " + dur(silentFor(bad[0].name)) };
    return { level: level, text: bad.length + " machines are not reporting: " + bad.map(function (m) { return m.name + " for " + dur(silentFor(m.name)); }).join(", ") };
  }
  // Did a sample arrive in that minute? (minute <= now)
  function arrived(name, minute) {
    return !find(name).gaps.some(function (g) { return minute >= g[0] && (g[1] === null || minute < g[1]); });
  }
  // CPU percent in that minute, 0 to 100, the same on every load.
  function cpu(name, minute) {
    var m = find(name), i = machines.indexOf(m) + 1;
    var h = Math.imul((minute + 5000) ^ (i * 7919), 0x9e3779b1); h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
    var noise = (h >>> 0) / 4294967296;
    var v = m.cpu * (1 + 0.5 * Math.sin((minute + i * 210) * 2 * Math.PI / DAY)) + 10 * (noise - 0.5);
    if (noise > 0.992) v += 45;
    return Math.min(100, Math.max(0, v));
  }
  // Share of the last 24 hours' minutes that had a sample, in percent to one decimal.
  function share(name) {
    var n = 0;
    for (var t = now - DAY + 1; t <= now; t++) if (arrived(name, t)) n++;
    return Math.round(n / DAY * 1000) / 10;
  }
  function tell(what) { listeners.forEach(function (f) { f(what); }); }
  // Time runs only after a press, and only until every stopped machine is silent.
  function pending() { return machines.some(function (m) { return open(m) && now - open(m)[0] <= 15; }); }
  function stop() { clearInterval(timer); timer = 0; }
  function step() { now++; if (!pending()) stop(); tell("minute"); }
  function skip() { if (!timer) return; stop(); while (pending()) now++; tell("minute"); }
  // Stop a machine, or let it send again.
  function press(name) {
    var m = find(name), g = open(m);
    if (g) g[1] = now; else m.gaps.push([now, null]);
    if (!pending()) stop();
    else if (reduced.matches) { stop(); while (pending()) now++; }
    else if (!timer) timer = setInterval(step, 250);
    tell("press");
  }
  window.scene = {
    names: machines.map(function (m) { return m.name; }),
    kind: function (name) { return find(name).kind; },
    now: function () { return now; },
    running: function () { return timer !== 0; },
    state: state, silentFor: silentFor, duration: dur, sentence: sentence, arrived: arrived, cpu: cpu, share: share,
    press: press, skip: skip,
    on: function (f) { listeners.push(f); }
  };
})();
