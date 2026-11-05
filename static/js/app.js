/* BAS Stowage — frontend
   Plain JS, no build step. Talks to the Flask API on the same origin. */
(() => {
  "use strict";

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (name, cls = "icon") => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;
  const num = (v, d = 0) =>
    v === null || v === undefined || Number.isNaN(Number(v))
      ? "—"
      : Number(v).toLocaleString("en-GB", { maximumFractionDigits: d, minimumFractionDigits: 0 });
  const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
  const pad3 = (id) => (/^\d+$/.test(String(id)) ? String(id).padStart(3, "0") : String(id));

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const parseDate = (iso) => {
    if (!iso) return null;
    const d = new Date(String(iso).replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const fmtDate = (iso) => {
    const d = parseDate(iso);
    return d ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "—";
  };
  const fmtTime = (iso) => {
    const d = parseDate(iso);
    return d ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  };
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  class ApiError extends Error {}

  async function api(path, opts = {}) {
    const init = { ...opts };
    if (opts.json !== undefined) {
      init.method = init.method || "POST";
      init.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
      init.body = JSON.stringify(opts.json);
      delete init.json;
    }
    let res;
    try {
      res = await fetch(path, init);
      setConn(true);
    } catch (e) {
      setConn(false);
      throw new ApiError("Can't reach the server. Check that the backend is running on port 8000.");
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* non-JSON */ }
    if (!res.ok || (data && data.success === false && data.description)) {
      throw new ApiError((data && data.description) || `Request failed (${res.status}).`);
    }
    return data;
  }

  function setConn(ok) {
    const el = $("#conn");
    el.classList.toggle("is-down", !ok);
    $("#conn-text").textContent = ok ? "Connected to station server" : "Server unreachable";
  }

  async function withBusy(btn, fn) {
    if (!btn) return fn();
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    try { return await fn(); }
    finally { btn.classList.remove("is-loading"); btn.removeAttribute("aria-busy"); }
  }

  // ---------------------------------------------------------------------
  // Toasts
  // ---------------------------------------------------------------------
  function toast(kind, title, sub = "") {
    const iconName = kind === "ok" ? "check-circle" : kind === "info" ? "info" : "alert";
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.setAttribute("role", kind === "crit" ? "alert" : "status");
    el.innerHTML = `${icon(iconName)}<div><div>${esc(title)}</div>${sub ? `<div class="t-sub">${esc(sub)}</div>` : ""}</div>
      <button type="button" aria-label="Dismiss">${icon("x", "icon icon-sm")}</button>`;
    const close = () => {
      el.classList.add("is-leaving");
      setTimeout(() => el.remove(), 180);
    };
    el.querySelector("button").addEventListener("click", close);
    $("#toasts").appendChild(el);
    let timer = setTimeout(close, kind === "crit" ? 8000 : 4500);
    el.addEventListener("mouseenter", () => clearTimeout(timer));
    el.addEventListener("mouseleave", () => { timer = setTimeout(close, 2500); });
  }

  // ---------------------------------------------------------------------
  // Shared state
  // ---------------------------------------------------------------------
  const store = {
    state: null,
    items: null, // array of placed items
    itemsById: new Map(),
    user: localStorage.getItem("bas.user") || "",
  };

  async function refreshState() {
    const s = await api("/api/state");
    store.state = s;
    const date = fmtDate(s.simulatedDate);
    $("#rail-date").textContent = date;
    $("#top-date").textContent = date;
    const pending = $("#nav-pending");
    pending.hidden = !s.counts.itemsPending;
    pending.textContent = s.counts.itemsPending;
    const waste = $("#nav-waste");
    waste.hidden = !s.counts.waste;
    waste.textContent = s.counts.waste;
    return s;
  }

  async function refreshItems() {
    const r = await api("/api/items");
    store.items = r.items;
    store.itemsById = new Map(r.items.map((i) => [String(i.itemId), i]));
    return r.items;
  }

  const ensureItems = () => (store.items ? Promise.resolve(store.items) : refreshItems());
  const itemName = (id) => store.itemsById.get(String(id))?.name || `Item ${pad3(id)}`;

  function allContainers() {
    if (!store.state) return [];
    return store.state.zones.flatMap((z) => z.containers.map((c) => ({ ...c, zone: z.zone })));
  }

  // ---------------------------------------------------------------------
  // Small renderers
  // ---------------------------------------------------------------------
  const startOf = (pos) => pos?.startCoordinates || {};
  const endOf = (pos) => pos?.endCoordinates || {};
  const dims = (pos) => {
    const s = startOf(pos), e = endOf(pos);
    return [e.width - s.width, e.depth - s.depth, e.height - s.height].map((v) => Math.round(Math.abs(v || 0)));
  };

  const locTag = (zone, containerId, pos) => {
    const s = startOf(pos);
    return `<span class="loc" title="Zone · container · start (W, D, H) cm">
      ${zone ? `<span class="loc-zone">${esc(zone)}</span>` : ""}
      <span class="loc-cont">${esc(containerId)}</span>
      ${pos ? `<span>${num(s.width)}, ${num(s.depth)}, ${num(s.height)}</span>` : ""}
    </span>`;
  };

  const prio = (p) =>
    p === null || p === undefined
      ? `<span class="subtle">—</span>`
      : `<span class="prio ${p >= 80 ? "high" : ""}"><span class="prio-bar"><i style="width:${Math.max(0, Math.min(100, p))}%"></i></span>${num(p)}</span>`;

  function expiryChip(iso) {
    if (!iso) return `<span class="subtle">None</span>`;
    const d = parseDate(iso);
    const now = parseDate(store.state?.simulatedDate) || new Date();
    if (!d) return esc(iso);
    const days = Math.ceil((d - now) / 86400000);
    if (days < 0) return `<span class="chip crit">Expired ${fmtDate(iso)}</span>`;
    if (days <= 14) return `<span class="chip warn">${fmtDate(iso)} · ${days}d</span>`;
    return `<span class="num">${fmtDate(iso)}</span>`;
  }

  const statusChip = (item) =>
    item.waste
      ? `<span class="chip crit">${esc(item.waste)}</span>`
      : item.usesLeft === 0
      ? `<span class="chip crit">Out of uses</span>`
      : `<span class="chip ok">In service</span>`;

  const skeleton = (n = 3) => `<div class="skeleton">${"<i></i>".repeat(n)}</div>`;
  const emptyState = (title, body, action = "") => `<div class="empty"><h3>${esc(title)}</h3><p>${body}</p>${action}</div>`;
  const errorNotice = (msg) => `<div class="panel-body"><div class="notice crit">${icon("alert")}<div>${esc(msg)}</div></div></div>`;

  // ---------------------------------------------------------------------
  // Tooltip
  // ---------------------------------------------------------------------
  const tip = $("#tooltip");
  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.classList.add("is-on");
    const r = tip.getBoundingClientRect();
    const left = Math.min(x + 14, window.innerWidth - r.width - 8);
    const top = y + 16 + r.height > window.innerHeight ? y - r.height - 10 : y + 16;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  const hideTip = () => tip.classList.remove("is-on");

  // ---------------------------------------------------------------------
  // Container elevation drawing (the open face, depth as tone)
  // ---------------------------------------------------------------------
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const FRONT = hex("#26365a"), BACK = hex("#b9c3d6");
  const depthTone = (t) => {
    const c = FRONT.map((f, i) => Math.round(f + (BACK[i] - f) * Math.max(0, Math.min(1, t))));
    return `rgb(${c.join(",")})`;
  };

  function elevationSVG(container, items, { target = null, blockers = [] } = {}) {
    const W = container.width, H = container.height, D = container.depth || 1;
    const k = Math.max(W, H) / 420;
    const padL = 34 * k, padB = 22 * k, padT = 6 * k, padR = 6 * k;
    const blockSet = new Set(blockers.map(String));
    const focus = target !== null;
    // draw back-to-front so front items sit on top
    const sorted = [...items].sort((a, b) => (startOf(b.position).depth || 0) - (startOf(a.position).depth || 0));
    const step = H > 150 ? 50 : H > 60 ? 20 : 10;
    let grid = "";
    for (let h = step; h < H; h += step) {
      grid += `<line class="grid-line" x1="0" x2="${W}" y1="${H - h}" y2="${H - h}"/>
               <text class="axis" x="${-6 * k}" y="${H - h + 4 * k}" text-anchor="end" style="font-size:${11 * k}px">${h}</text>`;
    }
    const boxes = sorted
      .map((it) => {
        const s = startOf(it.position), e = endOf(it.position);
        const x = s.width, w = e.width - s.width;
        const y = H - e.height, h = e.height - s.height;
        const t = (s.depth || 0) / D;
        const cls = ["box"];
        if (it.waste) cls.push("is-waste");
        if (target !== null && String(it.itemId) === String(target)) cls.push("is-target");
        if (blockSet.has(String(it.itemId))) cls.push("is-blocker");
        return `<rect class="${cls.join(" ")}" data-id="${esc(it.itemId)}" x="${x}" y="${y}" width="${Math.max(w, 0.5)}" height="${Math.max(h, 0.5)}" fill="${depthTone(t)}" rx="${0.6 * k}"/>`;
      })
      .join("");
    return `<svg class="elev ${focus ? "has-focus" : ""}" viewBox="${-padL} ${-padT} ${W + padL + padR} ${H + padT + padB}" role="img"
        aria-label="Open-face view of ${esc(container.containerId)}, ${items.length} items">
      <rect class="frame" x="0" y="0" width="${W}" height="${H}"/>
      ${grid}
      ${boxes}
      <text class="axis" x="0" y="${H + 16 * k}" style="font-size:${11 * k}px">0</text>
      <text class="axis" x="${W}" y="${H + 16 * k}" text-anchor="end" style="font-size:${11 * k}px">W ${num(W)} cm</text>
      <text class="axis" x="${-6 * k}" y="${4 * k}" text-anchor="end" style="font-size:${11 * k}px">${num(H)}</text>
    </svg>`;
  }

  function bindElevation(root, items, onPick) {
    const byId = new Map(items.map((i) => [String(i.itemId), i]));
    const svg = $("svg.elev", root);
    if (!svg) return;
    let hovered = null;
    svg.addEventListener("pointermove", (e) => {
      const rect = e.target.closest("rect.box");
      if (hovered && hovered !== rect) hovered.classList.remove("is-hover");
      if (!rect) { hovered = null; hideTip(); return; }
      hovered = rect;
      rect.classList.add("is-hover");
      const it = byId.get(rect.dataset.id);
      const [w, d, h] = dims(it.position);
      const s = startOf(it.position), en = endOf(it.position);
      showTip(
        `<strong>${esc(it.name)}</strong> <span class="mono">#${esc(pad3(it.itemId))}</span><br>
         <span class="mono">${w}×${d}×${h} cm</span> · depth ${num(s.depth)}–${num(en.depth)} cm<br>
         Priority ${num(it.priority)}${it.usesLeft !== null ? ` · ${num(it.usesLeft)} uses left` : ""}${it.waste ? ` · <b>${esc(it.waste)}</b>` : ""}`,
        e.clientX, e.clientY
      );
    });
    svg.addEventListener("pointerleave", () => { hovered?.classList.remove("is-hover"); hovered = null; hideTip(); });
    svg.addEventListener("click", (e) => {
      const rect = e.target.closest("rect.box");
      if (rect && onPick) { hideTip(); onPick(rect.dataset.id); }
    });
  }

  const elevLegend = (extra = "") => `<div class="elev-legend">
      <span class="ramp">Front <i></i> Back</span>
      <span><span class="swatch" style="border:1.5px dashed var(--crit)"></span>Waste</span>
      ${extra}
    </div>`;

  // ---------------------------------------------------------------------
  // Typeahead (shared by Retrieve and Simulation)
  // ---------------------------------------------------------------------
  function typeahead(input, list, { onPick, withNames = false }) {
    let options = [];
    let active = -1;
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
    const render = () => {
      list.innerHTML = options
        .map((o, i) =>
          o.type === "name"
            ? `<li role="option" id="${list.id}-${i}" aria-selected="${i === active}" data-i="${i}">
                 <span class="id">All</span><span><b>${esc(o.name)}</b> <span class="subtle">· fastest of ${o.count}</span></span><span></span></li>`
            : `<li role="option" id="${list.id}-${i}" aria-selected="${i === active}" data-i="${i}">
                 <span class="id">#${esc(pad3(o.item.itemId))}</span><span>${esc(o.item.name)}</span>
                 <span class="subtle" style="font-size:12px">${esc(o.item.containerId)}</span></li>`
        )
        .join("");
      list.hidden = !options.length;
      input.setAttribute("aria-expanded", String(!!options.length));
      if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${active}`);
      else input.removeAttribute("aria-activedescendant");
    };
    const search = async () => {
      const q = input.value.trim().toLowerCase();
      if (!q) { options = []; render(); return; }
      const items = await ensureItems();
      const qId = q.replace(/^#/, "");
      const byId = items.filter((i) => String(i.itemId) === String(Number(qId)) || pad3(i.itemId).startsWith(qId));
      const byName = items.filter((i) => i.name?.toLowerCase().includes(q));
      options = [];
      if (withNames) {
        const groups = new Map();
        byName.forEach((i) => groups.set(i.name, (groups.get(i.name) || 0) + 1));
        [...groups].slice(0, 3).forEach(([name, count]) => options.push({ type: "name", name, count }));
      }
      const seen = new Set();
      [...byId, ...byName].forEach((i) => {
        if (seen.has(i.itemId) || options.length >= 9) return;
        seen.add(i.itemId);
        options.push({ type: "item", item: i });
      });
      active = options.length ? 0 : -1;
      render();
    };
    input.addEventListener("input", search);
    input.addEventListener("focus", () => input.value && search());
    input.addEventListener("keydown", (e) => {
      if (list.hidden) return;
      if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % options.length; render(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + options.length) % options.length; render(); }
      else if (e.key === "Enter" && active >= 0) { e.preventDefault(); const o = options[active]; close(); onPick(o); }
      else if (e.key === "Escape") { close(); }
    });
    list.addEventListener("pointerdown", (e) => {
      const li = e.target.closest("li");
      if (!li) return;
      e.preventDefault();
      const o = options[Number(li.dataset.i)];
      close();
      onPick(o);
    });
    input.addEventListener("blur", () => setTimeout(close, 100));
    return { close };
  }

  // ---------------------------------------------------------------------
  // View: Overview
  // ---------------------------------------------------------------------
  async function viewOverview() {
    let s;
    try {
      s = await refreshState();
    } catch (e) {
      $("#ov-zones").innerHTML = errorNotice(e.message);
      return;
    }
    const c = s.counts;
    $("#ov-facts").innerHTML = `
      <span><b>${num(c.containers)}</b> containers in <b>${num(c.zones)}</b> zones</span>
      <span><b>${num(c.itemsPlaced)}</b> items stowed</span>
      <span><b>${num(c.itemsPending)}</b> awaiting placement</span>
      <span><b>${num(c.waste)}</b> flagged as waste</span>`;

    // setup checklist until the station is stocked
    const steps = [
      { done: c.containers > 0, title: "Import containers", body: "Upload the CSV of storage containers on board: IDs, zones and dimensions." },
      { done: c.itemsKnown > 0, title: "Import the cargo manifest", body: "Upload the items arriving on the resupply mission." },
      { done: c.itemsPlaced > 0, title: "Compute placement", body: "Let the planner assign each item a container and position." },
    ];
    if (steps.every((x) => x.done)) {
      $("#ov-setup").innerHTML = "";
    } else {
      const next = steps.findIndex((x) => !x.done);
      $("#ov-setup").innerHTML = `<div class="panel" style="margin-bottom:20px">
        <div class="panel-head"><h2>Get the station stocked</h2>
          <button class="btn btn-sm" type="button" data-action="sample">${icon("file")}Use sample manifest</button></div>
        <ol class="setup-steps">${steps
          .map((x, i) => `<li class="${x.done ? "is-done" : i === next ? "is-next" : ""}">
            <span class="step-dot">${x.done ? icon("check", "icon icon-sm") : i + 1}</span>
            <div><h3>${x.title}</h3><p>${x.body}</p></div>
            ${i === next ? `<a class="btn btn-sm btn-primary" href="#/intake">Start${icon("arrow-right", "icon icon-sm")}</a>` : ""}
          </li>`)
          .join("")}</ol></div>`;
      $("[data-action=sample]", $("#ov-setup")).addEventListener("click", (e) => loadSample(e.currentTarget));
    }

    // zones board
    $("#ov-zones").innerHTML = s.zones.length
      ? s.zones
          .map((z) => {
            const n = z.containers.reduce((a, b) => a + b.itemCount, 0);
            return `<div class="zone-row">
              <div><div class="zone-name">${esc(z.zone)}</div><div class="zone-meta">${plural(z.containers.length, "container")} · ${plural(n, "item")}</div></div>
              <div class="cont-tiles">${z.containers
                .map((ct) => `<button type="button" class="cont-tile" data-cont="${esc(ct.containerId)}" title="${Math.round(ct.fill * 100)}% of volume in use">
                    <span class="cont-tile-top"><span class="cont-tile-id">${esc(ct.containerId)}</span><span class="cont-tile-n">${plural(ct.itemCount, "item")}</span></span>
                    <span class="fill ${ct.fill > 0.75 ? "is-high" : ""}"><i style="width:${Math.max(ct.fill * 100, ct.itemCount ? 2 : 0)}%"></i></span>
                  </button>`)
                .join("")}</div></div>`;
          })
          .join("")
      : emptyState("No containers yet", "Import the station's container list to see zones and capacity here.", `<a class="btn btn-sm" href="#/intake">Go to cargo intake</a>`);
    $$("#ov-zones [data-cont]").forEach((b) => b.addEventListener("click", () => (location.hash = `#/stowage/${encodeURIComponent(b.dataset.cont)}`)));

    // waste & activity in parallel
    const [waste, logs] = await Promise.allSettled([api("/api/waste/identify"), api("/api/logs")]);
    if (waste.status === "fulfilled") {
      const w = waste.value.wasteItems || [];
      $("#ov-waste").innerHTML = w.length
        ? `<ul class="activity">${w
            .slice(0, 6)
            .map((x) => `<li><span class="id mono">#${esc(pad3(x.itemId))}</span><span>${esc(x.name)} <span class="chip crit" style="margin-left:6px">${esc(x.reason)}</span></span></li>`)
            .join("")}</ul>${w.length > 6 ? `<div class="table-foot">and ${w.length - 6} more</div>` : ""}`
        : emptyState("Nothing to dispose of", "Items appear here when they pass their expiry date or run out of uses.");
    } else $("#ov-waste").innerHTML = errorNotice(waste.reason.message);

    if (logs.status === "fulfilled") {
      const l = (logs.value.logs || []).slice(-8).reverse();
      $("#ov-activity").innerHTML = l.length
        ? l.map((x) => `<li><time datetime="${esc(x.timestamp)}">${fmtTime(x.timestamp)}</time><span>${actionLabel(x.actionType)} <span class="subtle">${esc(describeLogItem(x))}</span></span></li>`).join("")
        : `<li><span class="subtle">No activity recorded yet.</span></li>`;
    } else $("#ov-activity").innerHTML = `<li><span class="subtle">${esc(logs.reason.message)}</span></li>`;
  }

  // ---------------------------------------------------------------------
  // View: Intake
  // ---------------------------------------------------------------------
  async function uploadCSV(drop, file) {
    const out = $("[data-role=result]", drop);
    const fileEl = $("[data-role=file]", drop);
    fileEl.innerHTML = `${icon("file", "icon icon-sm")} <span class="mono">${esc(file.name)}</span> <span class="subtle">· ${num(file.size / 1024, 1)} KB</span>`;
    out.innerHTML = `<span class="subtle">Uploading…</span>`;
    const fd = new FormData();
    fd.append("file", file, file.name);
    try {
      const r = await api(drop.dataset.endpoint, { method: "POST", body: fd });
      const n = r.containersImported ?? r.itemsImported ?? 0;
      const kind = drop.dataset.kind;
      const errs = r.errors || [];
      drop.classList.add("is-done");
      out.innerHTML = `${
        n
          ? `<span class="chip ok">${num(n)} ${kind} imported</span>`
          : `<span class="chip warn">No new ${kind}: every ID is already loaded</span>`
      }${errs.length
        ? `<div class="notice warn" style="margin-top:8px">${icon("alert")}<div><b>${errs.length} rows skipped.</b> ${errs
            .slice(0, 3).map((e) => `Row ${e.row}: ${esc(e.message)}`).join("; ")}</div></div>` : ""}`;
      toast(n ? "ok" : "warn", n ? `${num(n)} ${kind} imported` : `No new ${kind} imported`, file.name);
      store.items = null;
      await refreshState();
      updateRunStatus();
      return n;
    } catch (e) {
      out.innerHTML = `<div class="notice crit">${icon("alert")}<div>${esc(e.message)}</div></div>`;
      toast("crit", `Couldn't import ${drop.dataset.kind}`, e.message);
      throw e;
    }
  }

  function bindDrop(drop) {
    const input = $("[data-role=input]", drop);
    input.addEventListener("change", () => input.files[0] && uploadCSV(drop, input.files[0]).catch(() => {}).finally(() => (input.value = "")));
    ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("is-over")));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (!f) return;
      if (!f.name.toLowerCase().endsWith(".csv")) { toast("warn", "That isn't a CSV file", f.name); return; }
      uploadCSV(drop, f).catch(() => {});
    });
  }

  async function loadSample(btn) {
    await withBusy(btn, async () => {
      try {
        for (const [id, file] of [["#drop-containers", "containers.csv"], ["#drop-items", "items.csv"]]) {
          const blob = await (await fetch(`/static/samples/${file}`)).blob();
          await uploadCSV($(id), new File([blob], `sample-${file}`, { type: "text/csv" }));
        }
        if (!location.hash.startsWith("#/intake")) location.hash = "#/intake";
      } catch (_) { /* reported by uploadCSV */ }
    });
  }

  function updateRunStatus() {
    const c = store.state?.counts;
    if (!c) return;
    const btn = $("#run-placement");
    btn.disabled = !(c.containers && c.itemsPending);
    $("#run-status").textContent = !c.containers
      ? "Import containers first."
      : !c.itemsKnown
      ? "Import an items manifest to plan placement."
      : c.itemsPending
      ? `${num(c.itemsPending)} items waiting for a position across ${num(c.containers)} containers.`
      : `All ${num(c.itemsPlaced)} items are stowed. Import another manifest to place more.`;
  }

  const placementState = { rows: [], q: "", sort: "priority", dir: -1 };

  function renderPlacementTable() {
    const ps = placementState;
    const q = ps.q.toLowerCase();
    let rows = ps.rows.filter((r) => !q || r.name?.toLowerCase().includes(q) || pad3(r.itemId).includes(q) || r.containerId.toLowerCase().includes(q) || (r.zone || "").toLowerCase().includes(q));
    const key = {
      id: (r) => Number(r.itemId) || 0,
      name: (r) => r.name || "",
      priority: (r) => r.priority ?? -1,
      container: (r) => r.containerId,
      zone: (r) => (r.zone === r.preferredZone ? 0 : 1),
    }[ps.sort];
    rows.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * ps.dir);
    const shown = rows.slice(0, 300);
    const th = (k, label, cls = "") =>
      `<th class="${cls}"><button type="button" class="th-sort" data-sort="${k}" aria-sort="${ps.sort === k ? (ps.dir > 0 ? "ascending" : "descending") : "none"}">${label}</button></th>`;
    $("#placement-table").innerHTML = `<div class="table-wrap" style="max-height:560px"><table class="table">
      <thead><tr>${th("id", "ID")}${th("name", "Item")}${th("priority", "Priority")}${th("container", "Location")}<th class="num">Size (cm)</th>${th("zone", "Preferred zone")}</tr></thead>
      <tbody>${shown
        .map((r) => {
          const [w, d, h] = dims(r.position);
          const inPref = !r.preferredZone || r.zone === r.preferredZone;
          return `<tr class="is-clickable" data-id="${esc(r.itemId)}"><td class="id">${esc(pad3(r.itemId))}</td><td>${esc(r.name)}</td><td>${prio(r.priority)}</td>
            <td>${locTag(r.zone, r.containerId, r.position)}</td><td class="num mono" style="font-size:12.5px">${w}×${d}×${h}</td>
            <td>${inPref ? `<span class="chip ok">${esc(r.preferredZone || r.zone)}</span>` : `<span class="chip warn" title="Placed outside preferred zone">${esc(r.preferredZone)}</span>`}</td></tr>`;
        })
        .join("")}</tbody></table></div>
      <div class="table-foot"><span>${rows.length > shown.length ? `Showing ${shown.length} of ${num(rows.length)}. Filter to narrow down.` : `${num(rows.length)} items`}</span><span>Select a row to locate the item</span></div>`;
    $$("#placement-table .th-sort").forEach((b) =>
      b.addEventListener("click", () => {
        ps.dir = ps.sort === b.dataset.sort ? -ps.dir : b.dataset.sort === "priority" ? -1 : 1;
        ps.sort = b.dataset.sort;
        renderPlacementTable();
      })
    );
    $$("#placement-table tr[data-id]").forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/retrieve/${encodeURIComponent(tr.dataset.id)}`)));
  }

  async function runPlacement(btn) {
    await withBusy(btn, async () => {
      try {
        const r = await api("/api/placement", { json: {} });
        const secs = parseFloat(String(r.Time_Taken || "0"));
        await Promise.all([refreshState(), refreshItems()]);
        const rows = store.items;
        const outside = rows.filter((x) => x.preferredZone && x.zone !== x.preferredZone).length;
        placementState.rows = rows;
        $("#placement-out").innerHTML = `
          <div class="panel-body" style="border-top:1px solid var(--line); display:grid; gap:14px">
            <div class="facts"><span><b>${num(rows.length)}</b> items stowed</span><span>computed in <b>${num(secs * 1000, 0)} ms</b></span>
              <span><b>${num(rows.length - outside)}</b> in their preferred zone</span>${outside ? `<span><b>${num(outside)}</b> placed elsewhere</span>` : ""}
              ${store.state.counts.itemsPending ? `<span class="chip warn">${num(store.state.counts.itemsPending)} could not be placed</span>` : ""}</div>
            <input class="input" type="search" id="placement-filter" placeholder="Filter by item, ID, container or zone" style="max-width:380px">
          </div>
          <div id="placement-table" style="border-top:1px solid var(--line)"></div>`;
        $("#placement-filter").addEventListener("input", (e) => { placementState.q = e.target.value; renderPlacementTable(); });
        renderPlacementTable();
        updateRunStatus();
        toast("ok", `Placement computed for ${num(rows.length)} items`, `${num(secs * 1000)} ms`);
      } catch (e) {
        toast("crit", "Placement failed", e.message);
      }
    });
  }

  async function viewIntake() {
    try { await refreshState(); } catch (e) { toast("crit", "Couldn't load station state", e.message); }
    updateRunStatus();
    if (!placementState.rows.length && store.state?.counts.itemsPlaced) {
      await refreshItems();
      placementState.rows = store.items;
      $("#placement-out").innerHTML = `<div class="panel-body" style="border-top:1px solid var(--line)">
        <input class="input" type="search" id="placement-filter" placeholder="Filter by item, ID, container or zone" style="max-width:380px"></div>
        <div id="placement-table" style="border-top:1px solid var(--line)"></div>`;
      $("#placement-filter").addEventListener("input", (e) => { placementState.q = e.target.value; renderPlacementTable(); });
      renderPlacementTable();
    }
  }

  // ---------------------------------------------------------------------
  // View: Stowage
  // ---------------------------------------------------------------------
  let currentContainer = null;

  function renderContainerList() {
    const q = $("#cont-filter").value.trim().toLowerCase();
    const zones = (store.state?.zones || [])
      .map((z) => ({ ...z, containers: z.containers.filter((c) => !q || c.containerId.toLowerCase().includes(q) || z.zone.toLowerCase().includes(q)) }))
      .filter((z) => z.containers.length);
    $("#cont-list").innerHTML = zones.length
      ? zones
          .map((z) => `<div class="cont-list-group"><div class="cont-list-zone">${esc(z.zone)}</div>${z.containers
            .map((c) => `<button type="button" data-cont="${esc(c.containerId)}" aria-current="${c.containerId === currentContainer}">
              <span><span class="cl-id">${esc(c.containerId)}</span><span class="cl-n">${plural(c.itemCount, "item")}</span></span>
              <span class="fill ${c.fill > 0.75 ? "is-high" : ""}" title="${Math.round(c.fill * 100)}% full"><i style="width:${c.fill * 100}%"></i></span></button>`)
            .join("")}</div>`)
          .join("")
      : emptyState(q ? "No matches" : "No containers yet", q ? "Try a different container ID or zone." : "Import containers on the Cargo intake page.");
    $$("#cont-list [data-cont]").forEach((b) => b.addEventListener("click", () => (location.hash = `#/stowage/${encodeURIComponent(b.dataset.cont)}`)));
  }

  async function showContainer(id) {
    currentContainer = id;
    renderContainerList();
    const panel = $("#elev-panel"), list = $("#cont-items");
    panel.innerHTML = skeleton(4);
    let r;
    try { r = await api(`/api/containers/${encodeURIComponent(id)}`); }
    catch (e) { panel.innerHTML = errorNotice(e.message); list.hidden = true; return; }
    const { container: c, items } = r;
    const used = items.reduce((a, it) => { const [w, d, h] = dims(it.position); return a + w * d * h; }, 0);
    const fill = used / (c.width * c.depth * c.height);
    panel.innerHTML = `<div class="panel-head"><div><h2><span class="mono">${esc(c.containerId)}</span> · ${esc(c.zone)}</h2>
        <span class="subtle num">${num(c.width)} × ${num(c.depth)} × ${num(c.height)} cm · ${plural(items.length, "item")} · ${Math.round(fill * 100)}% of volume in use</span></div></div>
      <div class="elev-wrap">${items.length ? `<div class="elev-stage">${elevationSVG(c, items)}</div>${elevLegend()}` : emptyState("This container is empty", "Nothing has been placed here yet. It's available for new cargo or as an undocking container.")}</div>`;
    bindElevation(panel, items, (itemId) => (location.hash = `#/retrieve/${encodeURIComponent(itemId)}`));

    list.hidden = !items.length;
    const rows = [...items].sort((a, b) => (startOf(a.position).depth - startOf(b.position).depth) || (b.priority - a.priority));
    list.innerHTML = `<div class="panel-head"><h2>Contents</h2><span class="subtle">Front of container first</span></div>
      <div class="table-wrap" style="max-height:480px"><table class="table">
      <thead><tr><th>ID</th><th>Item</th><th>Start (W, D, H)</th><th class="num">Size (cm)</th><th>Priority</th><th>Expiry</th><th class="num">Uses left</th><th>Status</th></tr></thead>
      <tbody>${rows.map((it) => {
        const s = startOf(it.position); const [w, d, h] = dims(it.position);
        return `<tr class="is-clickable" data-id="${esc(it.itemId)}"><td class="id">${esc(pad3(it.itemId))}</td><td>${esc(it.name)}</td>
          <td class="mono" style="font-size:12.5px">${num(s.width)}, ${num(s.depth)}, ${num(s.height)}</td><td class="num mono" style="font-size:12.5px">${w}×${d}×${h}</td>
          <td>${prio(it.priority)}</td><td>${expiryChip(it.expiryDate)}</td><td class="num">${it.usesLeft ?? "—"}</td><td>${statusChip(it)}</td></tr>`;
      }).join("")}</tbody></table></div>`;
    $$("tr[data-id]", list).forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/retrieve/${encodeURIComponent(tr.dataset.id)}`)));
  }

  async function viewStowage(arg) {
    try { await refreshState(); } catch (e) { $("#cont-list").innerHTML = errorNotice(e.message); return; }
    const all = allContainers();
    const id = arg || currentContainer || all.find((c) => c.itemCount)?.containerId;
    renderContainerList();
    if (id) showContainer(id);
  }

  // ---------------------------------------------------------------------
  // View: Retrieve
  // ---------------------------------------------------------------------
  let lastSearch = null;

  async function locate(query) {
    const out = $("#retrieve-out");
    out.innerHTML = `<div class="panel">${skeleton(5)}</div>`;
    const params = new URLSearchParams(query.type === "name" ? { itemName: query.value } : { itemId: query.value });
    if (store.user) params.set("userId", store.user);
    let r;
    try {
      [r] = await Promise.all([api(`/api/search?${params}`), ensureItems()]);
    } catch (e) {
      out.innerHTML = `<div class="panel">${errorNotice(e.message)}</div>`;
      return;
    }
    if (!r.found) {
      out.innerHTML = `<div class="panel">${emptyState(
        "No stowed item matches",
        `Nothing in the containers matches <b>${esc(query.value)}</b>. Check the ID, or pick a suggestion while typing. Items that haven't been placed yet can't be retrieved.`
      )}</div>`;
      return;
    }
    lastSearch = query;
    const it = r.item;
    const extra = store.itemsById.get(String(it.itemId)) || {};
    const blockers = (r.retrievalSteps || []).filter((s) => s.action !== "retrieve");
    const [w, d, h] = dims(it.position);

    out.innerHTML = `
      <div class="panel" style="margin-bottom:20px"><div class="panel-body found-head">
        <div style="display:grid; gap:8px">
          <div class="found-name">${esc(it.name)} <span class="mono subtle" style="font-size:14px; font-weight:500">#${esc(pad3(it.itemId))}</span></div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center">
            ${locTag(it.zone, it.containerId, it.position)}
            <span class="subtle mono" style="font-size:12.5px">${w}×${d}×${h} cm</span>
            ${extra.priority !== undefined ? prio(extra.priority) : ""}
            ${extra.usesLeft !== undefined && extra.usesLeft !== null ? `<span class="chip ${extra.usesLeft <= 2 ? "warn" : "plain"}">${num(extra.usesLeft)} uses left</span>` : ""}
            ${extra.expiryDate ? expiryChip(extra.expiryDate) : ""}
            ${extra.waste ? `<span class="chip crit">${esc(extra.waste)}</span>` : ""}
          </div>
        </div>
        ${blockers.length
          ? `<span class="chip warn">${blockers.length} item${blockers.length > 1 ? "s" : ""} in the way</span>`
          : `<span class="chip ok">Directly reachable</span>`}
      </div></div>
      <div class="grid-main-side">
        <div class="panel" id="rt-elev">${skeleton(4)}</div>
        <div style="display:grid; gap:20px">
          <div class="panel">
            <div class="panel-head"><h2>Retrieval steps</h2><span class="subtle">${blockers.length} to move</span></div>
            <div class="panel-body"><ol class="steps">
              ${blockers.map((b) => `<li class="is-aside"><div><div class="step-title">Remove ${esc(b.itemName || itemName(b.itemId))} and set it aside</div>
                 <div class="step-sub mono">#${esc(pad3(b.itemId))}${b.position ? ` · at ${num(startOf(b.position).width)}, ${num(startOf(b.position).depth)}, ${num(startOf(b.position).height)}` : ""}</div></div></li>`).join("")}
              <li class="is-retrieve"><div><div class="step-title">Retrieve ${esc(it.name)}</div><div class="step-sub">Pull straight out through the open face of ${esc(it.containerId)}</div></div></li>
              ${[...blockers].reverse().map((b) => `<li><div><div class="step-title">Place ${esc(b.itemName || itemName(b.itemId))} back</div><div class="step-sub mono">#${esc(pad3(b.itemId))}</div></div></li>`).join("")}
            </ol></div>
          </div>

          <form class="panel" id="rt-form">
            <div class="panel-head"><h2>Record retrieval</h2></div>
            <div class="panel-body" style="display:grid; gap:12px">
              <label class="field"><span>Astronaut ID</span><input class="input" id="rt-user" value="${esc(store.user)}" placeholder="e.g. astro-01" required></label>
              <button class="btn btn-primary" type="submit" ${extra.waste || extra.usesLeft === 0 ? "disabled" : ""}>${icon("check")}Mark as retrieved</button>
              ${extra.waste || extra.usesLeft === 0 ? `<p class="subtle" style="font-size:12.5px">This item is waste and can't be used again.</p>` : `<p class="subtle" style="font-size:12.5px">Uses one of the item's remaining uses and logs who took it.</p>`}
            </div>
          </form>

          <details class="panel" id="rt-place">
            <summary class="panel-head" style="cursor:pointer; list-style:none"><h2>Put it back somewhere else</h2>${icon("move", "icon icon-sm")}</summary>
            <form class="panel-body" style="display:grid; gap:12px">
              <label class="field"><span>Container</span><select class="select" id="pl-cont">${allContainers()
                .map((c) => `<option value="${esc(c.containerId)}" ${c.containerId === it.containerId ? "selected" : ""}>${esc(c.containerId)} · ${esc(c.zone)}</option>`).join("")}</select></label>
              <div class="form-row" style="grid-template-columns:repeat(3,1fr)">
                <label class="field"><span>W</span><input class="input num" type="number" id="pl-w" value="0" min="0"></label>
                <label class="field"><span>D</span><input class="input num" type="number" id="pl-d" value="0" min="0"></label>
                <label class="field"><span>H</span><input class="input num" type="number" id="pl-h" value="0" min="0"></label>
              </div>
              <button class="btn" type="submit">${icon("move")}Record new position</button>
            </form>
          </details>
        </div>
      </div>`;

    // elevation with target and blockers marked
    api(`/api/containers/${encodeURIComponent(it.containerId)}`)
      .then((cr) => {
        $("#rt-elev").innerHTML = `<div class="panel-head"><h2>${esc(it.containerId)} from the open face</h2><a class="btn btn-sm btn-ghost" href="#/stowage/${encodeURIComponent(it.containerId)}">Open in map${icon("arrow-right", "icon icon-sm")}</a></div>
          <div class="elev-wrap"><div class="elev-stage">${elevationSVG(cr.container, cr.items, { target: it.itemId, blockers: blockers.map((b) => b.itemId) })}</div>
          ${elevLegend(`<span><span class="swatch" style="background:var(--accent)"></span>Target</span><span><span class="swatch" style="background:#e8a33a"></span>In the way</span>`)}</div>`;
        bindElevation($("#rt-elev"), cr.items, (id) => (location.hash = `#/retrieve/${encodeURIComponent(id)}`));
      })
      .catch((e) => ($("#rt-elev").innerHTML = errorNotice(e.message)));

    $("#rt-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const user = $("#rt-user").value.trim();
      store.user = user;
      localStorage.setItem("bas.user", user);
      await withBusy(e.submitter, async () => {
        try {
          await api("/api/retrieve", { json: { itemId: String(it.itemId), userId: user, timestamp: store.state?.simulatedDate || new Date().toISOString() } });
          await Promise.all([refreshItems(), refreshState()]);
          const after = store.itemsById.get(String(it.itemId));
          toast("ok", `${it.name} retrieved`, after?.usesLeft !== undefined && after?.usesLeft !== null ? `${num(after.usesLeft)} uses left · logged for ${user}` : `Logged for ${user}`);
          locate(lastSearch.type === "name" ? { type: "id", value: String(it.itemId) } : lastSearch);
        } catch (err) {
          toast("crit", "Retrieval not recorded", err.message);
        }
      });
    });

    $("#rt-place form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const cont = $("#pl-cont").value;
      const sw = +$("#pl-w").value, sd = +$("#pl-d").value, sh = +$("#pl-h").value;
      const body = {
        itemId: String(it.itemId), userId: store.user || "unknown", timestamp: store.state?.simulatedDate || new Date().toISOString(),
        containerId: cont,
        position: { startCoordinates: { width: sw, depth: sd, height: sh }, endCoordinates: { width: sw + w, depth: sd + d, height: sh + h } },
      };
      await withBusy(e.submitter, async () => {
        try {
          const r2 = await api("/api/place", { json: body });
          if (r2 && r2.success) { toast("ok", `${it.name} moved to ${cont}`); store.items = null; }
          else toast("warn", "The server didn't record the new position", "Manual placement isn't implemented in the backend yet.");
        } catch (err) {
          toast("crit", "Couldn't record the new position", err.message);
        }
      });
    });
  }

  function viewRetrieve(arg) {
    ensureItems().catch(() => {});
    refreshState().catch(() => {});
    if (arg) {
      $("#search-q").value = pad3(arg);
      locate({ type: "id", value: String(arg) });
    } else {
      setTimeout(() => $("#search-q").focus(), 0);
    }
  }

  // ---------------------------------------------------------------------
  // View: Waste & return
  // ---------------------------------------------------------------------
  async function loadWaste() {
    const el = $("#waste-list");
    el.innerHTML = skeleton(3);
    try {
      const [r] = await Promise.all([api("/api/waste/identify"), ensureItems()]);
      const w = r.wasteItems || [];
      $("#waste-count").textContent = w.length ? plural(w.length, "item") : "";
      el.innerHTML = w.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>ID</th><th>Item</th><th>Reason</th><th>Location</th><th class="num">Mass</th></tr></thead><tbody>${w
            .map((x) => `<tr class="is-clickable" data-id="${esc(x.itemId)}"><td class="id">${esc(pad3(x.itemId))}</td><td>${esc(x.name)}</td>
              <td><span class="chip crit">${esc(x.reason)}</span></td><td>${locTag(store.itemsById.get(String(x.itemId))?.zone, x.containerId, x.position)}</td>
              <td class="num">${num(store.itemsById.get(String(x.itemId))?.mass, 1)} kg</td></tr>`)
            .join("")}</tbody></table></div>`
        : emptyState(
            "No waste on board",
            "Items land here when they pass their expiry date or run out of uses. Move the mission clock forward to see it happen.",
            `<a class="btn btn-sm" href="#/simulate">${icon("clock")}Open time simulation</a>`
          );
      $$("tr[data-id]", el).forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/retrieve/${encodeURIComponent(tr.dataset.id)}`)));
      refreshState().catch(() => {});
    } catch (e) {
      el.innerHTML = errorNotice(e.message);
    }
  }

  async function viewWaste() {
    try { await refreshState(); } catch (_) { /* shown in list */ }
    const sel = $("#rp-container");
    const current = sel.value;
    const conts = allContainers().sort((a, b) => a.itemCount - b.itemCount);
    sel.innerHTML = conts.length
      ? conts.map((c) => `<option value="${esc(c.containerId)}">${esc(c.containerId)} · ${esc(c.zone)} · ${plural(c.itemCount, "item")}</option>`).join("")
      : `<option value="">No containers loaded</option>`;
    if (current) sel.value = current;
    if (!$("#rp-date").value && store.state) $("#rp-date").value = isoDay(parseDate(store.state.simulatedDate));
    loadWaste();
  }

  async function generateReturnPlan(e) {
    e.preventDefault();
    const out = $("#return-out");
    const body = { undockingContainerId: $("#rp-container").value, undockingDate: $("#rp-date").value, maxWeight: Number($("#rp-weight").value) };
    await withBusy(e.submitter, async () => {
      try {
        const r = await api("/api/waste/return-plan", { json: body });
        await ensureItems();
        const m = r.returnManifest || {};
        const plan = r.returnPlan || [];
        const ratio = body.maxWeight ? Math.min((m.totalWeight || 0) / body.maxWeight, 1) : 0;
        out.innerHTML = `<div class="panel">
          <div class="panel-head"><div><h2>Return manifest · <span class="mono">${esc(m.undockingContainerId)}</span></h2>
            <span class="subtle">Undocking ${fmtDate(m.undockingDate)}</span></div>
            <button class="btn btn-primary" type="button" id="rp-complete">${icon("undock")}Confirm undocking</button></div>
          <div class="panel-body" style="display:grid; gap:12px; border-bottom:1px solid var(--line)">
            <div class="facts"><span><b>${num((m.returnItems || []).length)}</b> waste ${(m.returnItems || []).length === 1 ? "item" : "items"}</span>
              <span><b>${num(m.totalWeight, 1)}</b> of ${num(body.maxWeight)} kg</span><span><b>${num((m.totalVolume || 0) / 1000, 1)}</b> litres</span></div>
            <div class="fill ${ratio > 0.9 ? "is-high" : ""}" style="height:6px; max-width:420px" title="Weight against limit"><i style="width:${ratio * 100}%"></i></div>
          </div>
          ${plan.length
            ? `<div class="table-wrap"><table class="table"><thead><tr><th class="num" style="width:64px">Step</th><th>Item</th><th style="width:140px">From</th><th style="width:40px"></th><th style="width:140px">To</th></tr></thead><tbody>${plan
                .map((p) => `<tr><td class="num">${p.step}</td><td>${esc(p.itemName)} <span class="id">#${esc(pad3(p.itemId))}</span></td>
                  <td class="mono">${esc(p.fromContainer)}</td><td>${icon("arrow-right", "icon icon-sm")}</td><td class="mono">${esc(p.toContainer)}</td></tr>`)
                .join("")}</tbody></table></div>`
            : emptyState("Nothing to move", "No waste fits this module under the weight limit, or there's no waste on board.")}
        </div>`;
        $("#rp-complete").addEventListener("click", async (ev) => {
          await withBusy(ev.currentTarget, async () => {
            try {
              const c = await api("/api/waste/complete-undocking", { json: { undockingContainerId: body.undockingContainerId, timestamp: store.state?.simulatedDate } });
              toast("ok", `Undocking of ${body.undockingContainerId} confirmed`, c.itemsRemoved !== null && c.itemsRemoved !== undefined ? `${num(c.itemsRemoved)} items removed` : "The server didn't report how many items were removed.");
              loadWaste();
            } catch (err) {
              toast("crit", "Undocking not confirmed", err.message);
            }
          });
        });
      } catch (err) {
        out.innerHTML = `<div class="panel">${errorNotice(`Couldn't build a return plan: ${err.message}`)}</div>`;
      }
    });
  }

  // ---------------------------------------------------------------------
  // View: Simulation
  // ---------------------------------------------------------------------
  const simTokens = new Map(); // id -> name
  const simHistory = [];

  function renderTokens() {
    const wrap = $("#sim-tokens");
    $$(".token", wrap).forEach((t) => t.remove());
    const input = $("#sim-item-q");
    [...simTokens].forEach(([id, name]) => {
      const t = document.createElement("span");
      t.className = "token";
      t.innerHTML = `${esc(name)} <span class="mono">#${esc(pad3(id))}</span><button type="button" aria-label="Remove ${esc(name)}">${icon("x", "icon icon-sm")}</button>`;
      t.querySelector("button").addEventListener("click", () => { simTokens.delete(id); renderTokens(); });
      wrap.insertBefore(t, input);
    });
  }

  function renderSimClock() {
    const d = parseDate(store.state?.simulatedDate);
    $("#sim-date").textContent = d ? fmtDate(store.state.simulatedDate) : "—";
    $("#sim-weekday").textContent = d ? d.toLocaleDateString("en-GB", { weekday: "long" }) : "";
  }

  function renderSimHistory() {
    const el = $("#sim-history");
    if (!simHistory.length) { el.innerHTML = `<li><span class="subtle">No days simulated yet.</span></li>`; return; }
    el.innerHTML = simHistory
      .map((h) => {
        const chips = [
          ...h.used.map((id) => `<span class="chip warn">${esc(itemName(id))} · out of uses</span>`),
          ...h.expired.map((id) => `<span class="chip crit">${esc(itemName(id))} · expired</span>`),
        ];
        return `<li><div class="tl-head"><span><b>+${h.days} day${h.days > 1 ? "s" : ""}</b> to ${fmtDate(h.to)}${h.items ? ` <span class="subtle">· ${plural(h.items, "item")} used daily</span>` : ""}</span>
          <span class="subtle">${chips.length ? `${plural(chips.length, "item")} became waste` : "No new waste"}</span></div>${chips.length ? `<div class="tl-body">${chips.join("")}</div>` : ""}</li>`;
      })
      .join("");
  }

  async function simulate(days, btn) {
    days = Math.max(1, Math.min(3650, Math.round(days) || 1));
    await withBusy(btn, async () => {
      try {
        const r = await api("/api/simulate/day", { json: { numOfDays: days, itemsToBeUsedPerDay: [...simTokens.keys()].map(String) } });
        await Promise.all([refreshState(), refreshItems()]);
        const used = r.changes?.itemsUsed || [], expired = r.changes?.itemsExpired || [];
        simHistory.unshift({ days, to: r.newDate, used, expired, items: simTokens.size });
        renderSimClock();
        renderSimHistory();
        const n = used.length + expired.length;
        toast(n ? "warn" : "ok", `Advanced to ${fmtDate(r.newDate)}`, n ? `${plural(n, "item")} became waste` : "No new waste");
      } catch (e) {
        toast("crit", "Simulation failed", e.message);
      }
    });
  }

  async function viewSimulate() {
    try { await refreshState(); } catch (e) { toast("crit", "Couldn't load the mission clock", e.message); }
    renderSimClock();
    renderSimHistory();
    renderTokens();
    ensureItems().catch(() => {});
  }

  // ---------------------------------------------------------------------
  // View: Log
  // ---------------------------------------------------------------------
  const ACTIONS = {
    placement: ["Placement", "info"], retrieve: ["Retrieval", "accent"], retrieval: ["Retrieval", "accent"],
    search: ["Search", "plain"], import: ["Import", "ok"], export: ["Export", "plain"],
    simulation: ["Simulation", "warn"], disposal: ["Disposal", "crit"], rearrangement: ["Rearrangement", "info"],
  };
  const actionLabel = (t) => { const [l, c] = ACTIONS[t] || [t, "plain"]; return `<span class="chip ${c}">${esc(l)}</span>`; };
  const describeLogItem = (x) => {
    const id = String(x.itemId ?? "");
    if (/^\d+$/.test(id)) return `${itemName(id)} #${pad3(id)}`;
    return id.replace(/_/g, " ");
  };
  const describeDetails = (d) =>
    Object.entries(d || {})
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `<span class="subtle">${esc(k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase())}</span> ${esc(typeof v === "object" ? JSON.stringify(v) : String(v).match(/^\d{4}-\d\d-\d\dT/) ? `${fmtDate(v)} ${fmtTime(v)}` : v)}`)
      .join(" · ");

  async function loadLogs() {
    const out = $("#log-out");
    out.innerHTML = skeleton(4);
    const p = new URLSearchParams();
    if ($("#lg-start").value) p.set("startDate", `${$("#lg-start").value}T00:00:00`);
    if ($("#lg-end").value) p.set("endDate", `${$("#lg-end").value}T23:59:59`);
    if ($("#lg-action").value) p.set("actionType", $("#lg-action").value);
    if ($("#lg-item").value.trim()) p.set("itemId", $("#lg-item").value.trim());
    if ($("#lg-user").value.trim()) p.set("userId", $("#lg-user").value.trim());
    try {
      const [r] = await Promise.all([api(`/api/logs?${p}`), ensureItems().catch(() => [])]);
      const logs = (r.logs || []).slice().reverse();
      const shown = logs.slice(0, 400);
      out.innerHTML = logs.length
        ? `<div class="table-wrap" style="max-height:calc(100dvh - 330px)"><table class="table"><thead><tr><th>When</th><th>Action</th><th>Item</th><th>User</th><th>Details</th></tr></thead><tbody>${shown
            .map((x) => `<tr><td style="white-space:nowrap; font-variant-numeric:tabular-nums">${fmtDate(x.timestamp)} <span class="subtle">${fmtTime(x.timestamp)}</span></td><td>${actionLabel(x.actionType)}</td>
              <td>${esc(describeLogItem(x))}</td><td class="mono" style="font-size:12.5px">${esc(x.userId)}</td><td style="font-size:13px">${describeDetails(x.details)}</td></tr>`)
            .join("")}</tbody></table></div><div class="table-foot"><span>${logs.length > shown.length ? `Newest ${shown.length} of ${num(logs.length)} entries` : `${num(logs.length)} entries`}</span><span>Newest first</span></div>`
        : emptyState(p.toString() ? "No entries match these filters" : "Nothing logged yet", p.toString() ? "Widen the date range or clear a filter." : "Imports, placements, searches, retrievals and simulations are recorded here as they happen.");
    } catch (e) {
      out.innerHTML = errorNotice(e.message);
    }
  }

  // ---------------------------------------------------------------------
  // View: Problem statement (table of contents + scroll spy)
  // ---------------------------------------------------------------------
  let spy = null;
  function viewProblem() {
    if (spy) return;
    const links = $$(".toc a");
    const map = new Map(links.map((a) => [a.getAttribute("href").slice(1), a]));
    spy = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            links.forEach((a) => a.classList.remove("is-active"));
            map.get(en.target.id)?.classList.add("is-active");
          }
        });
      },
      { rootMargin: "0px 0px -70% 0px" }
    );
    $$("#doc-body h2[id]").forEach((h) => spy.observe(h));
  }

  // ---------------------------------------------------------------------
  // Router
  // ---------------------------------------------------------------------
  const ROUTES = {
    overview: viewOverview, intake: viewIntake, stowage: viewStowage, retrieve: viewRetrieve,
    waste: viewWaste, simulate: viewSimulate, log: loadLogs, problem: viewProblem,
  };
  const TITLES = {
    overview: "Overview", intake: "Cargo intake", stowage: "Stowage map", retrieve: "Find & retrieve",
    waste: "Waste & return", simulate: "Time simulation", log: "Activity log", problem: "Problem statement",
  };

  function route() {
    const h = location.hash;
    if (h && !h.startsWith("#/")) return; // in-page anchors (problem statement TOC)
    const [name, arg] = h.replace(/^#\//, "").split("/");
    const view = ROUTES[name] ? name : "overview";
    $$(".view").forEach((v) => v.classList.toggle("is-active", v.id === `view-${view}`));
    $$(".nav a").forEach((a) => (a.dataset.route === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    document.title = `${TITLES[view]} · BAS Stowage`;
    closeNav();
    hideTip();
    window.scrollTo({ top: 0 });
    ROUTES[view](arg ? decodeURIComponent(arg) : undefined);
  }

  // mobile navigation
  const shell = $("#shell");
  function closeNav() { shell.classList.remove("nav-open"); $("#nav-toggle").setAttribute("aria-expanded", "false"); }
  $("#nav-toggle").addEventListener("click", () => {
    const open = !shell.classList.contains("nav-open");
    shell.classList.toggle("nav-open", open);
    $("#nav-toggle").setAttribute("aria-expanded", String(open));
  });
  $("#scrim").addEventListener("click", closeNav);
  document.addEventListener("keydown", (e) => e.key === "Escape" && closeNav());

  // ---------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------
  $$(".drop").forEach(bindDrop);
  $("#load-sample").addEventListener("click", (e) => loadSample(e.currentTarget));
  $("#run-placement").addEventListener("click", (e) => runPlacement(e.currentTarget));
  $("#cont-filter").addEventListener("input", renderContainerList);

  // retrieve search
  typeahead($("#search-q"), $("#search-suggest"), {
    withNames: true,
    onPick: (o) => {
      if (o.type === "name") { $("#search-q").value = o.name; locate({ type: "name", value: o.name }); }
      else { $("#search-q").value = `${pad3(o.item.itemId)} · ${o.item.name}`; history.replaceState(null, "", `#/retrieve/${encodeURIComponent(o.item.itemId)}`); locate({ type: "id", value: String(o.item.itemId) }); }
    },
  });
  $("#search-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = $("#search-q").value.trim();
    if (!q) return;
    const items = await ensureItems().catch(() => []);
    const idPart = q.split("·")[0].trim().replace(/^#/, "");
    if (/^\d+$/.test(idPart)) return locate({ type: "id", value: String(Number(idPart)) });
    const exact = items.find((i) => i.name?.toLowerCase() === q.toLowerCase());
    locate({ type: "name", value: exact ? exact.name : q });
  });

  // simulation
  typeahead($("#sim-item-q"), $("#sim-suggest"), {
    onPick: (o) => { simTokens.set(String(o.item.itemId), o.item.name); $("#sim-item-q").value = ""; renderTokens(); },
  });
  $("#sim-next").addEventListener("click", (e) => simulate(1, e.currentTarget));
  $("#sim-ff").addEventListener("click", (e) => simulate(Number($("#sim-days").value), e.currentTarget));
  $$("[data-action=next-day]").forEach((b) =>
    b.addEventListener("click", async (e) => {
      await simulate(1, e.currentTarget);
      const active = location.hash.replace(/^#\//, "").split("/")[0] || "overview";
      if (active === "overview") viewOverview();
      if (active === "waste") loadWaste();
    })
  );

  // waste
  $("#waste-refresh").addEventListener("click", loadWaste);
  $("#return-form").addEventListener("submit", generateReturnPlan);

  // log
  $("#log-form").addEventListener("submit", (e) => { e.preventDefault(); loadLogs(); });
  $("#log-form").addEventListener("reset", () => setTimeout(loadLogs, 0));

  // problem statement in-page links scroll without leaving the route
  $$(".toc a, #doc-body a[href^='#ps-']").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );

  window.addEventListener("hashchange", route);
  route();
})();
