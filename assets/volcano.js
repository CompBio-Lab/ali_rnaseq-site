/* Interactive volcano plot for the GzmB response page. Needs umap.js. No libraries.

   Draws from the DE table the page already loads for its gene table
   (window.SITE_DATA.de, written by build_site.py from results/), so it shows the same
   numbers and computes none: the y axis is -log10 of the table's raw p, and the
   colours use its FDR (padj). BH keeps the order of p, so the FDR cut is the dashed
   line at the largest p with FDR < cut, as EnhancedVolcano draws it. Classes,
   cutoffs, colours and labelled genes follow 02_de_analysis/plot_volcano.R, the static
   version: genes without an FDR (removed by independent filtering) are not drawn, the
   x axis is the unshrunk log2 fold change, and the x range is set by the significant
   genes. A gene beyond that range is drawn at the edge as a triangle; its tooltip
   gives the true value. Hover a point for its values; click it to find the gene in
   the table below. */
(function () {
  "use strict";

  var root = document.getElementById("volcano");
  var D = window.SITE_DATA && window.SITE_DATA.de;
  if (!root || !D || !window.SiteUmap) return;
  var U = window.SiteUmap, el = U.el;
  var META = JSON.parse(root.dataset.meta);
  var plotEl = root.querySelector(".vo-plot"), legendEl = root.querySelector(".vo-legend");
  var tip = U.Tip(root.querySelector(".av-tip"));
  var SVGNS = "http://www.w3.org/2000/svg";
  var NAMES = ["Not significant", "|log2 FC| > " + META.lfc + " only", "FDR < " + META.padj + " only",
               "FDR < " + META.padj + " and |log2 FC| > " + META.lfc];

  // ── data ──────────────────────────────────────────────────────────────
  var col = {};
  D.columns.forEach(function (c, i) { col[c.label] = i; });
  var genes = [];
  D.rows.forEach(function (r) {
    var padj = r[col["FDR"]], p = r[col["p"]];   // the DE table's padj, labelled FDR on the site
    if (padj == null || p == null || !(p > 0)) return;
    var lfc = r[col["log2 FC"]], sig = padj < META.padj, big = Math.abs(lfc) > META.lfc;
    genes.push({
      g: r[col["Gene"]], lfc: lfc, lfcS: r[col["log2 FC (shrunk)"]], stat: r[col["Wald stat"]],
      p: p, padj: padj, mean: r[col["Mean count"]], y: -Math.log10(p),
      cls: sig && big ? 3 : sig ? 2 : big ? 1 : 0,
    });
  });
  genes.sort(function (a, b) { return a.cls - b.cls; });   // significant genes drawn last, on top
  var sig = genes.filter(function (d) { return d.cls >= 2; });
  // the FDR cut on the p axis: the largest p among the significant genes
  var pLine = Math.max.apply(null, sig.map(function (d) { return d.p; }));
  var xmax = Math.ceil(Math.max.apply(null, sig.map(function (d) { return Math.abs(d.lfc); })) * 10) / 10 + 0.4;
  var xr = xmax * 1.1, ymax = Math.max.apply(null, genes.map(function (d) { return d.y; })) * 1.08;

  // labels: the genes named in the text, then the strongest by p (plot_volcano.R)
  var annotated = sig.filter(function (d) { return d.g.indexOf("ENSG") !== 0; });
  var byP = annotated.slice().sort(function (a, b) { return a.p - b.p; });
  var labelled = annotated.filter(function (d) { return META.named.indexOf(d.g) !== -1; });
  byP.slice(0, META.topN).forEach(function (d) { if (labelled.indexOf(d) === -1) labelled.push(d); });

  // ── geometry ──────────────────────────────────────────────────────────
  var M = { l: 54, r: 12, t: 12, b: 44 }, G = null, colors = null;
  function readColors() {
    colors = ["--vo-ns", "--vo-fc", "--vo-p", "--vo-both"].map(function (n) { return U.cssColor(root, n); });
  }
  function ticks(lo, hi, n) {
    var step = Math.pow(10, Math.floor(Math.log10((hi - lo) / n))), err = (hi - lo) / n / step;
    step *= err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
    var out = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
    return out;
  }
  function fmtP(p) { return p < 0.001 ? p.toExponential(1) : p.toFixed(3); }
  function fmtF(v) { return (v < 0 ? "−" : v > 0 ? "+" : "") + Math.abs(v).toFixed(2); }

  function layout() {
    var W = plotEl.clientWidth || 600, H = Math.max(300, Math.min(560, Math.round(W * 0.72)));
    var pw = W - M.l - M.r, ph = H - M.t - M.b, y0 = -0.03 * ymax;
    G = {
      W: W, H: H,
      x: function (v) { return M.l + (Math.max(-xr, Math.min(xr, v)) + xr) / (2 * xr) * pw; },
      y: function (v) { return M.t + ph - (v - y0) / (ymax - y0) * ph; },
      pw: pw, ph: ph, y0: y0,
    };
    genes.forEach(function (d) {
      d.out = Math.abs(d.lfc) > xr;
      d.px = G.x(d.lfc) - (d.out ? (d.lfc > 0 ? 6 : -6) : 0);   // keep its triangle inside the frame
      d.py = G.y(d.y);
    });
    var CELL = 10, cols = Math.ceil(W / CELL) + 1, rows = Math.ceil(H / CELL) + 1;
    G.cell = CELL; G.cols = cols; G.rows = rows; G.bucket = {};
    genes.forEach(function (d, i) {
      var k = Math.floor(d.px / CELL) + cols * Math.floor(d.py / CELL);
      (G.bucket[k] = G.bucket[k] || []).push(i);
    });
  }

  // ── drawing ───────────────────────────────────────────────────────────
  var canvas = el("canvas"), svg = document.createElementNS(SVGNS, "svg"), ring = el("div", "av-ring");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Volcano plot of " + genes.length + " genes; the table below lists the same values.");
  ring.hidden = true;
  plotEl.appendChild(canvas);
  plotEl.appendChild(svg);
  plotEl.appendChild(ring);

  function S(tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    svg.appendChild(e);
    return e;
  }

  function draw() {
    var dpr = window.devicePixelRatio || 1, W = G.W, H = G.H;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath(); ctx.rect(M.l, M.t, G.pw, G.ph); ctx.clip();
    genes.forEach(function (d) {
      var c = colors[d.cls], r = d.cls >= 2 ? 3.4 : 1.7;
      ctx.globalAlpha = d.cls >= 2 ? 0.85 : d.cls === 1 ? 0.8 : 0.55;
      ctx.fillStyle = U.css(c);
      ctx.beginPath();
      if (d.out) {            // beyond the x range: a triangle pointing off the edge
        var s = d.lfc > 0 ? 1 : -1;
        ctx.moveTo(d.px + s * 5, d.py); ctx.lineTo(d.px - s * 3, d.py - 5); ctx.lineTo(d.px - s * 3, d.py + 5);
      } else {
        ctx.arc(d.px, d.py, r, 0, 2 * Math.PI);
      }
      ctx.fill();
    });
    ctx.restore();

    // axes, cut-off lines and labels in SVG on top
    svg.setAttribute("width", W); svg.setAttribute("height", H); svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.textContent = "";
    var x0 = M.l, x1 = M.l + G.pw, yb = M.t + G.ph;
    [-META.lfc, META.lfc].forEach(function (v) {
      S("line", { x1: G.x(v), x2: G.x(v), y1: M.t, y2: yb, "class": "vo-cut" });
    });
    var yc = G.y(-Math.log10(pLine));
    S("line", { x1: x0, x2: x1, y1: yc, y2: yc, "class": "vo-cut" });
    S("line", { x1: x0, x2: x1, y1: yb, y2: yb, "class": "vo-axis" });
    S("line", { x1: x0, x2: x0, y1: M.t, y2: yb, "class": "vo-axis" });
    ticks(-xmax, xmax, 4).forEach(function (v) {
      S("line", { x1: G.x(v), x2: G.x(v), y1: yb, y2: yb + 4, "class": "vo-axis" });
      S("text", { x: G.x(v), y: yb + 16, "class": "vo-tick", "text-anchor": "middle" }, v === 0 ? "0" : fmtF(v).replace("+", "").replace(".00", ""));
    });
    ticks(0, ymax, 5).forEach(function (v) {
      S("line", { x1: x0 - 4, x2: x0, y1: G.y(v), y2: G.y(v), "class": "vo-axis" });
      S("text", { x: x0 - 7, y: G.y(v) + 4, "class": "vo-tick", "text-anchor": "end" }, String(v));
    });
    S("text", { x: x0 + G.pw / 2, y: H - 6, "class": "vo-title", "text-anchor": "middle" }, "log2 fold change (GzmB / control)");
    S("text", { x: 0, y: 0, "class": "vo-title", "text-anchor": "middle",
                transform: "translate(13," + (M.t + G.ph / 2) + ") rotate(-90)" }, "−log10 p");
    placeLabels();
  }

  // labels in boxes, placed beside their point and moved so they do not overlap
  var measure = document.createElement("canvas").getContext("2d");
  function placeLabels() {
    measure.font = "italic 12px " + getComputedStyle(root).fontFamily;
    var boxes = [], placed = [];
    labelled.slice().sort(function (a, b) { return a.py - b.py; }).forEach(function (d) {
      var w = measure.measureText(d.g).width + 10, h = 18, best = null;
      var cands = [[10, -h - 4], [-w - 10, -h - 4], [10, 6], [-w - 10, 6], [10, -h / 2], [-w - 10, -h / 2]];
      for (var shift = 0; shift < 12 && !best; shift++) {
        for (var c = 0; c < cands.length && !best; c++) {
          var bx = d.px + cands[c][0], by = d.py + cands[c][1] - shift * 9 * (cands[c][1] < 0 ? 1 : -1);
          if (bx < M.l + 2 || bx + w > M.l + G.pw - 2 || by < M.t + 2 || by + h > M.t + G.ph - 2) continue;
          var hit = boxes.some(function (b) { return bx < b[0] + b[2] + 3 && bx + w + 3 > b[0] && by < b[1] + b[3] + 3 && by + h + 3 > b[1]; });
          if (!hit) best = [bx, by];
        }
      }
      if (!best) return;
      boxes.push([best[0], best[1], w, h]);
      placed.push([d, best[0], best[1], w, h]);
    });
    placed.forEach(function (p) {
      var d = p[0], bx = p[1], by = p[2], w = p[3], h = p[4];
      var ex = Math.max(bx, Math.min(d.px, bx + w)), ey = Math.max(by, Math.min(d.py, by + h));
      S("line", { x1: d.px, y1: d.py, x2: ex, y2: ey, "class": "vo-leader" });
      S("rect", { x: bx, y: by, width: w, height: h, rx: 3, "class": "vo-label-box" });
      S("text", { x: bx + 5, y: by + 13, "class": "vo-label" }, d.g);
    });
  }

  function legend() {
    legendEl.textContent = "";
    var n = [0, 0, 0, 0];
    genes.forEach(function (d) { n[d.cls]++; });
    NAMES.forEach(function (name, c) {
      var k = el("span", "av-zero-key");
      k.appendChild(U.swatch(colors[c]));
      k.appendChild(document.createTextNode(name + " (" + n[c].toLocaleString("en-US") + ")"));
      legendEl.appendChild(k);
    });
  }

  // ── hover and click ───────────────────────────────────────────────────
  function nearest(e) {
    var r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    var cx = Math.floor(mx / G.cell), cy = Math.floor(my / G.cell), best = null, bestD = 100;   // within 10 px
    for (var yy = cy - 1; yy <= cy + 1; yy++) {
      for (var xx = cx - 1; xx <= cx + 1; xx++) {
        (G.bucket[xx + G.cols * yy] || []).forEach(function (i) {
          var d = genes[i], dd = (d.px - mx) * (d.px - mx) + (d.py - my) * (d.py - my);
          // a significant point wins over a nearby grey one, so the hits are easy to reach
          if (d.cls >= 2) dd *= 0.5;
          if (dd < bestD) { bestD = dd; best = d; }
        });
      }
    }
    return best;
  }
  function hover(e) {
    var d = nearest(e);
    if (!d) { ring.hidden = true; tip.hide(); canvas.style.cursor = "default"; return; }
    canvas.style.cursor = "pointer";
    ring.hidden = false;
    ring.style.left = d.px + "px";
    ring.style.top = d.py + "px";
    tip.show([
      [colors[d.cls], d.g, true],
      [null, "log2 FC " + fmtF(d.lfc) + "  (shrunk " + fmtF(d.lfcS) + ")" + (d.out ? ", beyond the axis" : ""), false],
      [null, "Wald stat " + fmtF(d.stat), false],
      [null, "FDR " + fmtP(d.padj) + "  (p " + fmtP(d.p) + ")", false],
      [null, "mean count " + Math.round(d.mean).toLocaleString("en-US"), false],
      [null, "Click to find it in the table below", false],
    ], e.clientX, e.clientY);
  }
  canvas.addEventListener("pointermove", hover);
  canvas.addEventListener("pointerdown", hover);
  canvas.addEventListener("pointerleave", function () { ring.hidden = true; tip.hide(); });
  canvas.addEventListener("click", function (e) {
    var d = nearest(e), table = document.querySelector('.data-table[data-key="de"]');
    var search = table && table.querySelector('input[type="search"]');
    if (!d || !search) return;
    search.value = d.g;
    search.dispatchEvent(new Event("input"));
    table.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // ── start, resize, colour scheme ──────────────────────────────────────
  function render() { layout(); draw(); }
  readColors();
  render();
  legend();
  var lastW = plotEl.clientWidth;
  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      if (plotEl.clientWidth === lastW) return;
      lastW = plotEl.clientWidth;
      render();
    }).observe(plotEl);
  }
  U.onSchemeChange(function () { readColors(); draw(); legend(); });
})();
