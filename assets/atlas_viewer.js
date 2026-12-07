/* Interactive BALF atlas viewer (atlas.html). Needs umap.js. No libraries.

   Data files:
     data/atlas/<GSE>.js          ATLAS.d[GSE]  = {n, cellTypes, cellTypeLabels, cellTypeColors,
                                    conditions, conditionColors, conditionOrder, panels, xy, ct, cond}
     data/atlas/<GSE>__<GENE>.js  ATLAS.g["GSE/GENE"] = {gene, scale, idx, val, groups}
   xy: uint16 pairs scaled to each panel's bounds. ct, cond: uint8 indices into the
   sorted category lists. idx, val: the cells with nonzero expression and
   round(log-norm * scale). groups: [cell type, condition, cells, cells above the
   gate]. Binary fields are little-endian base64.

   The heatmap shows the counts in `groups` as they are; the page does not compute
   them from the per-cell values, which are rounded for drawing. */
(function () {
  "use strict";

  var root = document.getElementById("atlas-viewer");
  if (!root || !window.SiteUmap) return;
  var U = window.SiteUmap, el = U.el, fmtInt = U.fmtInt, css = U.css;

  var META = JSON.parse(root.dataset.meta);
  var A = (window.ATLAS = window.ATLAS || { d: {}, g: {} });
  var st = { ds: META.datasets[0].id, gene: META.geneGroups[0].genes[0].id, color: "gene", sel: null };
  var cache = { d: {}, g: {} };
  var cur = null, theme = null, token = 0;

  function q(s) { return root.querySelector(s); }
  var tabsEl = q(".av-tabs"), geneEl = q(".av-gene"), segEl = q(".av-seg");
  var summaryEl = q(".av-summary"), legendEl = q(".av-legend");
  var heatTitle = q(".av-heat-title"), heatGrid = q(".av-heat-grid"), heatLegend = q(".av-heat-legend");
  var heatScroll = q(".av-heat-scroll");
  var tip = U.Tip(q(".av-tip"));
  var hint = el("p", "av-legend-note av-scroll-hint", "Scroll sideways for more conditions →");
  hint.hidden = true;
  heatScroll.parentNode.insertBefore(hint, heatScroll);
  function updateHint() { hint.hidden = heatScroll.scrollWidth <= heatScroll.clientWidth + 1; }

  function readTheme() {
    theme = {
      bg: U.cssColor(root, "--av-plot-bg"), zero: U.cssColor(root, "--av-zero"),
      faint: U.cssColor(root, "--av-faint"), ramp: U.cssList(root, "--av-ramp"),
      heat: U.cssList(root, "--av-heat-ramp"), q: U.cssList(root, "--av-q"),
      cond: U.cssList(root, "--av-cond"),
    };
    Object.keys(cache.d).forEach(function (k) { tintConditions(cache.d[k]); });
  }
  // condition colours come from the --av-cond palette (light and dark steps), by slot
  function tintConditions(d) {
    d.condRGB = d.condSlots.map(function (s) { return theme.cond[s % theme.cond.length]; });
  }

  function selFn(d) {
    var s = st.sel;
    if (!s) return null;
    return function (i) {
      return (s.ct == null || d.ct[i] === s.ct) && (s.cond == null || d.cond[i] === s.cond);
    };
  }

  var panels = U.Panels(q(".av-panels"), {
    tip: tip,
    onResize: updateHint,
    pickable: function (i) { var f = cur && selFn(cur.d); return !f || f(i); },
    ariaLabel: function (p) {
      return "UMAP of " + (p.title || cur.meta.label) + ". Hover or tap a point for its cell type, condition and expression.";
    },
    describe: function (i, p) {
      var d = cur.d, g = cur.g, v = g.kind === "state" ? 0 : g.expr[i] / g.scale;
      var lines = [
        [d.ctRGB[d.ct[i]], d.cellTypeLabels[d.ct[i]], true],
        [d.condRGB[d.cond[i]], d.conditions[d.cond[i]], false],
        g.kind === "state" ? [theme.q[g.state[i]], g.states[g.state[i]], false]
          : [null, g.gene + " " + (v > 0 ? v.toFixed(2) + " log-norm" + (v > META.thresh ? " (+)" : "") : "not detected"), false],
      ];
      if (p.title) lines.push([null, p.title, false]);
      return lines;
    },
  });

  // ── loading ───────────────────────────────────────────────────────────
  function getDataset(id) {
    if (cache.d[id]) return Promise.resolve(cache.d[id]);
    return U.load("data/atlas/" + id + ".js").then(function () {
      var r = A.d[id], d = {};
      Object.keys(r).forEach(function (k) { d[k] = r[k]; });
      d.xy = new Uint16Array(U.bytes(r.xy).buffer);
      d.ct = U.bytes(r.ct);
      d.cond = U.bytes(r.cond);
      d.ctRGB = r.cellTypeColors.map(U.hex);
      d.condSlots = r.conditionSlots;
      tintConditions(d);
      delete A.d[id];
      return (cache.d[id] = d);
    });
  }
  function getGene(id, gene, n) {
    var key = id + "/" + gene;
    if (cache.g[key]) return Promise.resolve(cache.g[key]);
    return U.load("data/atlas/" + id + "__" + gene + ".js").then(function () {
      var r = A.g[key], k;
      if (r.kind === "state") {
        // GZMB/PRF1 state per cell (0 GZMB- PRF1-, 1 GZMB- PRF1+, 2 GZMB+ PRF1-, 3 GZMB+ PRF1+);
        // draw order puts GZMB+ PRF1- cells, the ones the view is about, on top
        var s = U.bytes(r.state), rank = [0, 1, 3, 2], at = [0, 0, 0, 0, 0], ord = new Uint32Array(s.length);
        for (k = 0; k < s.length; k++) at[rank[s[k]] + 1]++;
        for (k = 1; k < 5; k++) at[k] += at[k - 1];
        for (k = 0; k < s.length; k++) ord[at[rank[s[k]]]++] = k;
        delete A.g[key];
        return (cache.g[key] = { gene: r.gene, kind: "state", states: r.states, state: s, order: ord, groups: r.groups });
      }
      var idx = new Uint32Array(U.bytes(r.idx).buffer), val = U.bytes(r.val);
      var expr = new Uint8Array(n);
      for (k = 0; k < idx.length; k++) expr[idx[k]] = val[k];
      // draw order: expressing cells by ascending value, so the highest land on top
      var start = new Uint32Array(257), order = new Uint32Array(idx.length);
      for (k = 0; k < val.length; k++) start[val[k] + 1]++;
      for (k = 1; k < 257; k++) start[k] += start[k - 1];
      for (k = 0; k < idx.length; k++) order[start[val[k]]++] = idx[k];
      delete A.g[key];
      return (cache.g[key] = { gene: r.gene, scale: r.scale, expr: expr, order: order, groups: r.groups });
    });
  }

  // ── controls ──────────────────────────────────────────────────────────
  META.datasets.forEach(function (m, i) {
    var b = el("button");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", i === 0 ? "true" : "false");
    b.dataset.ds = m.id;
    b.appendChild(document.createTextNode(m.id));
    b.appendChild(el("span", null, m.label));
    b.addEventListener("click", function () {
      if (st.ds === m.id) return;
      st.ds = m.id;
      st.sel = null;
      update();
    });
    tabsEl.appendChild(b);
  });
  // gene menu: groups from META.geneGroups; genes a dataset's matrix lacks are disabled
  var groupOf = {}, nameOf = {}, noteEl = q(".av-gene-note");
  META.geneGroups.forEach(function (grp) {
    var og = el("optgroup");
    og.label = grp.label;
    grp.genes.forEach(function (g) {
      var o = el("option", null, g.label);
      o.value = g.id;
      o.dataset.label = g.label;
      og.appendChild(o);
      groupOf[g.id] = grp.label;
      nameOf[g.id] = g.label.split(" · ")[0];
    });
    geneEl.appendChild(og);
  });
  function syncGenes() {
    var avail = META.available[st.ds] || [], missing = null;
    Array.prototype.forEach.call(geneEl.querySelectorAll("option"), function (o) {
      var ok = avail.indexOf(o.value) !== -1;
      o.disabled = !ok;
      o.textContent = o.dataset.label + (ok ? "" : " (not in this dataset)");
    });
    if (avail.indexOf(st.gene) === -1) { missing = st.gene; st.gene = avail[0]; }
    geneEl.value = st.gene;
    noteEl.textContent = (missing ? nameOf[missing] + " is not in this dataset's matrix, so the viewer shows " + nameOf[st.gene] + ". " : "") +
      (st.gene === META.geneGroups[0].genes[0].id ? "" : nameOf[st.gene] + ": " + groupOf[st.gene] + ".");
  }
  geneEl.addEventListener("change", function () { st.gene = geneEl.value; update(); });
  segEl.addEventListener("click", function (e) {
    var b = e.target.closest("[data-color]");
    if (!b) return;
    st.color = b.dataset.color;
    Array.prototype.forEach.call(segEl.children, function (o) {
      o.setAttribute("aria-pressed", o === b ? "true" : "false");
    });
    if (cur) { draw(); renderLegend(); }
  });

  function setSel(sel) {
    var s = st.sel;
    if (sel && s && sel.ct === s.ct && sel.cond === s.cond) sel = null;   // second click clears
    st.sel = sel;
    draw();
    renderLegend();
    renderHeat();
    renderSummary();
  }

  // ── main update ───────────────────────────────────────────────────────
  function update() {
    var my = ++token;
    syncGenes();
    Array.prototype.forEach.call(tabsEl.children, function (b) {
      b.setAttribute("aria-selected", b.dataset.ds === st.ds ? "true" : "false");
    });
    root.classList.add("av-loading");
    summaryEl.textContent = "Loading " + st.ds + "…";
    getDataset(st.ds).then(function (d) {
      return getGene(st.ds, st.gene, d.n).then(function (g) { return [d, g]; });
    }).then(function (dg) {
      if (my !== token) return;
      root.classList.remove("av-loading");
      var fresh = !cur || cur.d !== dg[0];
      cur = { d: dg[0], g: dg[1], meta: META.datasets.filter(function (m) { return m.id === st.ds; })[0] };
      cur.counts = groupCounts(cur.d, cur.g);
      if (fresh) panels.build(cur.d);
      draw();
      renderLegend();
      renderHeat();
      renderSummary();
    }).catch(function (e) {
      if (my !== token) return;
      root.classList.remove("av-loading");
      summaryEl.textContent = e.message;
    });
  }

  // pos = the cells the heatmap counts: above the gate for a gene, GZMB+ PRF1- for the state view
  function groupCounts(d, g) {
    var nC = d.conditions.length, n = new Int32Array(d.cellTypes.length * nC), pos = new Int32Array(n.length), q = null;
    if (g.kind === "state") {
      q = [0, 1, 2, 3].map(function () { return new Int32Array(n.length); });
      g.groups.forEach(function (r) {   // [cell type, condition, cells, then one count per state]
        var j = r[0] * nC + r[1];
        n[j] = r[2];
        for (var s = 0; s < 4; s++) q[s][j] = r[3 + s];
        pos[j] = r[5];
      });
    } else {
      g.groups.forEach(function (r) { n[r[0] * nC + r[1]] = r[2]; pos[r[0] * nC + r[1]] = r[3]; });
    }
    return { n: n, pos: pos, nC: nC, q: q };
  }
  function isState() { return cur.g.kind === "state"; }
  function posLabel() { return isState() ? "GZMB+ PRF1−" : cur.g.gene + "+"; }
  function selCounts() {
    var c = cur.counts, s = st.sel, n = 0, pos = 0;
    for (var ct = 0; ct < cur.d.cellTypes.length; ct++) {
      for (var k = 0; k < c.nC; k++) {
        if (s && ((s.ct != null && s.ct !== ct) || (s.cond != null && s.cond !== k))) continue;
        n += c.n[ct * c.nC + k];
        pos += c.pos[ct * c.nC + k];
      }
    }
    return { n: n, pos: pos };
  }

  // ── UMAP ──────────────────────────────────────────────────────────────
  function draw() {
    var d = cur.d, g = cur.g, sel = selFn(d);
    panels.draw(function (dot, p) {
      var i, k;
      if (sel) for (i = p.start; i < p.end; i++) if (!sel(i)) dot(i, theme.faint, 0.5);
      if (st.color === "gene" && g.kind === "state") {
        for (k = 0; k < g.order.length; k++) {
          i = g.order[k];
          if (i < p.start || i >= p.end || (sel && !sel(i))) continue;
          dot(i, theme.q[g.state[i]], g.state[i] === 0 ? 0.55 : 0.9);
        }
      } else if (st.color === "gene") {
        var lut = [];
        for (k = 0; k < 256; k++) lut.push(U.ramp(theme.ramp, (k / g.scale) / META.vmax));
        for (i = p.start; i < p.end; i++) if (g.expr[i] === 0 && (!sel || sel(i))) dot(i, theme.zero, 0.6);
        for (k = 0; k < g.order.length; k++) {
          i = g.order[k];
          if (i < p.start || i >= p.end || (sel && !sel(i))) continue;
          dot(i, lut[g.expr[i]], 0.9);
        }
      } else {
        var pal = st.color === "ct" ? d.ctRGB : d.condRGB, cat = st.color === "ct" ? d.ct : d.cond;
        for (i = p.start; i < p.end; i++) if (!sel || sel(i)) dot(i, pal[cat[i]], 0.75);
      }
    }, theme.bg);
  }

  // ── summary line ──────────────────────────────────────────────────────
  function renderSummary() {
    var d = cur.d, all = selCounts(), s = st.sel, lab = posLabel();
    summaryEl.textContent = "";
    if (!s) {
      summaryEl.appendChild(el("strong", null, cur.meta.label));
      summaryEl.appendChild(document.createTextNode(
        " · " + fmtInt(all.n) + " cells · " + fmtInt(all.pos) + " " + lab + " (" +
        (100 * all.pos / all.n).toFixed(1) + " %)"));
      return;
    }
    var parts = [];
    if (s.ct != null) parts.push(d.cellTypeLabels[s.ct]);
    if (s.cond != null) parts.push(d.conditions[s.cond]);
    summaryEl.appendChild(document.createTextNode("Selected: "));
    summaryEl.appendChild(el("strong", null, parts.join(" · ")));
    summaryEl.appendChild(document.createTextNode(
      " · " + fmtInt(all.n) + " cells · " + fmtInt(all.pos) + " " + lab + " (" +
      (all.n ? (100 * all.pos / all.n).toFixed(1) : "0.0") + " %) "));
    var clear = el("button", "av-clear", "Clear selection");
    clear.type = "button";
    clear.addEventListener("click", function () { setSel(null); });
    summaryEl.appendChild(clear);
  }

  // ── legend under the UMAP ─────────────────────────────────────────────
  function renderLegend() {
    var d = cur.d;
    legendEl.textContent = "";
    if (st.color === "gene" && isState()) {
      var key = el("div", "av-scale");
      cur.g.states.forEach(function (name, s) {
        var k = el("span", "av-zero-key");
        k.appendChild(U.swatch(theme.q[s]));
        k.appendChild(document.createTextNode(name));
        key.appendChild(k);
      });
      legendEl.appendChild(key);
      legendEl.appendChild(el("p", "av-legend-note", "Each gene counts as + above log-norm " + META.thresh +
        ". GZMB+ PRF1− cells are drawn on top."));
      return;
    }
    if (st.color === "gene") {
      var ticks = [];
      for (var t = 0; t <= META.vmax; t++) ticks.push(t === META.vmax ? t + "+" : String(t));
      var bar = U.colorBar(cur.g.gene + ", log-normalised", theme.ramp, ticks,
        META.thresh / META.vmax, "Gate: log-norm > " + META.thresh);
      var zero = el("span", "av-zero-key");
      zero.appendChild(U.swatch(theme.zero));
      zero.appendChild(document.createTextNode("not detected"));
      bar.appendChild(zero);
      legendEl.appendChild(bar);
      legendEl.appendChild(el("p", "av-legend-note",
        "The mark on the bar is the gate (log-norm > " + META.thresh + ") used for the heatmap."));
      return;
    }
    var isCt = st.color === "ct";
    var hr = isCt ? heatRows() : null;
    var idxs = isCt ? hr.rows.concat(hr.dropped) : d.conditionOrder;
    idxs.forEach(function (i) {
      var on = st.sel && (isCt ? st.sel.ct === i && st.sel.cond == null : st.sel.cond === i && st.sel.ct == null);
      legendEl.appendChild(U.chip(isCt ? d.ctRGB[i] : d.condRGB[i], isCt ? d.cellTypeLabels[i] : d.conditions[i], on,
        function () { setSel(isCt ? { ct: i, cond: null } : { ct: null, cond: i }); }));
    });
  }

  // ── heatmap ───────────────────────────────────────────────────────────
  function heatRows() {
    var d = cur.d, c = cur.counts, minN = META.minCells, rows = [], dropped = [];
    for (var ct = 0; ct < d.cellTypes.length; ct++) {
      var sum = 0, m = 0;
      for (var k = 0; k < c.nC; k++) {
        var n = c.n[ct * c.nC + k];
        if (n >= minN) { sum += 100 * c.pos[ct * c.nC + k] / n; m++; }
      }
      if (m) rows.push({ ct: ct, mean: sum / m }); else dropped.push(ct);
    }
    rows.sort(function (a, b) {
      return b.mean - a.mean || d.cellTypeLabels[a.ct].localeCompare(d.cellTypeLabels[b.ct]);
    });
    return { rows: rows.map(function (r) { return r.ct; }), dropped: dropped };
  }

  function renderHeat() {
    var d = cur.d, c = cur.counts, gene = cur.g.gene, minN = META.minCells, s = st.sel;
    var hr = heatRows(), rows = hr.rows, cols = d.conditionOrder, nC = c.nC;

    var vmax = 1, k, n;
    rows.forEach(function (ct) {
      for (k = 0; k < nC; k++) {
        n = c.n[ct * nC + k];
        if (n >= minN) vmax = Math.max(vmax, 100 * c.pos[ct * nC + k] / n);
      }
    });

    heatTitle.textContent = isState()
      ? "% of cells GZMB+ PRF1− (each gene log-norm > " + META.thresh + "), by cell type and condition"
      : "% of cells " + gene + "+ (log-norm > " + META.thresh + "), by cell type and condition";
    var lab = posLabel();
    heatGrid.textContent = "";
    heatGrid.classList.toggle("has-sel", !!s);
    // One column per condition. There is no pooled column: pooling weights each
    // condition by its cell count and takes in groups shown blank (< minCells), so it
    // could disagree with every visible value in its row. Clicking a cell type's name
    // puts its total across conditions in the summary line instead.
    heatGrid.style.gridTemplateColumns = "max-content repeat(" + cols.length + ", minmax(min-content, 1fr))";

    function cellBtn(ctI, condI, n, pos, qv) {
      var b = el("button", "av-hc");
      b.type = "button";
      b.dataset.ct = ctI;
      b.dataset.cond = condI;
      var inSel = !s || ((s.ct == null || s.ct === ctI) && (s.cond == null || s.cond === condI));
      if (s && inSel) b.classList.add("is-sel");
      var label = d.cellTypeLabels[ctI] + " · " + d.conditions[condI];
      if (n < minN) {
        b.classList.add("na");
        b.textContent = "–";
        b.dataset.tip = JSON.stringify([label, n ? fmtInt(n) + " cells (fewer than " + minN + ")" : "no cells"]);
        b.setAttribute("aria-label", label + ": " + (n ? n + " cells, too few to show" : "no cells"));
        return b;
      }
      var pct = 100 * pos / n, rgb = U.ramp(theme.heat, pct / vmax);
      b.style.background = css(rgb);
      b.style.color = U.lum(rgb) > 0.36 ? "#1c2126" : "#ffffff";
      b.textContent = pct.toFixed(1);
      var lines = [label, pct.toFixed(1) + " % " + lab, fmtInt(pos) + " of " + fmtInt(n) + " cells"];
      if (qv) {   // state view: the share of all four states, as the stacked bars gave it
        lines = [label].concat(cur.g.states.map(function (name, s) {
          return name + "  " + (100 * qv[s] / n).toFixed(1) + " %";
        }).reverse(), [fmtInt(n) + " cells"]);
      }
      b.dataset.tip = JSON.stringify(lines);
      b.setAttribute("aria-label", label + ": " + pct.toFixed(1) + " percent " + lab + ", " + pos + " of " + n + " cells");
      return b;
    }

    heatGrid.appendChild(el("div", "av-corner"));
    cols.forEach(function (k) {
      var h = el("button", "av-hh", d.conditions[k]);
      h.type = "button";
      h.dataset.cond = k;
      if (s && s.cond === k && s.ct == null) h.classList.add("is-sel");
      h.title = "Pick out " + d.conditions[k] + " cells";
      heatGrid.appendChild(h);
    });

    rows.forEach(function (ct) {
      var rl = el("button", "av-rl");
      rl.type = "button";
      rl.dataset.ct = ct;
      rl.title = d.cellTypeLabels[ct] + ": click to pick out these cells";
      if (s && s.ct === ct && s.cond == null) rl.classList.add("is-sel");
      rl.appendChild(el("span", "av-t", d.cellTypeLabels[ct]));
      rl.appendChild(U.swatch(d.ctRGB[ct]));
      heatGrid.appendChild(rl);
      cols.forEach(function (k) {
        var j = ct * nC + k, qv = c.q ? c.q.map(function (a) { return a[j]; }) : null;
        heatGrid.appendChild(cellBtn(ct, k, c.n[j], c.pos[j], qv));
      });
    });

    updateHint();
    heatLegend.textContent = "";
    heatLegend.appendChild(U.colorBar("Scaled to this dataset's maximum", theme.heat,
      ["0 %", vmax.toFixed(vmax < 10 ? 1 : 0) + " %"]));
    if (hr.dropped.length) {
      heatLegend.appendChild(el("p", "av-legend-note", "Not shown (no group of " + minN + "+ cells): " +
        hr.dropped.map(function (i) { return d.cellTypeLabels[i]; }).join(", ") + "."));
    }
  }

  heatGrid.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || b.classList.contains("na")) return;
    setSel({ ct: b.dataset.ct != null ? +b.dataset.ct : null, cond: b.dataset.cond != null ? +b.dataset.cond : null });
  });
  function heatTip(e) {
    var b = e.target.closest && e.target.closest("[data-tip]");
    if (!b) { tip.hide(); return; }
    var r = b.getBoundingClientRect();
    tip.show(JSON.parse(b.dataset.tip).map(function (t, i) { return [null, t, i === 0]; }),
      e.clientX || r.right, e.clientY || r.bottom);
  }
  heatGrid.addEventListener("pointermove", heatTip);
  heatGrid.addEventListener("focusin", heatTip);
  heatGrid.addEventListener("pointerleave", tip.hide);
  heatGrid.addEventListener("focusout", tip.hide);

  U.onSchemeChange(function () {
    readTheme();
    if (cur) { draw(); renderLegend(); renderHeat(); }
  });
  readTheme();
  update();
})();
