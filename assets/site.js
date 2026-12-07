/* Tabs and searchable tables for the companion site. No libraries.
   Table data arrive as window.SITE_DATA[key] = {columns: [{label, type}], rows: [[...]]},
   written by site/build_site.py into data/<key>.js. Column types:
     text, genes (semicolon list, truncated with the full list on hover),
     int, num1/num2/num3 (fixed decimals), p (3 decimals, or scientific below 0.001). */
(function () {
  "use strict";

  var PAGE_SIZE = 25;
  var GENES_SHOWN = 8;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function isNum(type) { return type === "int" || type === "p" || type.indexOf("num") === 0; }

  function fmt(v, type) {
    if (v === null || v === undefined || v === "") return "";
    if (type === "int") return Number(v).toLocaleString("en-US");
    if (type === "p") {
      var x = Number(v);
      if (x === 0) return "0";
      return x < 0.001 ? x.toExponential(2) : x.toFixed(3);
    }
    var m = /^num(\d)$/.exec(type);
    if (m) return Number(v).toFixed(Number(m[1]));
    if (type === "genes") {
      var g = String(v).split(/[;,]\s*/).filter(Boolean);
      var shown = g.slice(0, GENES_SHOWN).join(", ");
      if (g.length <= GENES_SHOWN) return esc(shown);
      return '<span title="' + esc(g.join(", ")) + '">' + esc(shown) +
        " … +" + (g.length - GENES_SHOWN) + "</span>";
    }
    return esc(v);
  }

  // ── tabs ──────────────────────────────────────────────────────────────
  Array.prototype.forEach.call(document.querySelectorAll(".tabs"), function (list) {
    var buttons = list.querySelectorAll("[data-tab]");
    var names = Array.prototype.map.call(buttons, function (b) { return b.dataset.tab; });
    Array.prototype.forEach.call(buttons, function (b) {
      b.addEventListener("click", function () {
        Array.prototype.forEach.call(buttons, function (o) {
          o.setAttribute("aria-selected", String(o === b));
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-panel]"), function (p) {
          if (names.indexOf(p.dataset.panel) !== -1) p.hidden = p.dataset.panel !== b.dataset.tab;
        });
      });
    });
  });

  // ── tables ────────────────────────────────────────────────────────────
  Array.prototype.forEach.call(document.querySelectorAll(".data-table"), function (el) {
    var data = (window.SITE_DATA || {})[el.dataset.key];
    if (!data) {
      el.innerHTML = '<p class="small">Table data did not load. Use the CSV link below.</p>';
      return;
    }
    var cols = data.columns, rows = data.rows;
    var filterCols = (el.dataset.filters || "").split(",").filter(Boolean).map(Number);
    var hl = el.dataset.hl ? el.dataset.hl.split(":").map(Number) : null;
    // sort -1: rows stay in the order the build wrote them (e.g. grouped) until a
    // header is clicked; group: column whose value changes are marked in that order
    var given = Number(el.dataset.sort || 0) < 0;
    var group = el.dataset.group ? Number(el.dataset.group) : null;
    var state = {
      q: "", filters: {}, sort: Number(el.dataset.sort || 0),
      dir: el.dataset.dir === "desc" ? -1 : 1, page: 0
    };
    var haystack = rows.map(function (r) {
      return r.map(function (v, i) {
        var t = cols[i].type;
        return (t === "text" || t === "genes") && v !== null ? String(v) : "";
      }).join(" \u0001 ").toLowerCase();
    });

    // controls
    var controls = document.createElement("div");
    controls.className = "dt-controls";
    var search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Search " + rows.length.toLocaleString("en-US") + " rows";
    search.setAttribute("aria-label", "Search table");
    controls.appendChild(search);
    filterCols.forEach(function (ci) {
      var values = {}, seen = [];
      rows.forEach(function (r) {
        if (r[ci] !== null && r[ci] !== "" && !values[r[ci]]) { values[r[ci]] = 1; seen.push(String(r[ci])); }
      });
      var sel = document.createElement("select");
      sel.setAttribute("aria-label", "Filter by " + cols[ci].label);
      sel.innerHTML = '<option value="">All: ' + esc(cols[ci].label) + "</option>" +
        (given ? seen : seen.slice().sort()).map(function (v) {
          return '<option value="' + esc(v) + '">' + esc(v) + "</option>";
        }).join("");
      sel.addEventListener("change", function () {
        state.filters[ci] = sel.value; state.page = 0; render();
      });
      controls.appendChild(sel);
    });
    var count = document.createElement("span");
    count.className = "dt-count";
    controls.appendChild(count);

    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var tbody = document.createElement("tbody");
    thead.innerHTML = "<tr>" + cols.map(function (c, i) {
      var cls = isNum(c.type) ? ' class="n"' : "";
      return "<th" + cls + ' data-i="' + i + '" scope="col">' + esc(c.label) + "</th>";
    }).join("") + "</tr>";
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);

    var pager = document.createElement("div");
    pager.className = "dt-pager";
    var prev = document.createElement("button");
    prev.textContent = "Previous";
    var next = document.createElement("button");
    next.textContent = "Next";
    var where = document.createElement("span");
    pager.appendChild(prev); pager.appendChild(where); pager.appendChild(next);

    el.innerHTML = "";
    el.appendChild(controls);
    el.appendChild(wrap);
    el.appendChild(pager);

    var view = [];

    function compute() {
      var q = state.q;
      view = [];
      for (var i = 0; i < rows.length; i++) {
        if (q && haystack[i].indexOf(q) === -1) continue;
        var keep = true;
        for (var k in state.filters) {
          if (state.filters[k] && String(rows[i][k]) !== state.filters[k]) { keep = false; break; }
        }
        if (keep) view.push(i);
      }
      if (state.sort < 0) return;                       // keep the given order
      var c = state.sort, d = state.dir, numeric = isNum(cols[c].type);
      view.sort(function (a, b) {
        var x = rows[a][c], y = rows[b][c];
        var xn = x === null || x === "", yn = y === null || y === "";
        if (xn || yn) return xn === yn ? 0 : (xn ? 1 : -1);   // blanks last either way
        if (numeric) return (x - y) * d;
        return String(x).localeCompare(String(y), undefined, { numeric: true }) * d;
      });
    }

    function render() {
      compute();
      var pages = Math.max(1, Math.ceil(view.length / PAGE_SIZE));
      if (state.page >= pages) state.page = pages - 1;
      var start = state.page * PAGE_SIZE;
      var slice = view.slice(start, start + PAGE_SIZE);
      tbody.innerHTML = slice.map(function (ri, k) {
        var r = rows[ri], cls = [];
        if (hl && r[hl[0]] !== null && r[hl[0]] < hl[1]) cls.push("hl");
        // first row of a new group, in the given order only
        if (group !== null && state.sort < 0 && start + k > 0 &&
            rows[view[start + k - 1]][group] !== r[group]) cls.push("grp");
        var mark = cls.length ? ' class="' + cls.join(" ") + '"' : "";
        return "<tr" + mark + ">" + r.map(function (v, i) {
          var t = cols[i].type;
          var cls = isNum(t) ? "n" : (t === "genes" ? "genes" : "");
          return "<td" + (cls ? ' class="' + cls + '"' : "") + ">" + fmt(v, t) + "</td>";
        }).join("") + "</tr>";
      }).join("") || '<tr><td colspan="' + cols.length + '">No matching rows.</td></tr>';
      Array.prototype.forEach.call(thead.querySelectorAll("th"), function (th) {
        var i = Number(th.dataset.i);
        if (i === state.sort) th.setAttribute("aria-sort", state.dir === 1 ? "ascending" : "descending");
        else th.removeAttribute("aria-sort");
      });
      var total = rows.length.toLocaleString("en-US");
      count.textContent = view.length === rows.length
        ? total + " rows"
        : view.length.toLocaleString("en-US") + " of " + total + " rows";
      where.textContent = view.length
        ? (start + 1).toLocaleString("en-US") + "–" +
          Math.min(start + PAGE_SIZE, view.length).toLocaleString("en-US") +
          " (page " + (state.page + 1) + " of " + pages + ")"
        : "";
      prev.disabled = state.page === 0;
      next.disabled = state.page >= pages - 1;
      pager.hidden = pages === 1;
    }

    var timer = null;
    search.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        state.q = search.value.trim().toLowerCase(); state.page = 0; render();
      }, 150);
    });
    thead.addEventListener("click", function (e) {
      var th = e.target.closest("th");
      if (!th) return;
      var i = Number(th.dataset.i);
      if (i !== state.sort) { state.sort = i; state.dir = 1; }
      else if (given && state.dir === -1) state.sort = -1;   // third click: given order
      else state.dir = -state.dir;
      state.page = 0; render();
    });
    prev.addEventListener("click", function () { state.page--; render(); });
    next.addEventListener("click", function () { state.page++; render(); });

    render();
  });
})();
