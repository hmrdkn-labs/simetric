// Draws the scene (scene.js) as five one-bit pictures: every machine is modelled here in boxes and
// panels with real surfaces, lit by one lamp that a pointer or a finger can carry, and turned into
// dots with an ordered matrix. A machine that stops loses its dots, away from where it was pressed;
// a silent one leaves only the outline of where it stands.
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

  // ---- the models. A panel returns PLAIN where the surface is bare and takes the light, or the
  // tone of a detail on it: near 0 an opening, 1 a lamp or a label. ----
  var PLAIN = -1;
  // A small picture (a phone's) takes coarser detail, so that its few dots stay orderly.
  var small = false;
  function bare() { return PLAIN; }
  // The three faces of a box that can be seen: top, right side, front.
  function box(x, y, z, w, h, d, front, side, top) {
    return [
      { o: [x, y + h, z + d], a: [w, 0, 0], b: [0, 0, -d], n: [0, 1, 0], f: top || bare },
      { o: [x + w, y + h, z], a: [0, 0, d], b: [0, -h, 0], n: [1, 0, 0], f: side || bare },
      { o: [x, y + h, z], a: [w, 0, 0], b: [0, -h, 0], n: [0, 0, -1], f: front || bare }
    ];
  }
  function slits(u0, v0, u1, v1, n) {
    return function (u, v) {
      return inside(u, v, u0, v0, u1, v1) && ((v - v0) / (v1 - v0) * n) % 1 < 0.5 ? 0.06 : PLAIN;
    };
  }
  var MODELS = {
    // a tower server
    "db-1": { w: 26, d: 30, solid: [[0, 0, 0, 26, 56, 30]], faces: function () {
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
          return ((v - 0.48) * 56) % period < period / 2 ? 0 : PLAIN;
        }
        return PLAIN;
      }, slits(0.3, 0.62, 0.85, 0.9, 4));
    } },
    // a small box
    "edge": { w: 38, d: 30, solid: [[0, 0, 0, 38, 17, 30]], faces: function () {
      return box(0, 0, 0, 38, 17, 30, function (u, v) {
        if (inside(u, v, 0.1, 0.35, 0.21, 0.7) || inside(u, v, 0.27, 0.35, 0.38, 0.7)) return 0;
        if (inside(u, v, 0.46, 0.46, 0.64, 0.66)) return 0;
        if (inside(u, v, 0.78, 0.38, 0.89, 0.62)) return 1;
        return PLAIN;
      }, slits(0.15, 0.3, 0.85, 0.75, 3), function (u, v) {
        var r = Math.hypot((u - 0.5) * 38, (v - 0.5) * 30);
        if (r > 8 && r < 10) return 0.4;
        return PLAIN;
      });
    } },
    // a laptop: a thin base with keys, and the lid standing up behind it
    "laptop": { w: 44, d: 28, solid: [[0, 0, 0, 44, 3, 28], [0, 3, 28, 44, 33, 33]], faces: function (name) {
      var faces = box(0, 0, 0, 44, 3, 28, function (u) { return u > 0.4 && u < 0.6 ? 0 : PLAIN; }, null, function (u, v) {
        if (inside(u, v, 0.08, 0.1, 0.92, 0.6)) return small ? 0 : ((v - 0.1) * 28) % 4 < 2 && ((u - 0.08) * 44) % 4 < 3 ? 0 : 1;
        if (inside(u, v, 0.34, 0.68, 0.66, 0.92)) return 0.6;
        return PLAIN;
      });
      // the screen shows this laptop's CPU over the last four hours
      var chart = [];
      for (var i = 0; i < 12; i++) chart.push(scene.cpu(name, -(11 - i) * 20) / 100);
      faces.push({ o: [0, 33, 33], a: [44, 0, 0], b: [0, -30, -5], n: [0, 0.16, -0.99], f: function (u, v) {
        if (!inside(u, v, 0.07, 0.09, 0.93, 0.88)) return PLAIN;
        var x = Math.min(10.999, Math.max(0, (u - 0.07) / 0.86 * 11)), at = x | 0;
        var h = 0.82 - (chart[at] + (chart[at + 1] - chart[at]) * (x - at)) * 1.2;
        if (Math.abs(v - h) < (small ? 0.06 : 0.035)) return 1;
        return v > h && !small ? 0.1 : 0;
      } });
      return faces;
    } },
    // a two-disk NAS
    "nas": { w: 34, d: 28, solid: [[0, 0, 0, 34, 36, 28]], faces: function () {
      return box(0, 0, 0, 34, 36, 28, function (u, v) {
        var bay = inside(u, v, 0.08, 0.08, 0.47, 0.76) ? 0.08 : inside(u, v, 0.53, 0.08, 0.92, 0.76) ? 0.53 : -1;
        if (bay >= 0) {
          var bu = (u - bay) / 0.39, bv = (v - 0.08) / 0.68;
          if (bu < 0.1 || bu > 0.88 || bv < 0.05 || bv > 0.94) return 0;
          if (inside(bu, bv, 0.3, 0.64, 0.7, 0.84)) return 0;
          return PLAIN;
        }
        if (inside(u, v, 0.12, 0.83, 0.2, 0.91) || inside(u, v, 0.27, 0.83, 0.35, 0.91)) return 1;
        if (inside(u, v, 0.68, 0.84, 0.88, 0.9)) return 0;
        return PLAIN;
      }, slits(0.2, 0.18, 0.82, 0.6, 5));
    } },
    // a 2U rack server
    "web-1": { w: 56, d: 28, solid: [[0, 0, 0, 56, 17, 28]], faces: function () {
      return box(0, 0, 0, 56, 17, 28, function (u, v) {
        if (u < 0.07 || u > 0.93) return inside(u < 0.5 ? u : 1 - u, v, 0.02, 0.22, 0.05, 0.78) ? 0 : 0.9;
        if (inside(u, v, 0.1, 0.14, 0.7, 0.86)) {
          var b = ((u - 0.1) / 0.6 * 4) % 1;
          if (b < 0.12 || b > 0.9) return 0;
          return v > 0.56 && v < 0.72 && b > 0.28 && b < 0.74 ? 0 : PLAIN;
        }
        if (inside(u, v, 0.74, 0.2, 0.83, 0.8)) return ((v * 17) | 0) % 2 ? 0 : 0.75;
        if (inside(u, v, 0.85, 0.22, 0.9, 0.42)) return 1;
        return PLAIN;
      }, slits(0.3, 0.25, 0.8, 0.75, 3));
    } }
  };

  // ---- from a model to dots. Built once per size; the light is added when painting. ----
  function build(cell) {
    var cols = cell.cols, rows = cell.rows, s = cell.s, m = MODELS[cell.name];
    var floor = rows - (cell.wide ? 10 : 5);
    var ox = Math.round((cols - (m.w + m.d * KX) * s) / 2);
    var n = cols * rows, id = new Uint8Array(n), tone = new Float32Array(n), at = new Float32Array(n * 3);
    function px(p) { return [ox + (p[0] + p[2] * KX) * s, floor - 2 - (p[1] + p[2] * KY) * s]; }
    small = s < 1;
    var faces = m.faces(cell.name);
    faces.forEach(function (f, i) {
      var o = f.o, a = f.a, b = f.b;
      var O = px(o), A = px([o[0] + a[0], o[1] + a[1], o[2] + a[2]]), B = px([o[0] + b[0], o[1] + b[1], o[2] + b[2]]);
      var ax = A[0] - O[0], ay = A[1] - O[1], bx = B[0] - O[0], by = B[1] - O[1], det = ax * by - ay * bx;
      var x0 = Math.max(0, Math.floor(O[0] + Math.min(0, ax) + Math.min(0, bx))), x1 = Math.min(cols, Math.ceil(O[0] + Math.max(0, ax) + Math.max(0, bx)));
      var y0 = Math.max(0, Math.floor(O[1] + Math.min(0, ay) + Math.min(0, by))), y1 = Math.min(rows, Math.ceil(O[1] + Math.max(0, ay) + Math.max(0, by)));
      for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
        var dx = x + 0.5 - O[0], dy = y + 0.5 - O[1], u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        var k = y * cols + x;
        id[k] = i + 1;
        tone[k] = f.f(u, v);
        for (var c = 0; c < 3; c++) at[k * 3 + c] = o[c] + a[c] * u + b[c] * v;
      }
    });

    var back = Math.round(floor - 2 - (m.d + 5) * KY * s);
    var body = [], ground = [], x, y;
    for (y = 0; y < rows; y++) for (x = 0; x < cols; x++) {
      var k = y * cols + x, me = id[k];
      if (me) {
        var edge = x === 0 || y === 0 || !id[k - 1] || !id[k + 1] || !id[k - cols] || !id[k + cols] ||
          (id[k + 1] && id[k + 1] < me) || (id[k + cols] && id[k + cols] < me) || id[k - 1] > 0 && id[k - 1] < me;
        // the lit screen of the laptop makes its own light
        var glows = me === 4 && tone[k] !== PLAIN;
        var normal = faces[me - 1].n;
        // dot: place, rank, is it outline, detail, glows, normal
        body.push({ k: k, t: threshold(x, y), r: rank(x, y), edge: !!edge, detail: tone[k], glows: glows, n: normal,
          x: at[k * 3], y: at[k * 3 + 1], z: at[k * 3 + 2] });
      } else if (y >= back && y < floor) {
        // where this dot lies on the ground; it fades out before the picture's side edges
        var z = (floor - 2 - (y + 0.5)) / (s * KY);
        ground.push({ k: k, t: threshold(x, y), x: (x + 0.5 - ox) / s - z * KX, z: z, col: x, fade: Math.min(1, Math.min(x, cols - 1 - x) / 9) });
      }
    }
    // The trace: the outline of the footprint, every other dot.
    var trace = [];
    var foot = [[0, 0], [m.w, 0], [m.w, m.d], [0, m.d]].map(function (p) { return px([p[0], 0, p[1]]); });
    foot.forEach(function (P, i) {
      var Q = foot[(i + 1) % 4], len = Math.max(Math.abs(Q[0] - P[0]), Math.abs(Q[1] - P[1]));
      for (var t2 = 0; t2 < len; t2 += 2) {
        var x = Math.floor(P[0] + (Q[0] - P[0]) * t2 / len), y = Math.floor(P[1] + (Q[1] - P[1]) * t2 / len);
        if (x >= 0 && x < cols && y >= 0 && y < rows) trace.push(y * cols + x);
      }
    });
    cell.ox = ox;
    cell.floor = floor;
    cell.back = back;
    cell.body = body;
    cell.floorDots = ground;
    cell.trace = trace;
    cell.solid = m.solid;
  }

  // Does the way from a point on the ground towards the light go through a box?
  function blocked(solid, x, z, dx, dy, dz) {
    for (var i = 0; i < solid.length; i++) {
      var b = solid[i];
      var a = (b[0] - x) / dx, c = (b[3] - x) / dx, near = Math.min(a, c), far = Math.max(a, c);
      a = b[1] / dy; c = b[4] / dy; near = Math.max(near, Math.min(a, c)); far = Math.min(far, Math.max(a, c));
      a = (b[2] - z) / dz; c = (b[5] - z) / dz; near = Math.max(near, Math.min(a, c)); far = Math.min(far, Math.max(a, c));
      if (far > Math.max(near, 0)) return true;
    }
    return false;
  }

  // ---- the light. At home it stands far off, up and to the right, the same for every machine. A
  // hand carries it to a point before the bench. ----
  var LZ = -40; // how far before the machines the lamp is held
  var HOME = 80; // at home: this far to the right
  var held = null; // the lamp's place in the bench, in CSS pixels, while a hand has put it somewhere
  var sway = HOME; // the home light's side, which moves once after the entrance

  // Where the lamp stands as one machine sees it.
  function lampFor(c) {
    if (!held) return null;
    var lx = (held.x - c.at.x) / c.dot, ly = (held.y - c.at.y) / c.dot;
    return { x: (lx - c.ox) / c.s - LZ * KX, y: Math.min(110, Math.max(4, (c.floor - 2 - ly) / c.s - LZ * KY)) };
  }

  function shade(c, shown, coming) {
    // a machine casts as much shadow as there is of it
    var there = coming === null ? shown : Math.min(shown, coming);
    var i, L = lampFor(c), dark = c.dark, body = c.body, data = c.data;
    var ink = colour.ink, paper = colour.paper, lo = small ? 0.34 : 0.3, hi = dark && !c.wide ? 0.78 : 0.95;
    // the ground, its shadow and the pool of light
    var floorDots = c.floorDots;
    for (i = 0; i < floorDots.length; i++) {
      var g = floorDots[i];
      var dx = L ? 90 * Math.tanh((L.x - g.x) / 70) : sway, dy = (L ? L.y : 90) + 30, dz = -55;
      var shadow = blocked(c.solid, g.x, g.z, dx || 0.01, dy, dz);
      var away = L ? Math.hypot(L.x - g.x, g.z) / 90 : 0, glow = 1 / (1 + away * away);
      var on;
      shadow = shadow && rank(g.k, 3) < there;
      if (dark) on = !shadow && (L ? 0.3 * glow : c.wide ? 0.09 : 0) * g.fade > g.t;
      else on = shadow ? (c.wide ? 0.66 : 0.6) * g.fade > threshold(g.col, g.k / c.cols | 0) : (L ? 0.16 * (1 - glow) : 0) * g.fade > g.t;
      if (on) dot(data, g.k, ink);
    }
    for (i = 0; i < body.length; i++) {
      var p = body[i];
      if (coming !== null ? 1 - p.r > coming : p.r >= shown) continue;
      var v = p.detail;
      if (!p.edge && !p.glows) {
        var lx = L ? 90 * Math.tanh((L.x - p.x) / 70) : sway;
        var ly = Math.max(14, (L ? L.y : 90) - 0.4 * p.y) + 30, lz = -55 - p.z;
        var lambert = Math.max(0, p.n[0] * lx + p.n[1] * ly + p.n[2] * lz) / Math.sqrt(lx * lx + ly * ly + lz * lz);
        var near = 1;
        if (L) { var d = Math.hypot(L.x - p.x, L.y - p.y) / 110; near = 0.72 + 0.52 / (1 + d * d); }
        // never all ink or all paper, wherever the lamp is
        var lit = Math.min(hi, Math.max(lo, ((L ? 0.18 : 0.28) + 1.1 * lambert) * near));
        if (v === PLAIN) v = lit;
        else if (v < 0.3) v = 0.14 * lit;
        else if (v > 0.9) v = Math.min(1, lit + 0.3);
        else v *= 0.35 + 0.75 * lit;
      }
      // paper dots are part of the picture too: they cover what is behind the machine
      dot(data, p.k, (p.edge ? true : dark ? v > p.t : v < p.t) ? ink : paper);
    }
  }
  // ---- the page ----
  var root = document.documentElement;
  var signature = document.getElementById("signature");
  var bench = document.getElementById("bench");
  var lamp = document.getElementById("lamp");
  var play = document.getElementById("play");
  var hint = document.getElementById("hint");
  var line = document.getElementById("sentence");
  var spoken = document.getElementById("spoken");
  var skip = document.getElementById("skip");
  var reduced = matchMedia("(prefers-reduced-motion: reduce)");
  var scheme = matchMedia("(prefers-color-scheme: dark)");
  var narrow = matchMedia("(max-width: 599px)"); // small drawings
  var stacked = matchMedia("(max-width: 899px)"); // two rows of machines
  var colour = {}, pressed = null, particles = [], frame = 0, entering = 0, nudging = 0, nudged = false, seen = true;

  var cells = Array.from(document.querySelectorAll("#machines li"), function (li) {
    var name = li.dataset.machine, b = document.createElement("button");
    b.type = "button";
    b.append.apply(b, Array.from(li.childNodes));
    li.append(b);
    var canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    b.querySelector(".art").append(canvas);
    var cell = {
      name: name, li: li, button: b, canvas: canvas, ctx: canvas.getContext("2d"), keep: 0, coming: 0, at: { x: 0, y: 0 },
      state: li.querySelector(".state"), share: li.querySelector(".share b")
    };
    b.addEventListener("click", function (e) {
      pressed = cell;
      // the dots leave, or come, from where it was pressed; a key presses the middle
      var r = canvas.getBoundingClientRect();
      order(cell, e.detail ? (e.clientX - r.left) / cell.dot : cell.cols / 2, e.detail ? (e.clientY - r.top) / cell.dot : cell.floor * 0.7);
      scene.press(name);
    });
    return cell;
  });

  // Ranks a machine's dots by how near they are to a point: the nearest leave first.
  function order(c, x, y) {
    c.from = { x: x, y: y };
    c.body.map(function (p) {
      return { p: p, far: Math.hypot(p.k % c.cols - x, (p.k / c.cols | 0) - y) + 7 * rank(p.k, 7) };
    }).sort(function (a, b) { return a.far - b.far; }).forEach(function (o, i, all) { o.p.r = 1 - (i + 0.5) / all.length; });
  }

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
      c.data = c.image.data;
      c.wide = !narrow.matches;
      c.dark = scheme.matches;
      total += c.cols;
    });
    // the bench face is brighter towards the light: one row when wide, rows of three and two when not
    var left = 0;
    cells.forEach(function (c, i) {
      if (stacked.matches && i === 3) left = 0;
      c.left = left;
      c.total = stacked.matches ? c.cols * (i < 3 ? 3 : 2) : total;
      left += c.cols;
      build(c);
    });
    particles = [];
    held = null;
    place();
  }
  // Where each picture lies in the bench. Read when a hand arrives, not on every frame.
  function place() {
    var b = bench.getBoundingClientRect();
    cells.forEach(function (c) {
      var r = c.canvas.getBoundingClientRect();
      c.at = { x: r.left - b.left, y: r.top - b.top };
      c.dot = r.width / c.cols || 3;
    });
    return b;
  }

  // How much of a machine's picture is there: all of it while it sends, less with every minute
  // without a sample, none once it is silent.
  function wanted(name) {
    return scene.arrived(name, scene.now()) ? 1 : Math.max(0, 1 - (scene.silentFor(name) + 1) / 17);
  }

  function dot(d, k, rgbv) {
    var i = k * 4;
    d[i] = rgbv[0]; d[i + 1] = rgbv[1]; d[i + 2] = rgbv[2]; d[i + 3] = 255;
  }
  function paint(c, now) {
    var i, x, y, data = c.data, cols = c.cols;
    var shown = c.keep * (entering ? Math.min(1, (now - entering) / 700) : 1);
    var coming = c.coming && now - c.coming < 320 ? (now - c.coming) / 320 : null;
    if (coming === null) c.coming = 0;
    data.fill(0);
    // the bench: its back edge, its front edge and the face below
    var L = lampFor(c);
    for (x = 0; x < cols; x++) {
      if (x % 2 === 0) dot(data, c.back * cols + x, colour.ink);
      dot(data, c.floor * cols + x, colour.ink);
      var light = 0.3 + 0.62 * (L ? 1 / (1 + Math.pow((L.x * c.s + c.ox - x) / 90, 2)) : (c.left + x) / c.total);
      for (y = c.floor + 1; y < c.floor + (c.wide ? 5 : 3); y++) {
        var t = threshold(x + c.left, y);
        if (c.dark ? light * 0.7 > t : light < t) dot(data, y * cols + x, colour.ink);
      }
    }
    shade(c, shown, coming);
    if (!scene.arrived(c.name, scene.now())) {
      var state = scene.state(c.name);
      var mark = state === "silent" ? colour.red : state === "late" ? colour.amber : colour.ink;
      for (i = 0; i < c.trace.length; i++) dot(data, c.trace[i], mark);
    }
    particles.forEach(function (p) {
      if (p.cell !== c) return;
      var age = (now - p.born) / 1000, px = Math.round(p.x + p.vx * age), py = Math.round(p.y + p.vy * age);
      if (age >= 0 && px >= 0 && px < cols && py >= 0 && py < c.rows) dot(data, py * cols + px, colour.ink);
    });
    c.ctx.putImageData(c.image, 0, 0);
  }

  function drawLamp() {
    var at = held || { x: bench.clientWidth - (stacked.matches ? 12 : 18) - (HOME - sway) / (2 * HOME) * bench.clientWidth * 0.4, y: (stacked.matches ? 12 : 20) + 56 * Math.sqrt((HOME - sway) / (2 * HOME)) }; // the nudge goes round under the words
    lamp.style.transform = "translate(" + at.x + "px," + at.y + "px)";
  }
  function paintAll(now) {
    cells.forEach(function (c) { paint(c, now); });
    drawLamp();
  }

  // One loop, and only while something changes: dots in the air or arriving, the one nudge, or a
  // hand that has just moved the lamp.
  function request() { if (!frame) frame = requestAnimationFrame(tick); }
  function tick(now) {
    frame = 0;
    particles = particles.filter(function (p) { return now - p.born < p.life; });
    if (entering && now - entering >= 700) {
      entering = 0;
      if (!nudged) { nudged = true; nudging = now; }
    }
    if (nudging) {
      var t = Math.min(1, (now - nudging) / 900), out = Math.sin(Math.PI * t);
      sway = HOME - 2 * HOME * out * out;
      if (t === 1) { nudging = 0; sway = HOME; }
    }
    paintAll(now);
    if (particles.length || entering || nudging || cells.some(function (c) { return c.coming; })) request();
  }
  function still() {
    cancelAnimationFrame(frame);
    frame = 0;
    entering = 0;
    nudging = 0;
    sway = HOME;
    particles = [];
    cells.forEach(function (c) { c.coming = 0; });
    paintAll(0);
  }
  function moving() { return seen && !document.hidden && !reduced.matches; }

  function leave(c, from, to, now) {
    for (var i = 0; i < c.body.length; i++) {
      var p = c.body[i];
      // one dot in three of those that go is seen going
      if (p.r >= from || p.r < to || i % 3) continue;
      var x = p.k % c.cols, y = p.k / c.cols | 0, o = c.from || { x: c.cols / 2, y: c.floor * 0.7 };
      var dx = x - o.x, dy = y - o.y, far = Math.hypot(dx, dy) || 1, speed = 26 + 48 * rank(x, y + 3);
      particles.push({
        cell: c, x: x, y: y, born: now, life: 200 + 260 * rank(y, x),
        vx: dx / far * speed, vy: dy / far * speed - 8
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
      // dots leave over the fast minutes; a machine that starts again gathers from the press
      if (to < c.keep && moving()) leave(c, c.keep, to, now);
      if (to > c.keep) {
        particles = particles.filter(function (p) { return p.cell !== c; });
        if (moving()) c.coming = now;
      }
      if (to < 1) c.coming = 0;
      c.keep = to;
    });
    if (!moving()) still();
    else request();
  }

  function rebuild() { measure(); still(); }

  // ---- the hand ----
  // What has been done once is no longer asked for.
  function done(what) { play.classList.add(what); }
  function carry(x, y) {
    if (reduced.matches) return;
    var b = place();
    held = { x: Math.min(b.width, Math.max(0, x - b.left)), y: Math.min(b.height, Math.max(-24, y - b.top)) };
    nudged = true;
    nudging = 0;
    sway = HOME;
    done("moved");
    request();
  }
  function home() {
    if (!held) return;
    held = null;
    if (moving()) request(); else still();
  }
  var down = null, dragged = false;
  bench.addEventListener("pointerdown", function (e) { down = { x: e.clientX, y: e.clientY, id: e.pointerId }; dragged = false; });
  bench.addEventListener("pointermove", function (e) {
    var touch = e.pointerType === "touch";
    if (down && down.id === e.pointerId && !dragged) {
      var dx = Math.abs(e.clientX - down.x), dy = Math.abs(e.clientY - down.y);
      // a finger takes the lamp when it moves sideways; up and down stays the page's
      dragged = touch ? dx > 8 && dx > dy : e.buttons > 0 && dx + dy > 6;
    }
    // a finger holds the lamp above itself, where it can be seen
    if (!touch) carry(e.clientX, e.clientY);
    else if (dragged) carry(e.clientX, e.clientY - 48);
  });
  function lift() { down = null; }
  addEventListener("pointerup", lift);
  addEventListener("pointercancel", lift);
  // carrying the lamp is not a press
  bench.addEventListener("click", function (e) {
    if (dragged && e.detail) { e.stopPropagation(); e.preventDefault(); }
    dragged = false;
  }, true);
  addEventListener("keydown", function (e) { if (e.key === "Escape") home(); });

  skip.addEventListener("click", scene.skip);
  // A screen reader hears what was pressed and then the sentence, and the sentence once time stops.
  scene.on(function (what) {
    if (what === "press") {
      done("pressed");
      hint.hidden = false;
      nudged = true;
      nudging = 0;
      sway = HOME;
    }
    draw();
    var focused = document.activeElement === skip;
    skip.hidden = !scene.running();
    // a Skip that goes away hands the focus to the machine pressed last
    if (focused && skip.hidden) pressed.button.focus();
    var said = what === "press" ? pressed.name + (scene.arrived(pressed.name, scene.now()) ? " started. " : " stopped. ") : "";
    if (said || !scene.running()) spoken.textContent = said + scene.sentence().text;
  });

  // the lamp, in the same dots
  var sun = lamp.getContext("2d");
  function drawSun() {
    sun.clearRect(0, 0, 11, 11);
    sun.fillStyle = getComputedStyle(root).getPropertyValue("--ink");
    for (var y = 0; y < 11; y++) for (var x = 0; x < 11; x++) {
      var dx = x - 5, dy = y - 5, far = Math.hypot(dx, dy);
      if (far < 2.7 || far > 3.9 && (dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy))) sun.fillRect(x, y, 1, 1);
    }
  }
  drawSun();
  measure();
  words();
  cells.forEach(function (c) { c.keep = wanted(c.name); });
  if (moving()) {
    entering = performance.now();
    paintAll(entering);
    request();
  } else still();

  new IntersectionObserver(function (e) {
    seen = e[e.length - 1].isIntersecting;
    if (!seen && frame) still();
  }).observe(signature);
  document.addEventListener("visibilitychange", function () { if (document.hidden && frame) still(); });
  reduced.addEventListener("change", function () { held = null; still(); });
  scheme.addEventListener("change", function () { drawSun(); rebuild(); });
  narrow.addEventListener("change", rebuild);
  stacked.addEventListener("change", rebuild);
  // a phone's toolbars change the height while scrolling; only a new width moves the bench
  var wide = innerWidth;
  addEventListener("resize", function () {
    if (innerWidth === wide) return;
    wide = innerWidth;
    if (held) home(); else drawLamp();
  });
})();
