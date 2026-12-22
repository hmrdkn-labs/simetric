// Draws the scene (scene.js) as five one-bit pictures: every machine is modelled here in boxes and
// panels, lit from the right, and turned into dots with an ordered matrix. A machine that stops
// loses its dots; a silent one leaves only the outline of where it stands.
(function () {
  "use strict";
  var KX = 0.5, KY = 0.4; // how far one step of depth moves right and up
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function threshold(x, y) { return (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16; }
  // A fixed order in which a picture's dots leave.
  function rank(x, y) {
    var h = Math.imul(x * 374761393 + y * 668265263, 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function inside(u, v, u0, v0, u1, v1) { return u >= u0 && u < u1 && v >= v0 && v < v1; }

  // ---- the models. A shade is 0 (unlit) to 1 (full light). ----
  // A small picture (a phone's) takes flat tones, so that its few dots stay orderly.
  var small = false, night = false;
  function top(u) { return small ? 1 : 0.86 + 0.14 * u; }
  function side(u, v) { return small ? night ? 0.75 : 0.85 : 0.74 + 0.16 * u - 0.08 * v; }
  function front(u, v) { return small ? night ? 0.5 : 0.73 : 0.48 + 0.14 * u - 0.1 * v; }
  // The three faces of a box that can be seen: top, right side, front.
  function box(x, y, z, w, h, d, f, s, t) {
    return [
      { o: [x, y + h, z + d], a: [w, 0, 0], b: [0, 0, -d], f: t || top },
      { o: [x + w, y + h, z], a: [0, 0, d], b: [0, -h, 0], f: s || side },
      { o: [x, y + h, z], a: [w, 0, 0], b: [0, -h, 0], f: f || front }
    ];
  }
  function slits(shade, u0, v0, u1, v1, n) {
    return function (u, v) {
      if (inside(u, v, u0, v0, u1, v1) && ((v - v0) / (v1 - v0) * n) % 1 < 0.5) return 0.06;
      return shade(u, v);
    };
  }

  var MODELS = {
    // a tower server
    "db-1": { w: 26, d: 30, faces: function () {
      return box(0, 0, 0, 26, 56, 30, function (u, v) {
        // two drive slots, each a lit panel with a dark opening
        for (var i = 0; i < 2; i++) {
          var y0 = 0.06 + i * 0.12;
          if (inside(u, v, 0.12, y0, 0.88, y0 + 0.09)) return inside(u, v, 0.2, y0 + 0.03, 0.66, y0 + 0.06) ? 0 : 1;
        }
        if (Math.hypot((u - 0.28) * 26, (v - 0.37) * 56) < 3) return 1;
        if (inside(u, v, 0.58, 0.355, 0.84, 0.385)) return 1;
        if (inside(u, v, 0.16, 0.48, 0.84, 0.92)) {
          var period = small ? 6.25 : 4;
          return ((v - 0.48) * 56) % period < period / 2 ? 0 : small ? 1 : 0.75;
        }
        return front(u, v);
      }, slits(side, 0.3, 0.62, 0.85, 0.9, 4));
    } },
    // a small box
    "edge": { w: 38, d: 30, faces: function () {
      return box(0, 0, 0, 38, 17, 30, function (u, v) {
        if (inside(u, v, 0.1, 0.35, 0.21, 0.7) || inside(u, v, 0.27, 0.35, 0.38, 0.7)) return 0;
        if (inside(u, v, 0.46, 0.46, 0.64, 0.66)) return 0;
        if (inside(u, v, 0.78, 0.38, 0.89, 0.62)) return 1;
        return front(u, v);
      }, slits(side, 0.15, 0.3, 0.85, 0.75, 3), function (u, v) {
        var r = Math.hypot((u - 0.5) * 38, (v - 0.5) * 30);
        if (r > 8 && r < 10) return 0.4;
        return top(u);
      });
    } },
    // a laptop: a thin base with keys, and the lid standing up behind it
    "laptop": { w: 44, d: 28, faces: function (name) {
      var faces = box(0, 0, 0, 44, 3, 28, function (u) { return u > 0.4 && u < 0.6 ? 0 : 0.6; }, side, function (u, v) {
        if (inside(u, v, 0.08, 0.1, 0.92, 0.6)) return small ? 0 : ((v - 0.1) * 28) % 4 < 2 && ((u - 0.08) * 44) % 4 < 3 ? 0 : 1;
        if (inside(u, v, 0.34, 0.68, 0.66, 0.92)) return 0.6;
        return 0.95;
      });
      // the screen shows this laptop's CPU over the last four hours
      var chart = [];
      for (var i = 0; i < 12; i++) chart.push(scene.cpu(name, -(11 - i) * 20) / 100);
      faces.push({ o: [0, 33, 33], a: [44, 0, 0], b: [0, -30, -5], f: function (u, v) {
        if (!inside(u, v, 0.07, 0.09, 0.93, 0.88)) return small ? 1 : 0.75;
        var x = Math.min(10.999, Math.max(0, (u - 0.07) / 0.86 * 11)), at = x | 0;
        var h = 0.82 - (chart[at] + (chart[at + 1] - chart[at]) * (x - at)) * 1.2;
        if (Math.abs(v - h) < (small ? 0.06 : 0.035)) return 1;
        return v > h && !small ? 0.1 : 0;
      } });
      return faces;
    } },
    // a two-disk NAS
    "nas": { w: 34, d: 28, faces: function () {
      return box(0, 0, 0, 34, 36, 28, function (u, v) {
        var bay = inside(u, v, 0.08, 0.08, 0.47, 0.76) ? 0.08 : inside(u, v, 0.53, 0.08, 0.92, 0.76) ? 0.53 : -1;
        if (bay >= 0) {
          var bu = (u - bay) / 0.39, bv = (v - 0.08) / 0.68;
          if (bu < 0.1 || bu > 0.88 || bv < 0.05 || bv > 0.94) return 0;
          if (inside(bu, bv, 0.3, 0.64, 0.7, 0.84)) return 0;
          return 0.8 + 0.2 * bu;
        }
        if (inside(u, v, 0.12, 0.83, 0.2, 0.91) || inside(u, v, 0.27, 0.83, 0.35, 0.91)) return 1;
        if (inside(u, v, 0.68, 0.84, 0.88, 0.9)) return 0;
        return front(u, v);
      }, slits(side, 0.2, 0.18, 0.82, 0.6, 5));
    } },
    // a 2U rack server
    "web-1": { w: 56, d: 28, faces: function () {
      return box(0, 0, 0, 56, 17, 28, function (u, v) {
        if (u < 0.07 || u > 0.93) return inside(u < 0.5 ? u : 1 - u, v, 0.02, 0.22, 0.05, 0.78) ? 0 : 0.9;
        if (inside(u, v, 0.1, 0.14, 0.7, 0.86)) {
          var b = ((u - 0.1) / 0.6 * 4) % 1;
          if (b < 0.12 || b > 0.9) return 0;
          return v > 0.56 && v < 0.72 && b > 0.28 && b < 0.74 ? 0 : 0.9;
        }
        if (inside(u, v, 0.74, 0.2, 0.83, 0.8)) return ((v * 17) | 0) % 2 ? 0 : 0.75;
        if (inside(u, v, 0.85, 0.22, 0.9, 0.42)) return 1;
        return front(u, v);
      }, slits(side, 0.3, 0.25, 0.8, 0.75, 3), top);
    } }
  };

  // ---- from a model to dots. A pixel is 0 (paper), 1 (ink) or, under the machine, a trace. ----
  function build(cell) {
    var cols = cell.cols, rows = cell.rows, s = cell.s, dark = cell.dark, m = MODELS[cell.name];
    var floor = rows - (cell.wide ? 10 : 5);
    var ox = Math.round((cols - (m.w + m.d * KX) * s) / 2);
    var n = cols * rows, id = new Uint8Array(n), val = new Float32Array(n);
    function px(p) { return [ox + (p[0] + p[2] * KX) * s, floor - 2 - (p[1] + p[2] * KY) * s]; }
    function plane(o, a, b, shade, put) {
      var O = px(o), A = px([o[0] + a[0], o[1] + a[1], o[2] + a[2]]), B = px([o[0] + b[0], o[1] + b[1], o[2] + b[2]]);
      var ax = A[0] - O[0], ay = A[1] - O[1], bx = B[0] - O[0], by = B[1] - O[1], det = ax * by - ay * bx;
      var x0 = Math.max(0, Math.floor(O[0] + Math.min(0, ax) + Math.min(0, bx))), x1 = Math.min(cols, Math.ceil(O[0] + Math.max(0, ax) + Math.max(0, bx)));
      var y0 = Math.max(0, Math.floor(O[1] + Math.min(0, ay) + Math.min(0, by))), y1 = Math.min(rows, Math.ceil(O[1] + Math.max(0, ay) + Math.max(0, by)));
      for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
        var dx = x + 0.5 - O[0], dy = y + 0.5 - O[1], u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det;
        if (u >= 0 && u < 1 && v >= 0 && v < 1) put(y * cols + x, shade(u, v));
      }
    }
    small = s < 1;
    night = dark;
    var faces = m.faces(cell.name);
    faces.forEach(function (f, i) { plane(f.o, f.a, f.b, f.f, function (k, v) { id[k] = i + 1; val[k] = v; }); });

    // The shadow falls on the ground to the left and back, away from the light.
    var height = 0;
    faces.forEach(function (f) { height = Math.max(height, f.o[1]); });
    var shadow = new Float32Array(n), reach = height * 0.5;
    var pts = [[0, 0], [m.w, 0], [m.w, m.d], [-reach, m.d + reach * 0.25], [-reach, reach * 0.25 + 3]].map(function (p) { return px([p[0], 0, p[1]]); });
    for (var y = 0; y < floor; y++) for (var x = 0; x < cols; x++) {
      var hit = false;
      for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        var P = pts[i], Q = pts[j];
        if ((P[1] > y + 0.5) !== (Q[1] > y + 0.5) && x + 0.5 < (Q[0] - P[0]) * (y + 0.5 - P[1]) / (Q[1] - P[1]) + P[0]) hit = !hit;
      }
      if (hit) shadow[y * cols + x] = small ? 0.75 : 0.35 + 0.5 * Math.min(1, Math.max(0, (pts[0][0] - x) / (reach * s + 4)));
    }

    var body = [], under = [];
    var back = Math.round(floor - 2 - (m.d + 5) * KY * s);
    var ground = new Uint8Array(n);
    for (y = 0; y < rows; y++) for (x = 0; x < cols; x++) {
      var k = y * cols + x, across = (cell.left + x) / cell.total, t = threshold(x + cell.left, y);
      if (y >= back && y < floor) {
        if (dark && !small && !shadow[k] && 0.04 + 0.14 * across > t) ground[k] = 1;
      }
      // the bench: its back edge, its front edge and the face below, brighter towards the light
      if (y === back || y === floor) ground[k] = y === floor || x % 2 === 0 ? 1 : 0;
      if (y > floor && y < floor + (cell.wide ? 5 : 3)) {
        var light = 0.3 + 0.62 * across;
        ground[k] = (dark ? light * 0.7 > t : light < t) ? 1 : 0;
      }
      if (id[k]) {
        var me = id[k];
        var edge = x === 0 || y === 0 || !id[k - 1] || !id[k + 1] || !id[k - cols] || !id[k + cols] ||
          (id[k + 1] && id[k + 1] < me) || (id[k + cols] && id[k + cols] < me) || id[k - 1] > 0 && id[k - 1] < me;
        var on = edge ? true : dark ? val[k] > t : val[k] < t;
        // paper pixels are part of the picture too: they cover the bench behind the machine
        body.push(k, on ? 1 : 0, rank(x, y));
      } else if (shadow[k] && !dark && y >= back && shadow[k] < t) {
        body.push(k, 1, rank(x, y));
      }
    }
    // The trace: the outline of the footprint, every other dot.
    var foot = [[0, 0], [m.w, 0], [m.w, m.d], [0, m.d]].map(function (p) { return px([p[0], 0, p[1]]); });
    foot.forEach(function (P, i) {
      var Q = foot[(i + 1) % 4], len = Math.max(Math.abs(Q[0] - P[0]), Math.abs(Q[1] - P[1]));
      for (var t2 = 0; t2 < len; t2 += 2) {
        var x = Math.floor(P[0] + (Q[0] - P[0]) * t2 / len), y = Math.floor(P[1] + (Q[1] - P[1]) * t2 / len);
        if (x >= 0 && x < cols && y >= 0 && y < rows) under.push(y * cols + x);
      }
    });
    cell.ground = ground;
    cell.body = body;
    cell.trace = under;
  }

  // ---- the page ----
  var root = document.documentElement;
  var signature = document.getElementById("signature");
  var line = document.getElementById("sentence");
  var spoken = document.getElementById("spoken");
  var skip = document.getElementById("skip");
  var reduced = matchMedia("(prefers-reduced-motion: reduce)");
  var scheme = matchMedia("(prefers-color-scheme: dark)");
  var narrow = matchMedia("(max-width: 599px)"); // small drawings
  var stacked = matchMedia("(max-width: 899px)"); // two rows of machines
  var colour = {}, pressed = null, particles = [], frame = 0, entering = 0, seen = true;

  var cells = Array.from(document.querySelectorAll("#machines li"), function (li) {
    var name = li.dataset.machine, b = document.createElement("button");
    b.type = "button";
    b.append.apply(b, Array.from(li.childNodes));
    li.append(b);
    var canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    b.querySelector(".art").append(canvas);
    b.addEventListener("click", function () { pressed = cell; scene.press(name); });
    var cell = {
      name: name, li: li, button: b, canvas: canvas, ctx: canvas.getContext("2d"), keep: 0,
      state: li.querySelector(".state"), share: li.querySelector(".share b")
    };
    return cell;
  });

  function rgb(css, name) {
    var v = parseInt(css.getPropertyValue(name).trim().slice(1), 16);
    return [v >> 16, v >> 8 & 255, v & 255];
  }
  function measure() {
    var css = getComputedStyle(root);
    ["ink", "paper", "green", "amber", "red"].forEach(function (c) { colour[c] = rgb(css, "--" + c); });
    var total = 0;
    cells.forEach(function (c) {
      var s = getComputedStyle(c.li);
      c.cols = +s.getPropertyValue("--c");
      c.rows = +s.getPropertyValue("--r");
      c.s = +s.getPropertyValue("--s");
      c.canvas.width = c.cols;
      c.canvas.height = c.rows;
      c.image = c.ctx.createImageData(c.cols, c.rows);
      c.wide = !narrow.matches;
      c.dark = scheme.matches;
      total += c.cols;
    });
    // the light runs across each bench: one row when wide, rows of three and two when not
    var left = 0;
    cells.forEach(function (c, i) {
      if (stacked.matches && i === 3) left = 0;
      c.left = left;
      c.total = stacked.matches ? c.cols * (i < 3 ? 3 : 2) : total;
      left += c.cols;
      build(c);
    });
    particles = [];
  }

  // How much of a machine's picture is there: all of it while it sends, less with every minute
  // without a sample, none once it is silent.
  function wanted(name) {
    return scene.arrived(name, scene.now()) ? 1 : Math.max(0, 1 - (scene.silentFor(name) + 1) / 17);
  }

  function dot(c, k, rgbv) {
    var d = c.image.data, i = k * 4;
    d[i] = rgbv[0]; d[i + 1] = rgbv[1]; d[i + 2] = rgbv[2]; d[i + 3] = 255;
  }
  function paint(c, now) {
    var i, k, shown = c.keep * (entering ? Math.min(1, (now - entering) / 700) : 1);
    c.image.data.fill(0);
    for (k = 0; k < c.ground.length; k++) if (c.ground[k]) dot(c, k, colour.ink);
    if (!scene.arrived(c.name, scene.now())) {
      var state = scene.state(c.name);
      var mark = state === "silent" ? colour.red : state === "late" ? colour.amber : colour.ink;
      for (i = 0; i < c.trace.length; i++) dot(c, c.trace[i], mark);
    }
    var body = c.body;
    for (i = 0; i < body.length; i += 3) {
      if (body[i + 2] < shown) dot(c, body[i], body[i + 1] ? colour.ink : colour.paper);
    }
    particles.forEach(function (p) {
      if (p.cell !== c) return;
      var age = (now - p.born) / 1000, x = Math.round(p.x + p.vx * age), y = Math.round(p.y + p.vy * age);
      if (age >= 0 && x >= 0 && x < c.cols && y >= 0 && y < c.rows) dot(c, y * c.cols + x, colour.ink);
    });
    c.ctx.putImageData(c.image, 0, 0);
  }
  function paintAll(now) { cells.forEach(function (c) { paint(c, now); }); }

  // The loop runs only while dots are in the air or arriving.
  function tick(now) {
    frame = 0;
    var alive = particles.filter(function (p) { return now - p.born < p.life; });
    var over = entering && now - entering >= 700;
    if (over) entering = 0;
    particles = alive;
    paintAll(now);
    if (alive.length || entering) frame = requestAnimationFrame(tick);
  }
  function still() {
    cancelAnimationFrame(frame);
    frame = 0;
    entering = 0;
    particles = [];
    paintAll(0);
  }
  function moving() { return seen && !document.hidden && !reduced.matches; }

  function leave(c, from, to, now) {
    for (var i = 0; i < c.body.length; i += 3) {
      var r = c.body[i + 2];
      // one dot in three of those that go is seen going
      if (!c.body[i + 1] || r >= from || r < to || (i / 3) % 3) continue;
      var k = c.body[i];
      particles.push({
        cell: c, x: k % c.cols, y: k / c.cols | 0, born: now, life: 180 + 260 * ((r * 97) % 1),
        vx: -12 - 34 * ((r * 31) % 1), vy: -8 - 26 * ((r * 57) % 1)
      });
    }
  }

  // The sentence, with each machine it names marked in the colour of its state.
  function say(s) {
    line.textContent = "";
    s.text.split(new RegExp("(" + scene.names.join("|") + ")")).forEach(function (part) {
      if (scene.names.indexOf(part) < 0) { line.append(part); return; }
      var b = document.createElement("span");
      b.className = "who " + scene.state(part);
      b.textContent = part;
      line.append(b);
    });
    var quiet = scene.names.filter(function (n) { return scene.state(n) !== "reporting"; }).length;
    line.className = "sentence " + s.level + (quiet > 1 ? " many" : "") + (quiet > 3 ? " most" : "");
  }
  function words() {
    say(scene.sentence());
    cells.forEach(function (c) {
      var state = scene.state(c.name);
      c.state.textContent = state;
      c.li.dataset.state = state;
      c.share.textContent = scene.share(c.name) + "%";
    });
  }

  function draw() {
    words();
    var now = performance.now();
    cells.forEach(function (c) {
      var to = wanted(c.name);
      // dots leave over the fast minutes; a machine that starts again is back at once
      if (to < c.keep && moving()) leave(c, c.keep, to, now);
      if (to > c.keep) particles = particles.filter(function (p) { return p.cell !== c; });
      c.keep = to;
    });
    if (!moving()) still();
    else { paintAll(now); if (particles.length && !frame) frame = requestAnimationFrame(tick); }
  }

  function rebuild() { measure(); still(); }

  document.getElementById("hint").hidden = false;
  skip.addEventListener("click", scene.skip);
  // A screen reader hears what was pressed and then the sentence, and the sentence once time stops.
  scene.on(function (what) {
    draw();
    var held = document.activeElement === skip;
    skip.hidden = !scene.running();
    // a Skip that goes away hands the focus to the machine pressed last
    if (held && skip.hidden) pressed.button.focus();
    var said = what === "press" ? pressed.name + (scene.arrived(pressed.name, scene.now()) ? " started. " : " stopped. ") : "";
    if (said || !scene.running()) spoken.textContent = said + scene.sentence().text;
  });
  measure();
  words();
  cells.forEach(function (c) { c.keep = wanted(c.name); });
  if (moving()) {
    entering = performance.now();
    paintAll(entering);
    frame = requestAnimationFrame(tick);
  } else still();

  new IntersectionObserver(function (e) {
    seen = e[e.length - 1].isIntersecting;
    if (!seen && frame) still();
  }).observe(signature);
  document.addEventListener("visibilitychange", function () { if (document.hidden && frame) still(); });
  reduced.addEventListener("change", still);
  scheme.addEventListener("change", rebuild);
  narrow.addEventListener("change", rebuild);
  stacked.addEventListener("change", rebuild);
})();
