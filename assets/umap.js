/* Shared parts of the site's UMAP viewers (atlas_viewer.js, profiles_viewer.js). No libraries.

   SiteUmap.Panels draws one canvas per embedding straight into pixel data, so
   tens of thousands of cells redraw in a few milliseconds, and finds the cell
   nearest the pointer through a 10px bucket grid. The caller decides colour and
   draw order: draw(paint, bg) calls paint(dot, panel), and paint calls
   dot(i, rgb, alpha) for each cell it wants drawn, in the order it wants them.

   Cell data: {xy: Uint16Array of x,y pairs scaled 0-65535 to each panel's
   bounds, panels: [{title, start, end, x0, x1, y0, y1}]}. Data files are .js,
   not .json, because browsers block fetch() from file://. */
window.SiteUmap = (function () {
  "use strict";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function fmtInt(v) { return Number(v).toLocaleString("en-US"); }
  function hex(h) {
    h = String(h).trim().replace("#", "");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function css(rgb) { return "rgb(" + rgb.map(Math.round).join(",") + ")"; }
  function ramp(stops, t) {
    t = Math.max(0, Math.min(1, t)) * (stops.length - 1);
    var i = Math.min(Math.floor(t), stops.length - 2), f = t - i, a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  function lum(rgb) {
    var c = rgb.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function gradient(stops) {
    return "linear-gradient(to right," + stops.map(function (s, i) {
      return css(s) + " " + (100 * i / (stops.length - 1)) + "%";
    }).join(",") + ")";
  }
  function cssColor(node, name) { return hex(getComputedStyle(node).getPropertyValue(name)); }
  function cssList(node, name) { return getComputedStyle(node).getPropertyValue(name).split(",").map(hex); }
  function onSchemeChange(fn) {
    if (!window.matchMedia) return;
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", fn); else if (mq.addListener) mq.addListener(fn);
  }

  // ── loading ───────────────────────────────────────────────────────────
  // Data files carry the build time (from <html data-build>, written by build_site.py),
  // so a rebuilt site never shows data a browser cached from an earlier build.
  var loading = {}, BUILD = document.documentElement.getAttribute("data-build") || "";
  function load(src) {
    if (!loading[src]) {
      loading[src] = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = BUILD ? src + "?v=" + BUILD : src;
        s.onload = resolve;
        s.onerror = function () { delete loading[src]; reject(new Error("Could not load " + src)); };
        document.head.appendChild(s);
      });
    }
    return loading[src];
  }
  function bytes(b64) {
    var bin = atob(b64), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  // ── tooltip ───────────────────────────────────────────────────────────
  // lines: [[rgb or null, text, bold]]
  function Tip(node) {
    return {
      show: function (lines, x, y) {
        node.textContent = "";
        lines.forEach(function (l) {
          var row = el("div", l[2] ? "av-tip-head" : null);
          if (l[0]) { var sw = el("span", "av-sw"); sw.style.background = css(l[0]); row.appendChild(sw); }
          row.appendChild(document.createTextNode(l[1]));
          node.appendChild(row);
        });
        node.hidden = false;
        var tw = node.offsetWidth, th = node.offsetHeight, left = x + 14, top = y + 14;
        if (left + tw > window.innerWidth - 8) left = x - tw - 14;
        if (top + th > window.innerHeight - 8) top = y - th - 14;
        node.style.left = Math.max(8, left) + "px";
        node.style.top = Math.max(8, top) + "px";
      },
      hide: function () { node.hidden = true; },
    };
  }

  // ── legend pieces ─────────────────────────────────────────────────────
  // A colour bar with tick labels under it; mark (0-1) draws a line on the bar.
  function colorBar(label, stops, ticks, mark, markTitle) {
    var wrap = el("div", "av-scale");
    wrap.appendChild(el("span", "av-scale-label", label));
    var col = el("div", "av-bar-col"), bar = el("div", "av-bar");
    bar.style.background = gradient(stops);
    if (mark != null) {
      var m = el("span", "av-gate");
      m.style.left = (100 * mark) + "%";
      if (markTitle) m.title = markTitle;
      bar.appendChild(m);
    }
    var tk = el("div", "av-ticks");
    ticks.forEach(function (t) { tk.appendChild(el("span", null, t)); });
    col.appendChild(bar);
    col.appendChild(tk);
    wrap.appendChild(col);
    return wrap;
  }
  function chip(rgb, text, pressed, onClick) {
    var b = el("button", "av-chip");
    b.type = "button";
    b.setAttribute("aria-pressed", pressed ? "true" : "false");
    var sw = el("span", "av-sw");
    sw.style.background = css(rgb);
    b.appendChild(sw);
    b.appendChild(document.createTextNode(text));
    if (onClick) b.addEventListener("click", onClick); else b.disabled = true;
    return b;
  }
  function swatch(rgb) {
    var sw = el("span", "av-sw");
    sw.style.background = css(rgb);
    return sw;
  }

  // ── UMAP panels ───────────────────────────────────────────────────────
  // opts: tip (a Tip), describe(i, panel) -> tooltip lines, pickable(i) -> bool
  // (cells hover can land on), ariaLabel(panel) -> string, onResize().
  var CELL = 10;
  function Panels(container, opts) {
    var self = { list: [], d: null, paint: null, bg: [255, 255, 255] };
    var lastW = 0, raf = 0;

    self.build = function (d) {
      self.d = d;
      container.textContent = "";
      self.list = d.panels.map(function (p) {
        var box = el("div", "av-panel");
        if (p.title) box.appendChild(el("h3", null, p.title + " · " + fmtInt(p.end - p.start) + " cells"));
        var wrap = el("div", "av-canvas-wrap"), canvas = el("canvas"), ring = el("div", "av-ring");
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", opts.ariaLabel ? opts.ariaLabel(p) : "UMAP");
        ring.hidden = true;
        wrap.appendChild(canvas);
        wrap.appendChild(ring);
        box.appendChild(wrap);
        container.appendChild(box);
        var ps = { p: p, wrap: wrap, canvas: canvas, ring: ring };
        canvas.addEventListener("pointermove", function (e) { hover(ps, e); });
        canvas.addEventListener("pointerdown", function (e) { hover(ps, e); });
        canvas.addEventListener("pointerleave", function () { ring.hidden = true; opts.tip.hide(); });
        return ps;
      });
      self.layout();
    };

    self.layout = function () {
      var dpr = window.devicePixelRatio || 1;
      lastW = container.clientWidth;
      self.list.forEach(function (ps) {
        var p = ps.p, dx = p.x1 - p.x0 || 1, dy = p.y1 - p.y0 || 1;
        var w = ps.wrap.clientWidth || 300;
        var h = Math.min(560, Math.round(w * Math.max(0.62, Math.min(1.0, dy / dx))));
        var pad = 6, sc = Math.min((w - 2 * pad) / dx, (h - 2 * pad) / dy);
        ps.w = w; ps.h = h; ps.dpr = dpr;
        ps.ox = (w - dx * sc) / 2;
        ps.oy = (h - dy * sc) / 2;
        ps.hd = dy * sc;
        ps.kx = dx * sc / 65535;
        ps.ky = dy * sc / 65535;
        ps.canvas.width = Math.round(w * dpr);
        ps.canvas.height = Math.round(h * dpr);
        ps.canvas.style.height = h + "px";
        buildGrid(ps);
      });
    };

    function px(ps, i) { return ps.ox + self.d.xy[2 * i] * ps.kx; }
    function py(ps, i) { return ps.oy + ps.hd - self.d.xy[2 * i + 1] * ps.ky; }

    function buildGrid(ps) {
      var p = ps.p, cols = Math.ceil(ps.w / CELL) + 1, rows = Math.ceil(ps.h / CELL) + 1;
      var head = new Int32Array(cols * rows).fill(-1), next = new Int32Array(p.end - p.start);
      for (var i = p.start; i < p.end; i++) {
        var c = Math.floor(px(ps, i) / CELL) + cols * Math.floor(py(ps, i) / CELL);
        next[i - p.start] = head[c];
        head[c] = i;
      }
      ps.grid = { cols: cols, rows: rows, head: head, next: next };
    }

    function drawOne(ps) {
      var d = self.d, p = ps.p, W = ps.canvas.width, H = ps.canvas.height, dpr = ps.dpr;
      var ctx = ps.canvas.getContext("2d"), img = ctx.createImageData(W, H), buf = img.data;
      var bg = self.bg, i;
      for (i = 0; i < buf.length; i += 4) { buf[i] = bg[0]; buf[i + 1] = bg[1]; buf[i + 2] = bg[2]; buf[i + 3] = 255; }
      var n = p.end - p.start;
      var size = Math.max(2, Math.round((n > 40000 ? 1.6 : n > 15000 ? 2 : 2.6) * dpr));
      var half = size / 2, ox = ps.ox * dpr, oy = (ps.oy + ps.hd) * dpr, kx = ps.kx * dpr, ky = ps.ky * dpr;
      function dot(i, rgb, a) {
        var x0 = Math.round(ox + d.xy[2 * i] * kx - half), y0 = Math.round(oy - d.xy[2 * i + 1] * ky - half);
        for (var y = y0; y < y0 + size; y++) {
          if (y < 0 || y >= H) continue;
          var o = (y * W + x0) * 4;
          for (var x = x0; x < x0 + size; x++, o += 4) {
            if (x < 0 || x >= W) continue;
            buf[o] += (rgb[0] - buf[o]) * a;
            buf[o + 1] += (rgb[1] - buf[o + 1]) * a;
            buf[o + 2] += (rgb[2] - buf[o + 2]) * a;
          }
        }
      }
      self.paint(dot, p);
      ctx.putImageData(img, 0, 0);
    }

    self.draw = function (paint, bg) {
      self.paint = paint;
      self.bg = bg;
      self.list.forEach(drawOne);
    };
    self.redraw = function () { if (self.paint) self.list.forEach(drawOne); };

    function hover(ps, e) {
      var r = ps.canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      var G = ps.grid, cx = Math.floor(mx / CELL), cy = Math.floor(my / CELL), best = -1, bestD = 64;
      for (var yy = cy - 1; yy <= cy + 1; yy++) {
        if (yy < 0 || yy >= G.rows) continue;
        for (var xx = cx - 1; xx <= cx + 1; xx++) {
          if (xx < 0 || xx >= G.cols) continue;
          for (var i = G.head[xx + G.cols * yy]; i !== -1; i = G.next[i - ps.p.start]) {
            if (opts.pickable && !opts.pickable(i)) continue;
            var ddx = px(ps, i) - mx, ddy = py(ps, i) - my, dd = ddx * ddx + ddy * ddy;
            if (dd < bestD) { bestD = dd; best = i; }
          }
        }
      }
      if (best < 0) { ps.ring.hidden = true; opts.tip.hide(); return; }
      ps.ring.hidden = false;
      ps.ring.style.left = px(ps, best) + "px";
      ps.ring.style.top = py(ps, best) + "px";
      opts.tip.show(opts.describe(best, ps.p), e.clientX, e.clientY);
    }

    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (opts.onResize) opts.onResize();
        var w = container.clientWidth;
        if (!self.d || w === lastW) return;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(function () { self.layout(); self.redraw(); });
      }).observe(container);
    }
    return self;
  }

  return {
    el: el, fmtInt: fmtInt, hex: hex, css: css, ramp: ramp, lum: lum, gradient: gradient,
    cssColor: cssColor, cssList: cssList, onSchemeChange: onSchemeChange, load: load, bytes: bytes,
    Tip: Tip, colorBar: colorBar, chip: chip, swatch: swatch, Panels: Panels,
  };
})();
