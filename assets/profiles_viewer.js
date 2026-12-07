/* Disease-profile viewer: epithelial UMAP of each contrast beside the WTCS of each
   cell type's profile, and the leading-edge genes of the selected profile.
   Needs umap.js. No libraries.

   Data file, one per contrast (written by build_site.py):
     data/profiles/<contrast>.js   PROFILES[contrast] = {n, panels, xy, lab, cond,
       labels, labelProfile, conditions, conditionNames, conditionColors, condCounts,
       profiles: [{name, color, wtcs, esUp, esDn, p, fdr, gated, cells, byCond, up, dn}]}
   lab: uint8 index into `labels` (the cell-type label in the source data);
   labelProfile maps each label to its profile, or -1 when no profile was built for
   it. profiles are in display order (WTCS, high to low); up/dn are
   [gene, GzmB log2 FC, cell-type log2 FC]. Every number is from results/. */
(function () {
  "use strict";

  var root = document.getElementById("profile-viewer");
  if (!root || !window.SiteUmap) return;
  var U = window.SiteUmap, el = U.el, fmtInt = U.fmtInt, css = U.css;

  var META = JSON.parse(root.dataset.meta);
  var P = (window.PROFILES = window.PROFILES || {});
  var st = { id: META.contrasts[0].id, color: "wtcs", sel: null };   // sel: {prof, cond}
  var cache = {}, cur = null, theme = null, token = 0;

  function q(s) { return root.querySelector(s); }
  var tabsEl = q(".av-tabs"), segEl = q(".av-seg"), summaryEl = q(".av-summary"), legendEl = q(".av-legend");
  var barsEl = q(".pv-bars"), barsLegend = q(".pv-bars-legend"), leEl = q(".pv-le");
  var tip = U.Tip(q(".av-tip"));

  function readTheme() {
    theme = {
      bg: U.cssColor(root, "--av-plot-bg"), zero: U.cssColor(root, "--av-zero"),
      faint: U.cssColor(root, "--av-faint"), div: U.cssList(root, "--pv-div"),
    };
    Object.keys(cache).forEach(function (k) { tint(cache[k]); });
  }
  function wColor(w) { return U.ramp(theme.div, 0.5 + w / (2 * META.wmax)); }
  function tint(d) { d.profiles.forEach(function (pr) { pr.wrgb = wColor(pr.wtcs); }); }
  function fmtW(w) { return w === 0 ? "0" : (w > 0 ? "+" : "−") + Math.abs(w).toFixed(2); }
  function fmtP(p) { return p < 0.001 ? p.toExponential(1) : p.toFixed(3); }
  function sig(pr) { return pr.fdr < META.fdr; }

  function profOf(i) { return cur.d.labelProfile[cur.d.lab[i]]; }
  function noProfileColor() { return st.color === "wtcs" ? theme.faint : theme.zero; }
  function selFn() {
    var s = st.sel, d = cur.d;
    if (!s) return null;
    return function (i) {
      return (s.prof == null || d.labelProfile[d.lab[i]] === s.prof) && (s.cond == null || d.cond[i] === s.cond);
    };
  }

  var panels = U.Panels(q(".av-panels"), {
    tip: tip,
    pickable: function (i) { var f = cur && selFn(); return !f || f(i); },
    ariaLabel: function () {
      return "UMAP of epithelial cells, " + cur.meta.geo + " " + cur.meta.label +
        ". Hover or tap a point for its cell type, profile and condition.";
    },
    describe: function (i) {
      var d = cur.d, k = profOf(i), lab = d.labels[d.lab[i]], lines = [];
      if (k >= 0) {
        var pr = d.profiles[k];
        lines.push([pr.rgb, pr.name, true]);
        if (lab.replace(/[^A-Za-z0-9]/g, "").toLowerCase() !== pr.name.replace(/[^A-Za-z0-9]/g, "").toLowerCase()) {
          lines.push([null, "Label in the source data: " + lab, false]);
        }
        lines.push([pr.wrgb, "WTCS " + fmtW(pr.wtcs) + ", FDR " + fmtP(pr.fdr), false]);
      } else {
        lines.push([noProfileColor(), lab, true]);
        lines.push([null, "No profile was built for this cell type", false]);
      }
      lines.push([d.condRGB[d.cond[i]], d.conditionNames[d.cond[i]], false]);
      return lines;
    },
  });

  // ── loading ───────────────────────────────────────────────────────────
  function getContrast(id) {
    if (cache[id]) return Promise.resolve(cache[id]);
    return U.load("data/profiles/" + id + ".js").then(function () {
      var r = P[id], d = {};
      Object.keys(r).forEach(function (k) { d[k] = r[k]; });
      d.xy = new Uint16Array(U.bytes(r.xy).buffer);
      d.lab = U.bytes(r.lab);
      d.cond = U.bytes(r.cond);
      d.condRGB = r.conditionColors.map(U.hex);
      d.profiles.forEach(function (pr) { pr.rgb = U.hex(pr.color); });
      tint(d);
      delete P[id];
      return (cache[id] = d);
    });
  }

  // ── controls ──────────────────────────────────────────────────────────
  META.contrasts.forEach(function (m, i) {
    var b = el("button");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", i === 0 ? "true" : "false");
    b.dataset.id = m.id;
    b.appendChild(document.createTextNode(m.geo));
    b.appendChild(el("span", null, m.label));
    b.addEventListener("click", function () {
      if (st.id === m.id) return;
      st.id = m.id;
      st.sel = null;
      update();
    });
    tabsEl.appendChild(b);
  });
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
    if (sel && s && sel.prof === s.prof && sel.cond === s.cond) sel = null;   // second click clears
    st.sel = sel;
    renderAll();
  }
  function renderAll() { draw(); renderLegend(); renderBars(); renderLeadingEdge(); renderSummary(); }

  function update() {
    var my = ++token;
    Array.prototype.forEach.call(tabsEl.children, function (b) {
      b.setAttribute("aria-selected", b.dataset.id === st.id ? "true" : "false");
    });
    root.classList.add("av-loading");
    summaryEl.textContent = "Loading…";
    getContrast(st.id).then(function (d) {
      if (my !== token) return;
      root.classList.remove("av-loading");
      cur = { d: d, meta: META.contrasts.filter(function (m) { return m.id === st.id; })[0] };
      panels.build(d);
      renderAll();
    }).catch(function (e) {
      if (my !== token) return;
      root.classList.remove("av-loading");
      summaryEl.textContent = e.message;
    });
  }

  // ── UMAP ──────────────────────────────────────────────────────────────
  function draw() {
    var d = cur.d, sel = selFn();
    panels.draw(function (dot, p) {
      var i, k;
      if (sel) for (i = p.start; i < p.end; i++) if (!sel(i)) dot(i, theme.faint, 0.5);
      if (st.color === "cond") {
        for (i = p.start; i < p.end; i++) if (!sel || sel(i)) dot(i, d.condRGB[d.cond[i]], 0.7);
        return;
      }
      // cells without a profile underneath, then the profiled ones. In WTCS mode they take
      // the faint background grey, so they do not read as the grey of a score of 0.
      var none = noProfileColor();
      for (i = p.start; i < p.end; i++) if ((!sel || sel(i)) && profOf(i) < 0) dot(i, none, 0.55);
      for (i = p.start; i < p.end; i++) {
        k = profOf(i);
        if (k < 0 || (sel && !sel(i))) continue;
        dot(i, st.color === "wtcs" ? d.profiles[k].wrgb : d.profiles[k].rgb, 0.8);
      }
    }, theme.bg);
  }

  // ── summary line ──────────────────────────────────────────────────────
  function renderSummary() {
    var d = cur.d, s = st.sel;
    summaryEl.textContent = "";
    function clearBtn() {
      var c = el("button", "av-clear", "Clear selection");
      c.type = "button";
      c.addEventListener("click", function () { setSel(null); });
      return c;
    }
    if (!s) {
      summaryEl.appendChild(el("strong", null, cur.meta.geo + " " + cur.meta.label));
      summaryEl.appendChild(document.createTextNode(" · " + fmtInt(d.n) + " epithelial cells · " +
        d.conditionNames.map(function (c, k) { return c + " " + fmtInt(d.condCounts[k]); }).join(" · ")));
      return;
    }
    summaryEl.appendChild(document.createTextNode("Selected: "));
    if (s.prof != null) {
      var pr = d.profiles[s.prof];
      summaryEl.appendChild(el("strong", null, pr.name));
      summaryEl.appendChild(document.createTextNode(" · " + fmtInt(pr.cells) + " cells · WTCS " + fmtW(pr.wtcs) +
        ", FDR " + fmtP(pr.fdr) + " "));
    } else {
      summaryEl.appendChild(el("strong", null, d.conditionNames[s.cond]));
      summaryEl.appendChild(document.createTextNode(" · " + fmtInt(d.condCounts[s.cond]) + " cells "));
    }
    summaryEl.appendChild(clearBtn());
  }

  // ── legend under the UMAP ─────────────────────────────────────────────
  function renderLegend() {
    var d = cur.d, s = st.sel;
    legendEl.textContent = "";
    var unprofiled = d.labels.filter(function (l, j) { return d.labelProfile[j] < 0; });
    function noProfileKey() {
      var key = el("span", "av-zero-key");
      key.appendChild(U.swatch(noProfileColor()));
      key.appendChild(document.createTextNode("no profile"));
      key.title = unprofiled.join(", ");
      return key;
    }
    if (st.color === "wtcs") {
      var bar = U.colorBar("WTCS of the cell type's profile", theme.div,
        ["−" + META.wmax, "0", "+" + META.wmax], 0.5);
      if (unprofiled.length) bar.appendChild(noProfileKey());
      legendEl.appendChild(bar);
      legendEl.appendChild(el("p", "av-legend-note", "Positive: the cell state changes the same way as " +
        "GzmB-treated epithelium. Negative: the opposite way. Each cell takes its cell type's score."));
      return;
    }
    if (st.color === "ct") {
      d.profiles.forEach(function (pr, k) {
        if (!pr.cells) return;
        legendEl.appendChild(U.chip(pr.rgb, pr.name, s && s.prof === k, function () { setSel({ prof: k, cond: null }); }));
      });
      if (unprofiled.length) {
        legendEl.appendChild(noProfileKey());
        legendEl.appendChild(el("p", "av-legend-note", "No profile: " + unprofiled.join(", ") + "."));
      }
      return;
    }
    d.conditionNames.forEach(function (c, k) {
      legendEl.appendChild(U.chip(d.condRGB[k], c, s && s.cond === k && s.prof == null,
        function () { setSel({ prof: null, cond: k }); }));
    });
  }

  // ── WTCS bars ─────────────────────────────────────────────────────────
  function renderBars() {
    var d = cur.d, s = st.sel;
    barsEl.textContent = "";
    barsEl.classList.toggle("has-sel", !!(s && s.prof != null));
    var head = el("div", "pv-row pv-head");
    head.appendChild(el("span", null, "Cell type"));
    var axis = el("span", "pv-axis");
    ["−" + META.wmax, "0", "+" + META.wmax].forEach(function (t) { axis.appendChild(el("span", null, t)); });
    head.appendChild(axis);
    head.appendChild(el("span", "pv-num", "WTCS"));
    head.appendChild(el("span", "pv-num", "FDR"));
    barsEl.appendChild(head);

    d.profiles.forEach(function (pr, k) {
      var row = el("div", "pv-row");
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.dataset.prof = k;
      if (s && s.prof === k) row.classList.add("is-sel");
      if (!pr.cells) row.classList.add("no-cells");
      var lab = el("span", "pv-lab");
      lab.appendChild(U.swatch(pr.rgb));
      lab.appendChild(el("span", "av-t", pr.name));
      var track = el("span", "pv-track"), bar = el("span", "pv-bar");
      var w = Math.min(1, Math.abs(pr.wtcs) / META.wmax) * 50;
      if (pr.wtcs > 0) { bar.style.left = "50%"; bar.style.width = w + "%"; }
      else if (pr.wtcs < 0) { bar.style.right = "50%"; bar.style.width = w + "%"; bar.classList.add("neg"); }
      else bar.classList.add("zero");
      bar.style.background = css(pr.wrgb);
      track.appendChild(bar);
      row.appendChild(lab);
      row.appendChild(track);
      row.appendChild(el("span", "pv-num" + (sig(pr) ? " pv-sig" : ""), fmtW(pr.wtcs)));
      row.appendChild(el("span", "pv-num", fmtP(pr.fdr)));

      var lines = [pr.name,
        "WTCS " + fmtW(pr.wtcs) + ", FDR " + fmtP(pr.fdr) + ", p " + fmtP(pr.p),
        "ES up " + fmtW(pr.esUp) + " · ES down " + fmtW(pr.esDn)];
      if (pr.gated) lines.push("0 because both query halves moved the same way");
      lines.push(pr.cells ? fmtInt(pr.cells) + " cells in the UMAP (" + d.conditionNames.map(function (c, j) {
        return c + " " + fmtInt(pr.byCond[j]);
      }).join(", ") + ")" : "No cells in this UMAP");
      lines.push("Leading edge: " + pr.up.length + " up-half, " + pr.dn.length + " down-half genes");
      row.dataset.tip = JSON.stringify(lines);
      row.setAttribute("aria-label", pr.name + ": WTCS " + pr.wtcs.toFixed(2) + ", FDR " + fmtP(pr.fdr) +
        (sig(pr) ? ", significant" : ""));
      barsEl.appendChild(row);
    });

    barsLegend.textContent = "";
    barsLegend.appendChild(el("p", "av-legend-note", "WTCS in bold: FDR < " + META.fdr + ". Bars run from 0; the axis spans ±" +
      META.wmax + ". A dot at 0: the two query halves moved the same way, so the score is set to 0."));
  }

  function pick(e) {
    var row = e.target.closest(".pv-row[data-prof]");
    if (row) setSel({ prof: +row.dataset.prof, cond: null });
  }
  barsEl.addEventListener("click", pick);
  barsEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); }
  });

  // ── leading-edge genes ────────────────────────────────────────────────
  function renderLeadingEdge() {
    var d = cur.d, s = st.sel;
    leEl.textContent = "";
    if (!s || s.prof == null) {
      leEl.appendChild(el("p", "small pv-le-empty", "Select a cell type in the chart, or its chip under the UMAP " +
        "(colour by cell type), to list its leading-edge genes."));
      return;
    }
    var pr = d.profiles[s.prof];
    leEl.appendChild(el("h3", null, "Leading-edge genes: " + pr.name));
    leEl.appendChild(el("p", "small", "The query genes that carry each half's enrichment score in this profile. " +
      (pr.gated ? "This profile's WTCS is 0 because both halves moved the same way."
        : "Their direction here follows from how they were chosen: the same as after GzmB treatment when the " +
          "WTCS is positive, the opposite when it is negative.") +
      " Hover a gene for its log2 fold changes."));
    var cols = el("div", "pv-le-cols");
    [["Up half: genes GzmB increases", pr.up], ["Down half: genes GzmB decreases", pr.dn]].forEach(function (h) {
      var box = el("div");
      box.appendChild(el("h4", null, h[0] + " (" + h[1].length + ")"));
      var genes = el("div", "pv-genes");
      h[1].forEach(function (g) {
        var c = el("span", "pv-gene", g[0]);
        c.tabIndex = 0;
        c.dataset.tip = JSON.stringify([g[0], "GzmB log2 FC " + fmtW(g[1]), pr.name + " log2 FC " + fmtW(g[2])]);
        genes.appendChild(c);
      });
      box.appendChild(genes);
      cols.appendChild(box);
    });
    leEl.appendChild(cols);
  }

  // ── tooltips for bars and genes ───────────────────────────────────────
  function domTip(e) {
    var b = e.target.closest && e.target.closest("[data-tip]");
    if (!b) { tip.hide(); return; }
    var r = b.getBoundingClientRect();
    tip.show(JSON.parse(b.dataset.tip).map(function (t, i) { return [null, t, i === 0]; }),
      e.clientX || r.right, e.clientY || r.bottom);
  }
  [barsEl, leEl].forEach(function (n) {
    n.addEventListener("pointermove", domTip);
    n.addEventListener("focusin", domTip);
    n.addEventListener("pointerleave", tip.hide);
    n.addEventListener("focusout", tip.hide);
  });

  U.onSchemeChange(function () {
    readTheme();
    if (cur) renderAll();
  });
  readTheme();
  update();
})();
