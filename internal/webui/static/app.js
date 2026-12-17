"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // The window made for adding torrents (the desktop app opens it for a .torrent or magnet link from outside) is this
  // same page with ?window=add: only the dialog for adding, no list, no polling of the torrents.
  const ADD_WINDOW = document.documentElement.dataset.window === "add";
  if (ADD_WINDOW) document.title = "Добавить раздачу — Equinox";
  // ---------- token ----------
  // The key comes, in this order, from the desktop window (injected before the page loads), from
  // the link that was opened (#token=...), from what this browser remembered. Each step stands
  // alone: a storage or history error must never lose a key that was already found.
  let token = "";
  if (typeof window.__equinoxToken === "string") token = window.__equinoxToken;
  const fromLink = location.hash.match(/token=([0-9a-f]+)/i);
  // the Linux program's tray asks for the settings with a link that also carries the key: "#token=...&settings"
  const linkSettings = !!fromLink && /&settings$/.test(location.hash);
  if (!token && fromLink) token = fromLink[1];
  if (token) { try { localStorage.setItem("token", token); } catch (_) {} }
  else { try { token = localStorage.getItem("token") || ""; } catch (_) {} }
  if (fromLink) { try { history.replaceState(null, "", location.pathname); } catch (_) {} }

  async function api(method, path, body) {
    const opt = { method, headers: { Authorization: "Bearer " + token } };
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.body = JSON.stringify(placePaths(body, realPath)); opt.headers["Content-Type"] = "application/json"; }
    const res = await fetch(placeQuery(path), opt);
    if (res.status === 401) { askToken(); throw new Error("Нет доступа"); }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(window.__trCode(data && data.code, data && data.args, (data && data.error) || res.statusText));
    return placePaths(data, showPath);
  }

  // A server on another machine (Umbrel, behind its proxy) cannot show its files in a file manager anyone would see:
  // "Показать в Проводнике" is not offered there, nor is it what a double click does.
  const REMOTE = !!window.__equinoxRemote;
  if (REMOTE) $("btn-open").hidden = true;

  // ---------- copying ----------
  // The browser lends its clipboard to a page only over HTTPS or from localhost: on Umbrel the page comes by plain
  // http://umbrel.local:9095, navigator.clipboard is missing there and every "copy" failed. The old way, a selected
  // text field and execCommand("copy"), still works there while the click that asked for it is fresh.
  async function copyText(text) {
    if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return; } catch (_) { /* try the old way */ }
    }
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
    // inside an open modal dialog: elsewhere the dialog keeps the focus and nothing is selected
    (document.querySelector("dialog[open]") || document.body).appendChild(ta);
    ta.focus(); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    if (!ok) throw new Error("copy failed");
  }

  // ---------- folders by the names of the system around (Umbrel) ----------
  // A server in a container is given a few folders (see -place): Umbrel's Downloads is /downloads inside it. The page
  // shows every path by the name the system shows it under ("Downloads/Equinox/complete", as in Umbrel's Files) and
  // turns it back when sending. Only the fields that hold paths are touched: a label named "Downloads" stays a label.
  const PLACES = (window.__equinoxPlaces || []).map((p) => ({ name: p.name, path: p.path.replace(/[\\/]+$/, "") || "/", sep: p.path.includes("\\") ? "\\" : "/" }));
  const PATH_KEYS = new Set(["dataDir", "moveCompletedDir", "watchDir", "torrentCopyDir", "labelPaths", "labels", "savePath",
    "moveDone", "copyPath", "moveTo", "moveDir", "path", "paths", "parent", "source", "output"]);
  const PATH_LISTS = new Set(["paths"]); // fields that are lists of paths (several .torrent files from the server)
  function showPath(p) {
    if (typeof p !== "string") return p;
    for (const pl of [...PLACES].sort((a, b) => b.path.length - a.path.length)) {
      if (p === pl.path) return pl.name;
      if (p.startsWith(pl.path + pl.sep)) return pl.name + p.slice(pl.path.length).split(pl.sep).join("/");
    }
    return p;
  }
  function realPath(p) {
    if (typeof p !== "string") return p;
    const t = p.trim();
    for (const pl of [...PLACES].sort((a, b) => b.name.length - a.name.length)) {
      if (t === pl.name) return pl.path;
      if (t.startsWith(pl.name + "/")) return pl.path + t.slice(pl.name.length).split("/").join(pl.sep);
    }
    return p;
  }
  function placePaths(v, conv) {
    if (!PLACES.length || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x) => placePaths(x, conv));
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (!PATH_KEYS.has(k)) out[k] = placePaths(x, conv);
      else if (typeof x === "string") out[k] = conv(x);
      else if (PATH_LISTS.has(k) && Array.isArray(x)) out[k] = x.map((s) => conv(s));
      else if (x && typeof x === "object" && !Array.isArray(x)) out[k] = Object.fromEntries(Object.entries(x).map(([n, s]) => [n, conv(s)])); // label -> folder
      else out[k] = placePaths(x, conv);
    }
    return out;
  }
  function placeQuery(url) { // the folder asked of the picker travels in the address
    if (!PLACES.length) return url;
    const i = url.indexOf("?path=");
    return i < 0 ? url : url.slice(0, i) + "?path=" + encodeURIComponent(realPath(decodeURIComponent(url.slice(i + 6))));
  }

  // ---------- language ----------
  // i18n.js decides the language and, in English, translates the texts the page shows. What it cannot do is here: the
  // numbers, units and dates that are put together from pieces are made in the language of the page.
  const EN = window.__lang === "en";
  const L = (ru, en) => (EN ? en : ru); // a word or a unit in the language of the page
  const LOCALE = EN ? (/^en/i.test(navigator.language || "") ? navigator.language : "en-US") : "ru-RU";

  // ---------- formatting ----------
  const fmtHours = (min) => (min % 60 === 0 ? min / 60 : (min / 60).toFixed(1)) + " " + L("ч", "h");
  function fmtDuration(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    const D = L("д", "d"), H = L("ч", "h"), M = L("мин", "min");
    return d ? `${d} ${D} ${h} ${H}` : h ? `${h} ${H} ${m} ${M}` : `${m} ${M}`;
  }
  const units = [L("Б", "B"), L("КБ", "KB"), L("МБ", "MB"), L("ГБ", "GB"), L("ТБ", "TB")];
  function bytes(n) {
    if (!n) return "0 " + units[0];
    let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)) + " " + units[i];
  }
  // "Not enough disk space" (core.noSpace): the server gives the byte counts and the sizes are written here, in the
  // units of the list and with the Russian decimal comma. Any other code goes to the dictionary as before.
  const sizeText = (n) => (EN ? bytes(n) : bytes(n).replace(".", ","));
  function noSpaceText(code, args) {
    if (code !== "disk.no_space" && code !== "disk.no_space_others" && code !== "move.no_space") return "";
    const [a, b, c] = (args || []).map(Number), others = code === "disk.no_space_others";
    const need = others ? a + b : a, free = others ? c : b;
    if (!(need >= 0 && free >= 0)) return "";
    const head = `На диске не хватает ${sizeText(Math.max(0, need - free))} (нужно ${sizeText(need)}, `;
    if (code === "move.no_space") return head + `свободно в целевой папке ${sizeText(free)})`;
    return head + `свободно ${sizeText(free)})` + (others ? `, считая ${sizeText(b)} для других активных раздач на этом диске` : "");
  }
  const trCodeOf = window.__trCode;
  window.__trCode = (code, args, message) => noSpaceText(code, args) || trCodeOf(code, args, message);
  const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s); // a sentence after "«…»: " in a toast
  // Speeds are shown in bytes per second (binary prefixes, as sizes) or, by the setting, in bits per second
  // (decimal prefixes, as networks count them).
  const bitsMode = () => !!(typeof settings !== "undefined" && settings && settings.speedUnit === "bits");
  function bitrate(n) {
    const units = EN ? ["b/s", "Kb/s", "Mb/s", "Gb/s"] : ["б/с", "Кб/с", "Мб/с", "Гб/с"];
    let v = n * 8, i = 0;
    while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
    return (i === 0 || v >= 100 ? v.toFixed(0) : v.toFixed(1)) + " " + units[i];
  }
  const speed = (n) => (n > 0 ? (bitsMode() ? bitrate(n) : bytes(n) + L("/с", "/s")) : "—");
  const speedZero = () => (bitsMode() ? L("0 б/с", "0 b/s") : L("0 Б/с", "0 B/s"));
  // Speed limits are stored in KiB/s. Each one is shown and typed in a unit of its own: КБ/с, МБ/с (binary, as sizes),
  // Кбит/с, Мбит/с (decimal, as networks count; 1 KiB/s = 8.192 kbit/s). A limit whose unit was never chosen follows
  // the general choice of bytes or bits. A field that was not touched keeps the stored value as it is, so saving
  // never shifts a limit by rounding.
  const LIMIT_KEYS = ["down", "up", "altDown", "altUp"];
  const LIMIT_CFG = { down: "downLimitKBps", up: "upLimitKBps", altDown: "altDownLimitKBps", altUp: "altUpLimitKBps" };
  const KIB_PER = { KB: 1, MB: 1024, kbit: 1000 / 8192, Mbit: 1e6 / 8192 }; // KiB/s in one of the unit
  const LIMIT_LABEL = EN ? { KB: "KB/s", MB: "MB/s", kbit: "Kbit/s", Mbit: "Mbit/s" } : { KB: "КБ/с", MB: "МБ/с", kbit: "Кбит/с", Mbit: "Мбит/с" };
  const limitDefault = (bits) => (bits ? "kbit" : "KB");
  const limitUnit = (bits) => LIMIT_LABEL[limitDefault(bits)];
  // The list of a limit has two units: the general choice of bytes or bits says which. A unit saved from the other
  // pair becomes the one of the same size (kilo or mega) in this pair.
  const LIMIT_UNITS = { bytes: ["KB", "MB"], bits: ["kbit", "Mbit"] };
  const limitIsBits = (unit) => unit === "kbit" || unit === "Mbit";
  const limitFamily = (unit, bits) => (bits ? { KB: "kbit", MB: "Mbit" } : { kbit: "KB", Mbit: "MB" })[unit] || unit;
  const limitUnitOf = (key, bits) => { const saved = settings && settings.limitUnits && settings.limitUnits[key]; return saved ? limitFamily(saved, bits) : limitDefault(bits); };
  function limitNum(x) { const d = x >= 100 ? 0 : x >= 10 ? 1 : 2; return String(Number(x.toFixed(d))); }
  const limitShow = (kib, unit) => limitNum(kib / KIB_PER[unit]);
  // a limit above zero never rounds down to "no limit"
  const limitStore = (v, unit) => (v > 0 ? Math.max(1, Math.round(v * KIB_PER[unit])) : 0);
  // "12 МБ/с", or "∞" for no limit
  const limitText = (kib, key, bits) => { const u = limitUnitOf(key, bits); return kib ? `${limitShow(kib, u)} ${LIMIT_LABEL[u]}` : "∞"; };
  // a limit field remembers the stored value; `dirty` says the person changed what it shows. Its unit is the select
  // next to it (id + "-u"), when there is one; `chosen` says the person picked that unit rather than getting the default.
  function limitFill(id, kib, unit) {
    const el = $(id), u = $(id + "-u");
    el.dataset.kib = String(kib || 0); delete el.dataset.dirty; el.value = limitShow(kib || 0, unit);
    if (u) {
      const family = limitIsBits(unit) ? "bits" : "bytes";
      if (u.dataset.family !== family) { u.innerHTML = LIMIT_UNITS[family].map((k) => `<option value="${k}">${LIMIT_LABEL[k]}</option>`).join(""); u.dataset.family = family; }
      u.value = unit; u.dataset.unit = unit;
    }
  }
  function limitRead(id, unit) { const el = $(id); return el.dataset.dirty ? limitStore(Number(el.value) || 0, unit) : Number(el.dataset.kib || 0); }
  // the fields with their units: what is typed stays the same limit when the unit is picked anew
  function limitBind(ids) {
    for (const id of ids) {
      $(id).addEventListener("input", () => { $(id).dataset.dirty = "1"; });
      const u = $(id + "-u");
      u.addEventListener("change", () => { const kib = limitRead(id, u.dataset.unit); u.dataset.chosen = "1"; limitFill(id, kib, u.value); });
    }
  }
  // shows the four limits of a window; the unit is the one saved for the limit, else the general one
  function limitFillAll(ids, bits, src = settings) {
    LIMIT_KEYS.forEach((key, i) => {
      const saved = src.limitUnits && src.limitUnits[key], u = $(ids[i] + "-u");
      if (saved) u.dataset.chosen = "1"; else delete u.dataset.chosen;
      limitFill(ids[i], src[LIMIT_CFG[key]], saved ? limitFamily(saved, bits) : limitDefault(bits));
    });
  }
  const limitReadAll = (ids) => Object.fromEntries(LIMIT_KEYS.map((key, i) => [LIMIT_CFG[key], limitRead(ids[i], $(ids[i] + "-u").value)]));
  // what to save: the unit of the limits the person chose one for; the others follow the general choice
  const limitUnitsOf = (ids) => Object.fromEntries(LIMIT_KEYS.map((key, i) => [key, $(ids[i] + "-u").dataset.chosen ? $(ids[i] + "-u").value : ""]));
  // the general choice changed: every limit goes to the pair of units of the new choice, the same limit, the same size of unit
  function limitFollow(ids, bits) {
    for (const id of ids) { const u = $(id + "-u"); limitFill(id, limitRead(id, u.dataset.unit), u.dataset.chosen ? limitFamily(u.value, bits) : limitDefault(bits)); }
  }
  // the first-run wizard has no unit selects: its two limits are in the unit of its own choice of bytes or bits
  function limitFillPlain(id, kib, bits) { const el = $(id); el.dataset.kib = String(kib || 0); delete el.dataset.dirty; el.value = limitShow(kib || 0, limitDefault(bits)); }
  const limitReadPlain = (id, bits) => limitRead(id, limitDefault(bits));
  function limitRefitPlain(ids, oldBits, newBits) { for (const id of ids) limitFillPlain(id, limitReadPlain(id, oldBits), newBits); }
  const limitFieldsDirty = (ids) => { for (const id of ids) $(id).addEventListener("input", () => { $(id).dataset.dirty = "1"; }); };
  // "Без ограничения": a box under a speed limit (id + "-nl") instead of "0 — no limit". Ticked, the field rests,
  // empty; cleared, it wants a limit above zero and gets back the number it had. The settings keep 0 for no limit.
  function nolimApply(id, focus) {
    const off = $(id + "-nl").checked, el = $(id), u = $(id + "-u");
    el.disabled = off; if (u) u.disabled = off;
    if (off) { if (Number(el.value) > 0) el.dataset.keep = el.value; el.value = ""; return; }
    if (!el.value && el.dataset.keep) { el.value = el.dataset.keep; el.dataset.dirty = "1"; }
    if (focus) el.focus();
  }
  // after a field was filled with a stored limit: the box is ticked for 0
  function nolimSet(id, kib) { delete $(id).dataset.keep; $(id + "-nl").checked = !kib; nolimApply(id, false); }
  for (const id of ["lp-down", "lp-up", "lp-adown", "lp-aup", "wz-down", "wz-up"]) $(id + "-nl").addEventListener("change", () => nolimApply(id, true));
  // the limit to save: 0 for a ticked box, null for a cleared one with no limit above zero in the field
  function nolimRead(id, read) { if ($(id + "-nl").checked) return 0; const v = read(); return v > 0 ? v : null; }
  const NOLIM_ASK = () => L("Укажите ограничение больше нуля или отметьте «Без ограничения»", "Enter a limit above zero or tick “No limit”");



  // ---------- state ----------
  let torrents = [], settings = null, stats = null, port = null, files = [], dataLoaded = false;
  const sel = new Set();          // hashes of the selected rows
  let anchor = null;              // where a Shift-range starts
  let shownHashes = [];           // hashes of the rows on screen, in display order

  // Actions apply only to selected rows that are visible: a filter must never make an action
  // reach torrents the user cannot see.
  const chosen = () => torrents.filter((t) => sel.has(t.hash) && shownHashes.includes(t.hash));
  const cur = () => { const c = chosen(); return c.length === 1 ? c[0] : undefined; };

  // ---------- sorting ----------
  // ---------- columns of the list ----------
  // What the list shows is the user's choice: right-click the header to switch columns on and off,
  // drag a header to move a column. The choice is remembered by this browser or window.
  const fmtEta = (sec) => {
    if (!isFinite(sec)) return "∞";
    const D = L("д", "d"), H = L("ч", "h"), M = L("мин", "min");
    if (sec < 60) return "< 1 " + M;
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    return d ? `${d} ${D} ${h} ${H}` : h ? `${h} ${H} ${m} ${M}` : `${m} ${M}`;
  };
  const etaOf = (t) => (t.progress >= 1 || !t.hasMetadata ? Infinity : t.downRate > 0 ? (t.size - t.done) / t.downRate : Infinity);
  const dateOf = (s) => (s && !s.startsWith("0001") ? Date.parse(s) : 0);
  const shortDate = (s) => (dateOf(s) ? new Date(s).toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric" }) : "—");
  const meta = (t, v) => (t.hasMetadata ? v : "—");
  let queuePos = new Map();
  // green while downloading, blue while seeding, yellow while files are being checked, grey when stopped
  const barState = (t) => ((t.checking || t.checkQueued > 0) ? "check" : (t.paused || t.seedQueued > 0) ? "paused" : t.progress >= 1 ? "seed" : "down");
  // The progress bar carries the status text and the percentage inside it. The text is drawn twice,
  // dark over the empty part and light over the filled part, so it reads wherever the fill ends.
  function progressBar(t) {
    // while the files are checked the bar follows the check (the share of the torrent's size checked), not what is downloaded
    const st = stateOf(t), pct = (t.checking ? t.checkProgress || 0 : t.progress) * 100, kind = t.error ? "bad" : barState(t);
    let text = st.text;
    if (t.progress < 1 && !t.error && !t.checkQueued && !text.includes("%")) text += ` ${pct.toFixed(1)}%`;
    const label = esc(text);
    return `<div class="pbar ${kind}" title="${esc(st.title || text)}"><div class="fill" style="width:${pct.toFixed(1)}%"><span class="lb">${label}</span></div><span class="lb base">${label}</span></div>`;
  }
  const COLS = [
    // Place in the download queue (queue order, whatever the filter or sort). Finished torrents, which are seeding, have none.
    { id: "num", title: "#", menu: "Место в очереди загрузки", tip: "Место в очереди загрузки", always: true, fit: { pad: 12, text: (t) => String(queuePos.get(t.hash) || "") }, cls: "c-num c-qn", w: 48, sort: (t) => queuePos.get(t.hash) || 1e9, cell: (t) => queuePos.get(t.hash) || "" },
    { id: "name", title: "Название", always: true, cls: "c-name", sort: (t) => (t.name || t.hash).toLowerCase(),
      cell: (t) => `<div class="nm" title="${esc(t.name)}">${esc(t.name || t.hash)}</div>` },
    { id: "size", title: "Размер", fit: { pad: 24, text: (t) => (t.hasMetadata || t.checkQueued > 0 ? bytes(t.size) : "—") }, cls: "c-size", w: 92, sort: (t) => t.size, cell: (t) => (t.hasMetadata || t.checkQueued > 0 ? bytes(t.size) : "—") },
    { id: "downloaded", title: "Скачано", menu: "Скачано (за всё время)", cls: "c-num", w: 92, sort: (t) => t.downloaded, cell: (t) => bytes(t.downloaded) },
    { id: "uploaded", title: "Отдано", menu: "Отдано (за всё время)", cls: "c-num", w: 92, sort: (t) => t.uploaded, cell: (t) => bytes(t.uploaded) },
    { id: "remaining", title: "Осталось", menu: "Осталось скачать", cls: "c-num", w: 92, sort: (t) => t.size - t.done, cell: (t) => meta(t, bytes(Math.max(0, t.size - t.done))) },
    { id: "progress", title: "Прогресс", cls: "c-prog", w: 210, sort: (t) => t.progress, cell: (t) => progressBar(t) },
    { id: "seeds", title: "Сиды", cls: "c-num", w: 70, sort: (t) => t.seeds, cell: (t) => t.seeds },
    { id: "peers", title: "Пиры", cls: "c-num", w: 70, sort: (t) => t.peers, cell: (t) => t.peers },
    { id: "sp", title: "Сиды:Пиры", cls: "c-num", w: 92, sort: (t) => t.seeds * 1e6 + t.peers, cell: (t) => `${t.seeds} : ${t.peers}` },
    { id: "down", title: "Загрузка ↓", menu: "Скорость загрузки", tip: "Скорость загрузки", cls: "c-num", w: 104, sort: (t) => t.downRate, cell: (t) => speed(t.downRate) },
    { id: "up", title: "Отдача ↑", menu: "Скорость отдачи", tip: "Скорость отдачи", cls: "c-num", w: 104, sort: (t) => t.upRate, cell: (t) => speed(t.upRate) },
    { id: "eta", title: "ETA", menu: "ETA — время до завершения", tip: "Время до завершения загрузки", cls: "c-num", w: 100, sort: (t) => etaOf(t), cell: (t) => (t.progress >= 1 || !t.hasMetadata ? "—" : fmtEta(etaOf(t))) },
    { id: "ratio", title: "Рейтинг", cls: "c-num", w: 86, sort: (t) => t.ratio, cell: (t) => t.ratio.toFixed(2), tipOf: (t) => (t.ratioLimit ? "Лимит " + t.ratioLimit : "") },
    { id: "seedtime", title: "Время раздачи", cls: "c-num", w: 120, sort: (t) => t.seedSeconds || 0, cell: (t) => (t.seedSeconds ? fmtDuration(t.seedSeconds) : "—") },
    { id: "added", title: "Добавлена", cls: "c-txt", w: 110, sort: (t) => dateOf(t.added), cell: (t) => shortDate(t.added) },
    { id: "label", title: "Метка", cls: "c-txt", w: 120, sort: (t) => (t.label || "").toLowerCase(), cell: (t) => (t.label ? `<span class="badge lbl lc-${labelColor(t.label)}">${esc(t.label)}</span>` : "") },
    { id: "path", title: "Папка", menu: "Папка загрузки", cls: "c-txt", w: 240, sort: (t) => (t.savePath || "").toLowerCase(), cell: (t) => `<span title="${esc(t.savePath || "")}">${esc(t.savePath || "—")}</span>` },
  ];
  const COL = Object.fromEntries(COLS.map((c) => [c.id, c]));
  const DEFAULT_COLS = ["num", "name", "label", "size", "progress", "down", "up", "eta", "ratio"];
  const PINNED = ["num", "name"]; // always the first two, in this order
  let colIds = [...DEFAULT_COLS];
  try {
    const saved = JSON.parse(localStorage.getItem("cols") || "null");
    if (Array.isArray(saved)) colIds = [...new Set(saved)].filter((id) => id in COL);
    // the label used to be shown after the name; now it has only its own column, put once next to the name
    if (Array.isArray(saved) && !localStorage.getItem("colsLabel")) {
      if (!colIds.includes("label")) colIds.splice(colIds.indexOf("name") + 1, 0, "label");
      localStorage.setItem("colsLabel", "1"); localStorage.setItem("cols", JSON.stringify(colIds));
    }
  } catch (_) {}
  colIds = [...PINNED, ...colIds.filter((id) => !PINNED.includes(id))];
  const saveCols = () => { try { localStorage.setItem("cols", JSON.stringify(colIds)); } catch (_) {} };
  const SORTS = Object.fromEntries(COLS.map((c) => [c.id, c.sort]));
  const sortBy = { key: "", dir: 1 }; // key "" = the queue order the server sends
  try { Object.assign(sortBy, JSON.parse(localStorage.getItem("sort") || "{}")); } catch (_) {}
  if (!(sortBy.key in SORTS)) sortBy.key = "";
  const saveSort = () => { try { localStorage.setItem("sort", JSON.stringify(sortBy)); } catch (_) {} };
  function sorted(list) {
    if (!sortBy.key) return list;
    const f = SORTS[sortBy.key];
    return [...list].sort((a, b) => {
      const x = f(a), y = f(b);
      const c = typeof x === "string" ? x.localeCompare(y) : x - y;
      return (c || (a.name || "").localeCompare(b.name || "")) * sortBy.dir;
    });
  }

  // ---------- filters ----------
  const filter = { q: "", state: "", label: "", tracker: "" };
  try { Object.assign(filter, JSON.parse(localStorage.getItem("filter") || "{}")); } catch (_) {}
  if (filter.state === "done") filter.state = "seeding"; // the "finished" view was merged into "seeding"
  const saveFilter = () => { try { localStorage.setItem("filter", JSON.stringify(filter)); } catch (_) {} };

  function matches(t, over) {
    const f = over ? { q: "", label: "", tracker: "", state: "", ...over } : filter;
    if (f.q && !(t.name || t.hash).toLowerCase().includes(f.q.toLowerCase())) return false;
    if (f.tracker && (t.tracker || "") !== f.tracker.slice(2)) return false; // "t:<name of the main tracker>", "t:" for none
    if (f.label === "none") { if (t.label) return false; }
    else if (f.label.startsWith("l:") && t.label !== f.label.slice(2)) return false;
    switch (f.state) {
      case "active": return !!t.checking || !!t.moving || (!t.paused && (t.active || t.downRate > 0 || t.upRate > 0));
      case "downloading": return !t.paused && t.queued === 0 && !t.checking && !t.checkQueued && (!t.hasMetadata || t.progress < 1);
      case "checking": return !!t.checking || t.checkQueued > 0;
      case "seeding": return !t.paused && t.hasMetadata && t.progress >= 1;
      case "paused": return t.paused;
      case "queued": return t.queued > 0 || t.checkQueued > 0 || t.seedQueued > 0;
      case "moving": return !!t.moving;
    }
    return true;
  }

  const VIEWS = [
    ["", "Все раздачи", "i-all"], ["active", "Активные", "i-bolt"], ["downloading", "Загружаются", "i-download"],
    ["seeding", "Раздаются", "i-up"], ["checking", "Проверяются", "i-check"], ["moving", "Перемещаются", "i-move"],
    ["paused", "На паузе", "i-pause"], ["queued", "В очереди", "i-clock"],
  ];
  const sideItem = (key, name, icon, count, current) =>
    `<button class="side-item" data-view="${esc(key)}" aria-current="${current}">${icon}<span class="name">${name}</span><span class="cnt">${count}</span></button>`;

  const HIDDEN_WHEN_EMPTY = ["checking", "moving", "paused", "queued"];

  // The groups of the side panel under the states ("Метки", "Трекеры"): each can be folded (a click on its title),
  // hidden, and their order swapped, from the menu of a right click on the panel. Remembered in this browser.
  const SIDE_GROUPS = { trackers: "Трекеры", labels: "Метки" };
  let sideCfg = { order: ["trackers", "labels"], hidden: [], folded: [] };
  try { Object.assign(sideCfg, JSON.parse(localStorage.getItem("sideGroups") || "{}")); } catch (_) {}
  sideCfg.order = [...new Set([...sideCfg.order.filter((g) => g in SIDE_GROUPS), ...Object.keys(SIDE_GROUPS)])];
  const saveSideCfg = () => { try { localStorage.setItem("sideGroups", JSON.stringify(sideCfg)); } catch (_) {} };
  function applySideGroups() {
    const box = $("side-groups");
    sideCfg.order.forEach((g, i) => {
      const sec = box.querySelector(`[data-group="${g}"]`); if (!sec) return;
      if (box.children[i] !== sec) box.insertBefore(sec, box.children[i] || null);
      sec.hidden = sideCfg.hidden.includes(g);
      const folded = sideCfg.folded.includes(g);
      sec.classList.toggle("folded", folded);
      const title = sec.querySelector(".side-fold");
      title.setAttribute("aria-expanded", String(!folded));
      title.querySelector(".sg-arr").textContent = folded ? "▸" : "▾";
    });
  }
  const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  function sideMenu(x, y) {
    const ck = (on) => `<span class="ck">${on ? "✓" : ""}</span>`;
    const allFolded = sideCfg.order.every((g) => sideCfg.folded.includes(g));
    $("ctx").innerHTML = sideCfg.order.map((g) => `<button role="menuitemcheckbox" aria-checked="${!sideCfg.hidden.includes(g)}" data-sgshow="${g}">${ck(!sideCfg.hidden.includes(g))}${SIDE_GROUPS[g]}</button>`).join("") +
      `<hr><button role="menuitem" data-sgswap="1">Поднять «${SIDE_GROUPS[sideCfg.order[1]]}» выше</button>` +
      `<button role="menuitem" data-sgfoldall="1">${allFolded ? "Развернуть группы" : "Свернуть группы"}</button>`;
    $("ctx").hidden = false;
    if (x !== undefined) { $("ctx").style.left = Math.min(x, innerWidth - $("ctx").offsetWidth - 8) + "px"; $("ctx").style.top = Math.max(8, Math.min(y, innerHeight - $("ctx").offsetHeight - 8)) + "px"; }
  }

  function renderSide(gone) {
    const svg = (id) => `<svg class="i"><use href="#${id}"/></svg>`;
    $("side-states").innerHTML = VIEWS.filter(([k]) => !gone.has(k)).map(([k, n, ic]) =>
      sideItem("s:" + k, n, svg(ic), k ? torrents.filter((t) => matches(t, { state: k })).length : torrents.length,
        !filter.label && !filter.tracker && filter.state === k)).join("");
    applySideGroups();
    // the labels some torrent carries (a label nobody has is not shown, unless it is the one chosen)
    const labels = allLabels().filter((l) => filter.label === "l:" + l || torrents.some((t) => t.label === l));
    const unlabelled = torrents.filter((t) => !t.label).length;
    $("side-labels-title").hidden = labels.length === 0;
    $("side-labels").innerHTML = labels.length === 0 ? "" :
      labels.map((l) => sideItem("l:" + l, esc(l), `<i class="tagdot lc-${labelColor(l)}"></i>`, torrents.filter((t) => t.label === l).length, filter.label === "l:" + l)).join("") +
      (unlabelled || filter.label === "none" ? sideItem("none", "Без метки", '<i class="tagdot" style="opacity:.35"></i>', unlabelled, filter.label === "none") : "");
    // the trackers of the torrents (with the icon of the site of each), the ones with most torrents first; a long list is folded after the first few
    const trs = trackerCounts();
    $("side-trackers-title").hidden = trs.length === 0; // (the torrents with no tracker are only shown next to some that have one)
    let shown = trs;
    const foldable = trs.length > TRACKERS_SHOWN + 1;
    if (foldable && !trackersOpen) {
      shown = trs.slice(0, TRACKERS_SHOWN);
      const chosen = trs.find(([n]) => filter.tracker === "t:" + n);
      if (chosen && !shown.includes(chosen)) shown.push(chosen); // the one that is chosen is never folded away
    }
    $("side-trackers").innerHTML = shown.map(([n, c, site]) => sideItem("t:" + n, esc(n), trackerIcon(site, svg), c, filter.tracker === "t:" + n)).join("") +
      (foldable ? `<button class="side-item side-more" data-more="1"><span class="name">${trackersOpen ? "Свернуть" : "Ещё " + (trs.length - shown.length)}</span></button>` : "") +
      (trs.length && trackerless() ? sideItem("t:", "Без трекера", svg("i-globe"), trackerless(), filter.tracker === "t:") : "");
  }
  // The main trackers of the torrents with the number of torrents of each: [[name, count]…], the biggest first. A torrent
  // belongs to one, the tracker its file names as the main one.
  const TRACKERS_SHOWN = 8;
  let trackersOpen = false, trackersKey = "";
  function trackerCounts() {
    const c = new Map();
    for (const t of torrents) if (t.tracker) { const e = c.get(t.tracker) || [t.tracker, 0, t.trackerSite || ""]; e[1]++; c.set(t.tracker, e); }
    return [...c.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); // [name, number of torrents, site]
  }
  // The icon of a tracker is the picture of its site, which the program fetches (and keeps); one that could not be loaded is a globe.
  // The <img> cannot send the key in a header, so it is in the address, which the program accepts for this one thing.
  //
  // trackerIconRetryAt: a site whose <img> just failed is not tried again on every render (the side panel's whole
  // list is redrawn about once a second, alongside the speed counters) — that recreated the <img> every time too,
  // which either failed again at once or, once cached, still visibly replaced itself each render: no icon ever
  // stopped moving. A site stays a plain globe for a while after a failure instead, tried again only once that
  // time is up; a site never asked before (site not in the map) still gets its <img> right away, same as before.
  const TRACKER_ICON_RETRY_MS = 60000;
  const trackerIconRetryAt = new Map();
  function trackerIcon(site, svg) {
    if (!site || (settings && settings.trackerIcons === false)) return svg("i-globe");
    const retryAt = trackerIconRetryAt.get(site);
    if (retryAt && Date.now() < retryAt) return svg("i-globe");
    return `<img class="tr-ico" src="/api/tracker-icon?site=${encodeURIComponent(site)}&token=${encodeURIComponent(token)}" alt="" width="16" height="16" data-site="${esc(site)}">`;
  }
  document.addEventListener("error", (e) => { // an image that did not load (the event does not bubble: heard on the way down)
    const im = e.target;
    if (im && im.classList && im.classList.contains("tr-ico")) {
      trackerIconRetryAt.set(im.dataset.site, Date.now() + TRACKER_ICON_RETRY_MS);
      im.outerHTML = '<svg class="i"><use href="#i-globe"/></svg>';
    }
  }, true);
  const trackerless = () => torrents.filter((t) => !t.tracker).length; // in DHT only, say
  // the list of trackers for the narrow window and the compact density, where the side panel is not
  function renderTrackerFilter() {
    const names = trackerCounts().map(([n]) => n).sort((a, b) => a.localeCompare(b));
    const none = names.length && trackerless() > 0;
    const key = names.join("\u0001") + (none ? "\u0001-" : "");
    if (key !== trackersKey) {
      trackersKey = key;
      $("f-tracker").innerHTML = `<option value="">Все трекеры</option>` + names.map((n) => `<option value="t:${esc(n)}">${esc(n)}</option>`).join("") + (none ? `<option value="t:">Без трекера</option>` : "");
    }
    if (dataLoaded && filter.tracker && (filter.tracker === "t:" ? !none : !names.includes(filter.tracker.slice(2)))) { filter.tracker = ""; saveFilter(); } // the last torrent of it went away
    $("f-tracker").value = filter.tracker;
  }

  let labelsKey = "";
  // Colours labels can have; none is a state colour. There is no setting for it: the server gives each new label
  // the colour fewest labels have (the earlier in this order on a tie, each next one far from those before it);
  // a colour from the name is only a stand-in until the list of torrents brings that.
  const LABEL_COLORS = [["cyan", "Бирюзовый"], ["pink", "Розовый"], ["violet", "Фиолетовый"], ["olive", "Оливковый"], ["coral", "Коралловый"], ["purple", "Пурпурный"], ["brown", "Коричневый"]];
  const labelColor = (name, colors = settings && settings.labelColors) => {
    const own = colors && colors[name];
    if (own && LABEL_COLORS.some(([id]) => id === own)) return own;
    let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return LABEL_COLORS[h % LABEL_COLORS.length][0];
  };
  function newLabelColor() {
    const used = (id) => lbRows.filter((r) => r.color === id).length;
    return LABEL_COLORS.map(([id]) => id).reduce((best, id) => (used(id) < used(best) ? id : best));
  }
  // Labels the user created in the settings count even when no torrent carries them yet.
  const allLabels = () => [...new Set([...torrents.map((t) => t.label), ...Object.keys((settings && settings.labelPaths) || {})].filter(Boolean))].sort((a, b) => a.localeCompare(b));
  function renderLabelFilter() {
    const labels = allLabels();
    const key = labels.join("\u0001");
    if (key === labelsKey) return;
    labelsKey = key;
    const sel = $("f-label");
    // Option values are "" (all), "none" or "l:<label>", so no label text can clash with a keyword.
    sel.innerHTML = `<option value="">Все метки</option><option value="none">Без метки</option>` +
      labels.map((l) => `<option value="l:${esc(l)}">${esc(l)}</option>`).join("");
    if (filter.label.startsWith("l:") && !labels.includes(filter.label.slice(2))) { filter.label = ""; saveFilter(); }
    sel.value = filter.label;
  }

  function stateOf(t) {
    // files that were missing and came back are being checked: the check shows, not the error that is about to go
    if (t.error && !((t.errorKind === "missing" || t.errorKind === "storage_unavailable") && (t.checking || t.checkQueued))) return { cls: "bad", title: errText(t), text: t.errorKind === "disk_full" ? "Нет места на диске" : t.errorKind === "write" ? "Ошибка записи на диск" : t.errorKind === "missing" ? "Файлы не найдены" : t.errorKind === "storage_unavailable" ? "Диск или папка недоступны" : "Ошибка" };
    if (t.checking) return { cls: "wait", text: t.checkProgress > 0 ? `Проверка файлов ${Math.floor(t.checkProgress * 100)}%` : "Проверка файлов…" };
    if (t.moving) return { cls: "wait", text: t.moving > 0 ? `Перемещение ${Math.round(t.moving * 100)}%` : t.moving === -2 ? "Ждёт переноса" : "Перемещение…", title: t.moving === -2 ? "Стоит в очереди на перенос: одновременно переносится не больше заданного числа раздач" : undefined };
    if (t.checkQueued > 0) return { cls: "wait", text: "Ждёт проверки", title: `Стоит в очереди на проверку локальных файлов: №${t.checkQueued}` };
    if (!t.hasMetadata) return { cls: "wait", text: "Метаданные…" };
    if (t.paused) return { cls: "", text: t.progress >= 1 ? "Остановлено" : L("Пауза", "Paused") };
    if (t.queued > 0) return { cls: "wait", text: `В очереди №${t.queued}` };
    if (t.seedQueued > 0) return { cls: "wait", text: `В очереди на раздачу №${t.seedQueued}`, title: "Раздача закончена, но одновременно раздаётся не больше заданного числа торрентов" };
    if (t.progress < 1) return t.downRate > 0 ? { cls: "down", text: L("Загрузка", "Downloading") } : { cls: "wait", text: "Ожидание пиров" };
    return { cls: "seed", text: "Раздаётся" };
  }

  // ---------- rendering ----------
  function render() {
    const rows = $("rows");
    renderLabelFilter();
    renderTrackerFilter();
    // The views that describe a passing state ("Проверяются", "На паузе", "В очереди") are there only while some
    // torrent is in it. When the last one leaves while its view is the chosen one, go back to all the torrents
    // rather than leave an empty list with no explanation.
    const gone = new Set(HIDDEN_WHEN_EMPTY.filter((k) => !torrents.some((t) => matches(t, { state: k }))));
    if (dataLoaded && gone.has(filter.state)) { filter.state = ""; saveFilter(); }
    for (const k of HIDDEN_WHEN_EMPTY) {
      const opt = $("f-state").querySelector(`option[value="${k}"]`);
      if (opt) opt.hidden = gone.has(k);
    }
    $("f-state").value = filter.state; $("f-label").value = filter.label;
    renderSide(gone);
    const shown = sorted(torrents.filter((t) => matches(t)));
    shownHashes = shown.map((t) => t.hash);
    for (const th of document.querySelectorAll("th[data-sort]")) th.setAttribute("aria-sort", th.dataset.sort === sortBy.key ? (sortBy.dir > 0 ? "ascending" : "descending") : "none");
    queuePos = new Map(); // place in the download queue: only torrents still to download have one
    { let n = 0; for (const t of torrents) if (t.progress < 1 || !t.hasMetadata) queuePos.set(t.hash, ++n); }
    if (updateFit()) applyWidths();
    const cols = colIds.map((id) => COL[id]);
    rows.innerHTML = shown.map((t) => `<tr data-h="${t.hash}" class="${sel.has(t.hash) ? "sel" : ""}" aria-selected="${sel.has(t.hash)}">` +
      cols.map((c) => `<td class="${c.cls}"${c.tipOf && c.tipOf(t) ? ` title="${esc(c.tipOf(t))}"` : ""}>${c.cell(t)}</td>`).join("") + "</tr>").join("");

    $("empty").hidden = torrents.length > 0;
    $("none").hidden = torrents.length === 0 || shown.length > 0;

    $("s-down").textContent = speed(torrents.reduce((a, t) => a + t.downRate, 0)).replace("—", speedZero());
    $("s-up").textContent = speed(torrents.reduce((a, t) => a + t.upRate, 0)).replace("—", speedZero());
    if (stats) $("s-ratio").textContent = stats.ratio.toFixed(2);
    renderButtons();
    renderTurtle();
    renderPort();
  }

  function renderButtons() {
    const list = chosen(), n = list.length, has = n > 0;
    const busy = list.some((t) => t.moving), noMeta = list.some((t) => !t.hasMetadata);
    for (const id of ["btn-toggle", "btn-remove", "btn-up", "btn-down", "btn-label"]) $(id).disabled = !has || busy;
    // "pause all" pauses everything that runs; when nothing runs, the same button resumes everything
    const running = torrents.some((t) => !t.paused), pa = $("btn-pauseall");
    pa.disabled = !torrents.length;
    pa.querySelector("use").setAttribute("href", running ? "#i-pauseall" : "#i-resumeall");
    pa.title = running ? "Поставить все на паузу" : "Продолжить все";
    $("btn-move").disabled = !has || busy || noMeta;
    $("btn-open").disabled = n !== 1;
    if (has) {
      const allPaused = list.every((t) => t.paused), s = n > 1 ? ` (${n})` : "";
      $("btn-toggle").querySelector("use").setAttribute("href", allPaused ? "#i-resume" : "#i-pause");
      $("btn-toggle").title = (allPaused ? "Продолжить" : "Пауза") + s;
    }
  }
  function renderTurtle() {
    const on = !!(stats && stats.altSpeed), b = $("s-turtle");
    b.setAttribute("aria-pressed", on);
    b.dataset.tip = (on
      ? `Ограничение скорости включено: ↓${settings ? limitText(settings.altDownLimitKBps, "altDown", bitsMode()) : "∞"} ↑${settings ? limitText(settings.altUpLimitKBps, "altUp", bitsMode()) : "∞"}
Левый клик — выключить`
      : "Ограничение скорости выключено\nЛевый клик — включить") + "\nПравый клик — настроить пределы";
  }

  const PORT_UI = {
    open:     { cls: "ok",   text: () => "Порт открыт. Есть входящие" },
    mapped:   { cls: "warn", text: (p) => `Порт проброшен (${p.method}). Ждём входящих` },
    cgnat:    { cls: "bad",  text: () => "Порт недоступен. Серый IP у провайдера" },
    closed:   { cls: "bad",  text: () => "Порт закрыт. Роутер не отвечает" },
    manual:   { cls: "",     text: () => "Автопроброс выключен" },
    checking: { cls: "warn", text: () => "Порт проверяется…" },
  };

  // A small joke: click the port dot several times in a row and it starts changing colours like a disco ball.
  // It goes on while the clicking goes on and for three seconds after the last click, then the dot is what it was.
  let discoOn = false, discoClicks = 0, discoLast = 0, discoTimer = 0;
  const discoClick = () => {
    const now = Date.now();
    discoClicks = now - discoLast < 1200 ? discoClicks + 1 : 1;
    discoLast = now;
    clearTimeout(discoTimer);
    if (discoClicks >= 5 && !discoOn) { discoOn = true; $("s-port").classList.add("disco"); }
    if (discoOn) discoTimer = setTimeout(() => { discoOn = false; discoClicks = 0; $("s-port").classList.remove("disco"); }, 3000);
  };
  $("s-port").addEventListener("click", discoClick);
  // A right click copies the address and port instead of showing a (nonexistent) context menu.
  $("s-port").addEventListener("contextmenu", async (e) => {
    e.preventDefault();
    if (!port || !port.publicIP) { toast("IP пока не известен"); return; }
    try {
      await copyText(`${port.publicIP}:${port.port}`);
      toast("Адрес скопирован");
    } catch (_) { toast("Не удалось скопировать адрес", true); }
  });

  function renderPort() {
    const el = $("s-port");
    if (!port) return;
    const ui = PORT_UI[port.verdict] || PORT_UI.checking;
    el.className = "pill tip-host " + ui.cls + (discoOn ? " disco" : "");
    const head = ui.text(port) + (port.wantedPort ? `. Нужный порт ${port.wantedPort} занят` : "");
    const advice = window.__trCode(port.adviceCode, port.adviceArgs, port.advice || "");
    let more = advice;
    if (port.wantedPort) more = `Порт ${port.wantedPort} занят другой программой или недоступен, поэтому выбран порт ${port.port}. ${advice}`.trim();
    el.lastElementChild.textContent = head; // for screen readers; the page shows only the dot
    const ips = [port.publicIP && `IP: ${port.publicIP}:${port.port}`, port.publicIPv6 && `IPv6: [${port.publicIPv6}]:${port.port}`].filter(Boolean);
    // short blocks with a blank line between: what is going on, what to do, the address. What the router answered
    // is technical and long: only the settings show it (see portDetails)
    const addr = [ips.length ? ips.join("\n") : "IP: пока не известен", port.publicIP ? "Правый клик — скопировать адрес" : ""].filter(Boolean).join("\n");
    el.dataset.tip = [head, more, addr].filter(Boolean).join("\n\n");
    // Settings keeps its own copy of this text (shown only while the dialog is open), so a
    // manual "Проверить порт сейчас" — or just time passing — is reflected there too, not
    // only in the status-bar dot.
    if (!$("st-port-refresh").disabled) $("st-port").textContent = portDetails(port);
  }

  function portDetails(p) {
    let t = window.__trCode(p.adviceCode, p.adviceArgs, p.advice || "");
    if (p.mapped) t += ` Метод: ${p.method}, внешний IP ${p.externalIP}.`;
    if (p.remaps) t += ` Проброс пришлось восстанавливать после потери: ${p.remaps}.`;
    if (p.verdict === "closed" && p.lastError) t += `\n\nОтвет роутера:\n${p.lastError}`;
    return t;
  }
  // The file list is built once per torrent and then updated in place, so an open
  // priority menu is not destroyed by the periodic refresh.
  let filesKey = "";
  const PRIO = [["skip", "Не скачивать"], ["low", "Низкий"], ["normal", "Обычный"], ["high", "Высокий"]];

  // ---- the files as a tree: the root folder of a torrent made from a folder is shown, folders open and close.
  // Folders start closed, so a big torrent shows its outline first; the one root folder of a torrent made from a
  // folder starts open (closed, the tab would show a single row).
  const dirOpen = new Map(); // hash -> Set of folder paths ("Root/sub/") the person opened
  const openOf = (hash) => { let s = dirOpen.get(hash); if (!s) dirOpen.set(hash, (s = new Set())); return s; };
  const rootShown = new Set(); // hashes whose files were shown once: the root folder is opened only then, and may be closed after
  // the folders of a tree that are closed now: every folder that was not opened
  function closedDirs(tree, open) {
    const closed = new Set();
    (function walk(n) { for (const d of n.dirs.values()) { if (!open.has(d.path)) closed.add(d.path); walk(d); } })(tree);
    return closed;
  }
  let fileOrder = [];        // indexes of the files that are on screen, in the order they are shown
  let dirIdx = new Map();    // folder path -> indexes of all the files below it
  const prioOptions = PRIO.map(([v, n]) => `<option value="${v}">${n}</option>`).join("");

  function buildFileTree(list) {
    const root = { name: "", path: "", depth: -1, dirs: new Map(), files: [] };
    for (const f of list) {
      const parts = f.path.split("/");
      let n = root;
      for (let k = 0; k < parts.length - 1; k++) {
        const p = parts[k];
        if (!n.dirs.has(p)) n.dirs.set(p, { name: p, path: n.path + p + "/", depth: k, dirs: new Map(), files: [] });
        n = n.dirs.get(p);
      }
      n.files.push({ f, name: parts[parts.length - 1], depth: parts.length - 1 });
    }
    return root;
  }
  const treeFiles = (n) => [...n.files.map((x) => x.f), ...[...n.dirs.values()].flatMap(treeFiles)];

  // the rows on screen, in order: folders first (by name), then the files as the torrent lists them
  function treeRows(n, closed, out) {
    for (const d of [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }))) {
      out.push({ kind: "dir", node: d });
      if (!closed.has(d.path)) treeRows(d, closed, out);
    }
    for (const x of n.files) out.push({ kind: "file", ...x });
    return out;
  }
  const rowPad = (depth) => `style="--d:${Math.max(0, depth)}"`;
  // Same progress bar component as the Peers tab (and the main list): a coloured fill with the
  // percentage drawn on top, dark over the empty part and light over the filled part.
  const FILE_BAR = '<div class="pbar"><div class="fill"><span class="lb"></span></div><span class="lb base"></span></div>';
  function dirRowHTML(d, closed) {
    const all = treeFiles(d), size = all.reduce((a, f) => a + f.size, 0), open = !closed.has(d.path);
    return `<div class="file dir" data-dir="${esc(d.path)}" ${rowPad(d.depth)}>
      <div class="fn" title="${esc(d.path.replace(/\/$/, ""))}"><button type="button" class="chev" data-toggle="${esc(d.path)}" aria-expanded="${open}" aria-label="${open ? "Свернуть" : "Развернуть"} папку">${open ? "▾" : "▸"}</button><svg class="i"><use href="#i-folder"/></svg>${esc(d.name)}</div>
      <div class="fs">${bytes(size)}</div>
      ${FILE_BAR}
      <select data-dprio="${esc(d.path)}" aria-label="Приоритет всех файлов папки"><option value="" disabled hidden>Разный</option>${prioOptions}</select>
      <span></span></div>`;
  }
  function fileRowHTML(x, sequential) {
    const f = x.f;
    return `<div class="file" data-i="${f.index}" ${rowPad(x.depth)}>
      <div class="fn" title="${esc(f.path)}">${esc(x.name)}${sequential ? '<span class="badge">последовательно</span>' : ""}</div>
      <div class="fs">${bytes(f.size)}</div>
      ${FILE_BAR}
      <select data-prio="${f.index}" aria-label="Приоритет файла">${prioOptions}</select>
      <button class="btn icon" data-play="${f.index}" title="Скопировать ссылку для плеера (VLC, mpv)"><svg class="i"><use href="#i-play"/></svg></button></div>`;
  }
  // Mirrors peerBar(): blue once everything is there (a seed), green while still downloading.
  // While the torrent is checked, a file (or folder) already checked through turns green, "Проверено".
  // A file a recheck will go through once its turn comes says so: "Ждёт проверки".
  function setFileBar(bar, pct, checking, waiting) {
    const checked = checking && pct >= 100;
    const text = waiting ? L("Ждёт проверки", "Queued for checking") : checked ? L("Проверено", "Checked") : checking ? `${L("Проверка", "Checking")} ${Math.floor(pct)}%` : pct >= 100 ? "100%" : pct.toFixed(1) + "%";
    if (waiting) pct = 100; // the whole bar in the colour of a check, as the torrent's own "Ждёт проверки"
    bar.className = "pbar " + (waiting ? "check" : checked ? "checked" : checking ? "check" : pct >= 100 ? "seed" : "down");
    bar.title = text;
    bar.querySelector(".fill").style.width = pct.toFixed(1) + "%";
    for (const lb of bar.querySelectorAll(".lb")) lb.textContent = text;
  }
  const FILE_HEAD = '<div class="fhead"><span>Имя</span><span class="r">Размер</span><span>Прогресс</span><span>Приоритет</span><span></span></div>';

  // ---- several files at once: click selects, Ctrl+click adds or removes, Shift+click takes a range, Ctrl+A takes all
  const fileSel = new Set();
  let fileAnchor = null;
  function renderFileSel() {
    const box = $("files");
    for (const row of box.querySelectorAll(".file")) {
      if (row.dataset.dir !== undefined) { const idx = dirIdx.get(row.dataset.dir) || []; row.classList.toggle("sel", idx.length > 0 && idx.every((i) => fileSel.has(i))); }
      else row.classList.toggle("sel", fileSel.has(Number(row.dataset.i)));
    }
    const n = fileSel.size;
    $("file-sel").hidden = n === 0;
    if (n) {
      const total = files.filter((f) => fileSel.has(f.index)).reduce((a, f) => a + f.size, 0);
      $("fs-info").textContent = `Выбрано ${n} из ${files.length} · ${bytes(total)}`;
    }
  }
  function fileClick(e, index) {
    if (e.shiftKey && fileAnchor !== null) {
      const a = fileOrder.indexOf(fileAnchor), b = fileOrder.indexOf(index);
      if (!e.ctrlKey && !e.metaKey) fileSel.clear();
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) fileSel.add(fileOrder[i]);
      else fileSel.add(index);
    } else if (e.ctrlKey || e.metaKey) {
      fileSel.has(index) ? fileSel.delete(index) : fileSel.add(index);
      fileAnchor = index;
    } else {
      fileSel.clear(); fileSel.add(index); fileAnchor = index;
    }
    renderFileSel();
  }
  // a click on a folder takes all its files
  function dirClick(e, path) {
    const idx = dirIdx.get(path) || []; if (!idx.length) return;
    if (e.ctrlKey || e.metaKey) { const all = idx.every((i) => fileSel.has(i)); for (const i of idx) all ? fileSel.delete(i) : fileSel.add(i); }
    else { fileSel.clear(); idx.forEach((i) => fileSel.add(i)); }
    fileAnchor = idx[0];
    renderFileSel();
  }
  const filesForAction = () => [...fileSel].sort((x, y) => x - y);

  async function renderFiles() {
    const t = cur();
    if (!t) return;
    if (!t.hasMetadata) { $("files").innerHTML = '<p class="muted" style="padding:6px 16px">Ждём метаданные…</p>'; filesKey = ""; return; }
    try { files = await api("GET", `/api/torrents/${t.hash}/files`) || []; } catch (_) { return; }
    if (!cur() || cur().hash !== t.hash) return;
    const box = $("files"), open = openOf(t.hash);
    const tree = buildFileTree(files);
    if (!rootShown.has(t.hash)) { // the root folder, the first time
      rootShown.add(t.hash);
      if (tree.dirs.size === 1 && !tree.files.length) open.add([...tree.dirs.values()][0].path);
    }
    const closed = closedDirs(tree, open);
    const key = t.hash + ":" + files.length + ":" + t.sequential + ":" + [...closed].sort().join("|");
    // folders and their files, for the selection and the priority of a whole folder
    dirIdx = new Map();
    (function walk(n) { for (const d of n.dirs.values()) { dirIdx.set(d.path, treeFiles(d).map((f) => f.index)); walk(d); } })(tree);
    if (key !== filesKey) {
      const rows = treeRows(tree, closed, []);
      box.innerHTML = FILE_HEAD + rows.map((r) => (r.kind === "dir" ? dirRowHTML(r.node, closed) : fileRowHTML(r, t.sequential))).join("");
      fileOrder = rows.filter((r) => r.kind === "file").map((r) => r.f.index);
      if (!filesKey.startsWith(t.hash + ":")) { fileSel.clear(); fileAnchor = null; }
      filesKey = key;
    }
    for (const i of [...fileSel]) if (!files.some((f) => f.index === i)) fileSel.delete(i);
    const byIdx = new Map(files.map((f) => [f.index, f]));
    for (const f of files) {
      const row = box.querySelector(`.file[data-i="${f.index}"]`); if (!row) continue;
      row.classList.toggle("skip", f.priority === "skip");
      setFileBar(row.querySelector(".pbar"), (f.checking ? f.check || 0 : f.progress) * 100, !!f.checking, !!f.checkWaiting);
      const sel = row.querySelector("select");
      if (document.activeElement !== sel) sel.value = f.priority;
    }
    for (const [path, idxs] of dirIdx) {
      const row = box.querySelector(`.file.dir[data-dir="${CSS.escape(path)}"]`); if (!row) continue;
      const all = idxs.map((i) => byIdx.get(i)).filter(Boolean);
      // a check of chosen files: the folder shows the check of those of its files that are checked, the rest of the
      // folder is not being checked
      const inCheck = all.filter((f) => f.checking), waiting = !inCheck.length && all.some((f) => f.checkWaiting);
      const checking = inCheck.length > 0, part = checking ? inCheck : all;
      const size = part.reduce((a, f) => a + f.size, 0), done = part.reduce((a, f) => a + f.size * (checking ? f.check || 0 : f.progress), 0);
      row.classList.toggle("skip", all.length > 0 && all.every((f) => f.priority === "skip"));
      setFileBar(row.querySelector(".pbar"), size ? (done / size) * 100 : 0, checking, waiting);
      const sel = row.querySelector("select"), same = all.length && all.every((f) => f.priority === all[0].priority);
      if (document.activeElement !== sel) sel.value = same ? all[0].priority : "";
    }
    renderFileSel();
  }

  async function setPriority(indexes, priority) {
    const t = cur(); if (!t) return;
    try { await api("POST", `/api/torrents/${t.hash}/files/priority`, { files: indexes, priority }); }
    catch (e) { toast(e.message, true); }
    refresh();
  }
  // ---------- details tabs ----------
  let tab = "status";
  try { tab = localStorage.getItem("tab") || "status"; } catch (_) {}
  const PANES = { status: "pane-status", general: "pane-general", options: "pane-options", files: "files", peers: "pane-peers", trackers: "pane-trackers" };
  if (!(tab in PANES)) tab = "status";

  function showTab() {
    for (const b of document.querySelectorAll("#tabs button")) b.setAttribute("aria-selected", b.dataset.tab === tab);
    for (const [k, id] of Object.entries(PANES)) $(id).hidden = k !== tab;
    $("file-actions").hidden = tab !== "files";
    if (tab !== "peers") { $("peer-count").hidden = true; $("peer-add").hidden = true; $("peer-stale").hidden = true; }
    $("d-empty").hidden = true;
  }
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]"); if (!b) return;
    tab = b.dataset.tab; try { localStorage.setItem("tab", tab); } catch (_) {}
    renderDetails();
  });

  const hostOf = (u) => { try { return new URL(u).host; } catch (_) { return u; } };
  // Text with the web addresses in it made into links (only http and https, and "www." ones, which are taken as https);
  // the rest is escaped as it is. The dot, comma or bracket that ends a sentence is not part of the address.
  function linkify(text) {
    let out = "", last = 0;
    for (const m of String(text).matchAll(/(?:https?:\/\/|\bwww\.)[^\s<>"']+/gi)) {
      let url = m[0];
      for (;;) { // what closes the sentence, and a closing bracket the address did not open
        const c = url[url.length - 1];
        if (/[.,;:!?…»"]/.test(c) || (c === ")" && !url.includes("(")) || (c === "]" && !url.includes("[")) || c === "}") url = url.slice(0, -1); else break;
      }
      const href = /^www\./i.test(url) ? "https://" + url : url;
      let ok = false;
      try { ok = /^https?:$/.test(new URL(href).protocol); } catch (_) {}
      if (!ok) continue;
      out += esc(text.slice(last, m.index)) + `<a class="src-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">${esc(url)}</a>`;
      last = m.index + url.length;
    }
    return out + esc(String(text).slice(last));
  }
  const when = (s) => (s && !s.startsWith("0001") ? new Date(s).toLocaleString(LOCALE) : "—");
  const SOURCES = { tracker: "Трекер", dht: "DHT", pex: "PEX", incoming: "Входящий", manual: "Вручную", other: "—" };
  // what each source means, for the tooltips of the "Источник" column
  const SOURCE_TIPS = {
    tracker: "Адрес этого пира сообщил трекер раздачи.",
    dht: "Адрес нашёлся через DHT, распределённую сеть поиска пиров без трекера.",
    pex: "Адрес сообщил другой пир, с которым вы уже связаны (обмен пирами, PEX).",
    incoming: "Пир сам подключился к вам. Значит, ваш порт доступен снаружи.",
    manual: "Этот адрес вы добавили сами кнопкой «Добавить пира».",
    other: "Источник неизвестен.",
  };
  const SOURCES_TIP = Object.keys(SOURCE_TIPS).filter((k) => k !== "other").map((k) => SOURCES[k] + " — " + SOURCE_TIPS[k]).join("\n");

  // ---------- the peers table: columns, order, widths and sorting are the user's, like in the main list ----------
  // The peer's progress is a bar like the torrents' own: blue for a peer that has everything (a seed), green for one that is still downloading.
  function peerBar(x) {
    const pct = x.progress * 100, text = pct >= 100 ? "100%" : pct.toFixed(1) + "%", label = esc(text);
    return `<div class="pbar ${pct >= 100 ? "seed" : "down"}" title="${label}"><div class="fill" style="width:${pct.toFixed(1)}%"><span class="lb">${label}</span></div><span class="lb base">${label}</span></div>`;
  }
  const PCOLS = [
    { id: "addr", title: "Адрес", always: true, w: 240, sort: (x) => x.addr, cell: (x) => `${x.incoming ? "←" : "→"} ${esc(x.addr)}`, tipOf: (x) => (x.incoming ? "входящее подключение" : "исходящее подключение") },
    { id: "client", title: "Клиент", w: 190, sort: (x) => (x.client || "").toLowerCase(), cell: (x) => esc(x.client || "—") },
    { id: "source", title: "Источник", tip: "Откуда взялся пир:\n" + SOURCES_TIP, w: 120, tipOf: (x) => SOURCE_TIPS[x.source] || SOURCE_TIPS.other, sort: (x) => SOURCES[x.source] || "", cell: (x) => SOURCES[x.source] || "—" },
    { id: "dir", title: "Направление", w: 120, sort: (x) => (x.incoming ? 0 : 1), cell: (x) => (x.incoming ? "Входящее" : "Исходящее") },
    { id: "network", title: "Сеть", w: 80, sort: (x) => x.network || "", cell: (x) => esc(x.network || "—") },
    { id: "progress", title: "Прогресс", w: 130, sort: (x) => x.progress, cell: (x) => peerBar(x) },
    { id: "down", title: "Загрузка ↓", menu: "Скорость загрузки", r: true, w: 110, sort: (x) => x.downRate, cell: (x) => speed(x.downRate) },
    { id: "up", title: "Отдача ↑", menu: "Скорость отдачи", r: true, w: 110, sort: (x) => x.upRate, cell: (x) => speed(x.upRate) },
    { id: "downloaded", title: "Скачано", r: true, w: 100, sort: (x) => x.downloaded, cell: (x) => bytes(x.downloaded) },
    { id: "uploaded", title: "Отдано", r: true, w: 100, sort: (x) => x.uploaded, cell: (x) => bytes(x.uploaded) },
  ];
  const PCOL = Object.fromEntries(PCOLS.map((c) => [c.id, c]));
  const P_DEFAULT = ["addr", "client", "source", "progress", "down", "up", "downloaded", "uploaded"];
  let pIds = [...P_DEFAULT], pW = {}, pSort = { key: "", dir: 1 }, lastPeers = [], peersBusy = false, pSuppress = false;
  try { const v = JSON.parse(localStorage.getItem("pcols") || "null"); if (Array.isArray(v)) pIds = [...new Set(v)].filter((id) => id in PCOL); } catch (_) {}
  try { const v = JSON.parse(localStorage.getItem("pcolw") || "{}"); if (v && typeof v === "object") pW = v; } catch (_) {}
  try { Object.assign(pSort, JSON.parse(localStorage.getItem("psort") || "{}")); } catch (_) {}
  pIds = ["addr", ...pIds.filter((id) => id !== "addr")];
  if (!(pSort.key in PCOL)) pSort.key = "";
  const pSave = () => { try { localStorage.setItem("pcols", JSON.stringify(pIds)); localStorage.setItem("pcolw", JSON.stringify(pW)); localStorage.setItem("psort", JSON.stringify(pSort)); } catch (_) {} };
  const pWidth = (c) => pW[c.id] || c.w;

  function drawPeers() {
    const box = $("pane-peers");
    if (lastPeers.length === 0) { box.innerHTML = '<p class="none">Подключённых пиров нет</p>'; return; }
    const cols = pIds.map((id) => PCOL[id]), total = cols.reduce((a, c) => a + pWidth(c), 0);
    let rows = lastPeers;
    if (pSort.key) {
      const f = PCOL[pSort.key].sort;
      rows = [...rows].sort((a, b) => { const x = f(a), y = f(b); return (typeof x === "string" ? x.localeCompare(y) : x - y) * pSort.dir; });
    }
    box.innerHTML = `<table class="mini pt"><colgroup>${cols.map((c) => `<col style="width:${(pWidth(c) / total * 100).toFixed(3)}%">`).join("")}</colgroup>` +
      `<thead><tr>${cols.map((c) => `<th class="${c.r ? "r" : ""}" data-pcol="${c.id}"${c.tip ? ` title="${esc(c.tip)}"` : ""} aria-sort="${pSort.key === c.id ? (pSort.dir > 0 ? "ascending" : "descending") : "none"}">${c.title}<i class="rs" data-prs="${c.id}" title="Потяните, чтобы изменить ширину; двойной клик — по умолчанию"></i></th>`).join("")}</tr></thead><tbody>` +
      rows.map((x) => "<tr>" + cols.map((c) => `<td class="${c.r ? "r" : ""}"${c.tipOf ? ` title="${c.tipOf(x)}"` : ""}>${c.cell(x)}</td>`).join("") + "</tr>").join("") + "</tbody></table>";
  }
  const pApplyWidths = () => {
    const cols = pIds.map((id) => PCOL[id]), total = cols.reduce((a, c) => a + pWidth(c), 0);
    [...$("pane-peers").querySelectorAll("colgroup col")].forEach((el, i) => { if (cols[i]) el.style.width = (pWidth(cols[i]) / total * 100).toFixed(3) + "%"; });
  };
  const pStop = () => { pSuppress = true; setTimeout(() => (pSuppress = false), 0); };
  const peersPane = $("pane-peers");
  peersPane.addEventListener("pointerdown", (e) => {
    peersBusy = true;
    const up = () => { peersBusy = false; document.removeEventListener("pointerup", up); document.removeEventListener("pointercancel", up); };
    document.addEventListener("pointerup", up); document.addEventListener("pointercancel", up);
    if (e.button !== 0) return;
    const h = e.target.closest(".rs"), th = e.target.closest("th[data-pcol]");
    if (h) { // resize: the column and its right neighbour share a fixed sum (the last one takes from the address)
      e.preventDefault();
      const ths = [...peersPane.querySelectorAll("th[data-pcol]")];
      const idx = ths.findIndex((x) => x.dataset.pcol === h.dataset.prs);
      const nb = idx < ths.length - 1 ? idx + 1 : 0;
      if (idx < 0 || nb === idx) return;
      const start = ths.map((x) => x.getBoundingClientRect().width), startX = e.clientX; let moved = false;
      track(e, (ev) => {
        const dx = Math.max(MIN_COL - start[idx], Math.min(ev.clientX - startX, start[nb] - MIN_COL));
        moved = true;
        ths.forEach((x, k) => { pW[x.dataset.pcol] = Math.round(start[k] + (k === idx ? dx : k === nb ? -dx : 0)); });
        pApplyWidths();
      }, () => { if (moved) { pStop(); pSave(); } });
    } else if (th && th.dataset.pcol !== "addr") { // move: drag a header sideways
      const from = th.dataset.pcol, startX = e.clientX; let active = false, target = "", after = false;
      const mark = () => { for (const x of peersPane.querySelectorAll("th")) x.classList.remove("drop-before", "drop-after"); };
      track(e, (ev) => {
        if (!active && Math.abs(ev.clientX - startX) < 6) return;
        active = true; target = "";
        mark();
        for (const x of peersPane.querySelectorAll("th[data-pcol]")) {
          const r = x.getBoundingClientRect();
          if (ev.clientX >= r.left && ev.clientX < r.right) { target = x.dataset.pcol; after = target === "addr" || ev.clientX > r.left + r.width / 2; x.classList.add(after ? "drop-after" : "drop-before"); }
        }
      }, () => {
        mark();
        if (!active) return;
        pStop();
        if (!target || target === from) return;
        const ids = pIds.filter((id) => id !== from);
        ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, from);
        pIds = ids; pSave(); drawPeers();
      });
    }
  });
  peersPane.addEventListener("dblclick", (e) => { const h = e.target.closest(".rs"); if (h) { delete pW[h.dataset.prs]; pSave(); drawPeers(); } });
  // sorting: ascending, descending, back to the order the server sends (busiest first)
  peersPane.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-pcol]"); if (!th || pSuppress || e.target.closest(".rs")) return;
    const k = th.dataset.pcol;
    if (pSort.key !== k) { pSort.key = k; pSort.dir = 1; } else if (pSort.dir > 0) pSort.dir = -1; else pSort.key = "";
    pSave(); drawPeers();
  });
  // right-click on a header: which columns to show
  function peerColMenu(x, y) {
    const menu = $("ctx");
    menu.innerHTML = PCOLS.map((c) => `<button role="menuitemcheckbox" aria-checked="${pIds.includes(c.id)}" data-pcolmenu="${c.id}" ${c.always ? "disabled" : ""}><span class="ck">${pIds.includes(c.id) ? "✓" : ""}</span>${c.menu || c.title}</button>`).join("") +
      '<hr><button role="menuitem" data-pcolreset="1">Столбцы по умолчанию</button>';
    menu.hidden = false;
    if (x !== undefined) { menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + "px"; menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + "px"; }
  }
  peersPane.addEventListener("contextmenu", (e) => { if (!e.target.closest("th[data-pcol]")) return; e.preventDefault(); peerColMenu(e.clientX, e.clientY); });
  $("ctx").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pcolmenu],[data-pcolreset]"); if (!b || b.disabled) return;
    e.stopPropagation(); // stays open so several columns can be switched in a row
    if (b.dataset.pcolreset) { pIds = [...P_DEFAULT]; pW = {}; pSort = { key: "", dir: 1 }; }
    else { const id = b.dataset.pcolmenu; pIds = pIds.includes(id) ? pIds.filter((x) => x !== id) : [...pIds, id]; if (pSort.key === id && !pIds.includes(id)) pSort.key = ""; }
    pSave(); drawPeers(); peerColMenu();
  });

  // ---------- the Status tab: the numbers of the torrent as a table, like in Deluge ----------
  const fmtDur = (sec) => {
    const s = Math.max(0, Math.floor(sec)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    const W = L("нед.", "wk"), D = L("дн.", "d"), H = L("ч", "h"), M = L("мин", "min"), S = L("с", "s");
    if (d >= 7) return `${Math.floor(d / 7)} ${W} ${d % 7} ${D}`;
    if (d > 0) return `${d} ${D} ${h} ${H}`;
    if (h > 0) return `${h} ${H} ${m} ${M}`;
    if (m > 0) return `${m} ${M} ${s % 60} ${S}`;
    return `${s} ${S}`;
  };
  const stRow = (label, value, title) => `<div class="st-row"${title ? ` title="${esc(title)}"` : ""}><dt>${label}</dt><dd>${value}</dd></div>`;
  // "N назад", the same relative style as "Последняя передача" below, for a point in time that (unlike that one)
  // survives restarts and so can be anywhere from seconds to months ago: fmtDur already scales from seconds up
  // to weeks on its own.
  function ago(iso) {
    if (!iso || iso.startsWith("0001")) return "—";
    const sec = (Date.now() - new Date(iso).getTime()) / 1000;
    return sec < 30 ? "сейчас" : fmtDur(sec) + " назад"; // half a minute of "now": a seed still there does not count up seconds
  }
  async function renderStatus(t, same) {
    let x = { activeSeconds: 0, lastTransfer: -1, availability: 0 };
    if (t.hasMetadata) { try { x = (await api("GET", `/api/torrents/${t.hash}/status`)) || x; } catch (_) { /* the numbers of the list are enough */ } }
    if (!same()) return;
    const eta = t.progress >= 1 || !t.hasMetadata ? "—" : fmtEta(etaOf(t));
    const totalDone = t.hasMetadata ? `${bytes(t.done)} из ${bytes(t.size)}` : "—";
    $("pane-status").innerHTML = `<div class="st-bar">${progressBar(t)}</div>
      ${t.error ? `<p class="err" style="padding:0 16px">${esc(errText(t))}</p>` : ""}
      <div class="st-cols">
        <dl class="st-col">
          ${stRow("Скорость загрузки", speed(t.downRate))}
          ${stRow("Скорость отдачи", speed(t.upRate))}
          ${stRow("Скачано", bytes(t.downloaded), "Скачано за всё время, вместе с проверенными повторно частями")}
          ${stRow("Отдано", bytes(t.uploaded))}
        </dl>
        <dl class="st-col">
          ${stRow("Сиды", t.seeds, "Подключённые сиды")}
          ${stRow("Пиры", t.peers, "Все подключённые пиры")}
          ${stRow("Рейтинг", t.ratio.toFixed(3))}
          ${stRow("Доступность", t.hasMetadata ? x.availability.toFixed(3) : "—", "Сколько полных копий раздачи есть у подключённых пиров и у вас")}
        </dl>
        <dl class="st-col">
          ${stRow("Осталось", eta)}
          ${stRow("Время активности", fmtDur(x.activeSeconds), "Сколько раздача работала, не на паузе")}
          ${stRow("Время раздачи", fmtDur(t.seedSeconds || 0))}
          ${stRow("Последняя передача", x.lastTransfer < 0 ? "—" : x.lastTransfer < 2 ? "сейчас" : fmtDur(x.lastTransfer) + " назад", "Когда в последний раз шёл обмен данными (с запуска программы)")}
        </dl>
        <dl class="st-col">
          ${stRow("Размер", t.hasMetadata ? bytes(t.totalSize) : "—")}
          ${stRow("Готово", totalDone, "Скачано из выбранных файлов")}
          ${stRow("Добавлена", when(t.added))}
          ${stRow("Последний сид", ago(x.lastSeedSeen), "Когда в последний раз был подключён пир, у которого были все части раздачи")}
          ${stRow("Полная доступность", ago(x.lastFullAvailable), "Когда в последний раз каждая часть была у кого-то из подключённых пиров и у вас, в сумме — необязательно у одного")}
        </dl>
      </div>`;
  }

  // ---------- the Options tab: settings of this torrent ----------
  let optHash = "", optDirty = false;
  const optForm = () => $("opt-form");
  function fillOptions(t, d) {
    const focused = optForm().contains(document.activeElement);
    if (optHash !== t.hash) { optHash = t.hash; optDirty = false; }
    $("opt-multi").hidden = true;
    for (const id of ["op-seq", "op-edge", "op-movedone-on"]) $(id).indeterminate = false;
    if (!optDirty && !focused) {
      $("op-movedone-on").checked = !d.moveDoneOff; $("op-movedone").value = d.moveDone || ""; $("op-movedone").disabled = d.moveDoneOff;
      $("op-movedone-pick").disabled = d.moveDoneOff;
      $("op-movedone").placeholder = doneHint(d.label);
    }
    if (document.activeElement !== $("op-seq")) $("op-seq").checked = !!d.sequential;
    if (document.activeElement !== $("op-edge")) $("op-edge").checked = !!d.edgePieces;
    const sel = $("op-label");
    if (document.activeElement !== sel) {
      sel.innerHTML = '<option value="">Без метки</option>' + allLabels().map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join("");
      sel.value = d.label || "";
    }
    $("op-path").textContent = d.savePath || "—";
    $("op-path").title = d.savePath || "";
    $("op-move").disabled = !!t.moving;
    fillLimits([d], focused);
  }
  // "Остановить раздачу при рейтинге" and "… после, часов": the torrent's own limit; unticked (0 on the daemon) it
  // goes by the settings, which the empty field says. Saved as soon as it changes, as the rest of the tab; several
  // torrents whose box is half ticked (they differ) are left alone until it is ticked, cleared or a number typed.
  const LIMITS = [
    { on: "op-ratio-on", field: "op-ratio", path: "ratio-limit", own: (d) => d.ratioLimit || 0,
      global: () => (settings && settings.ratioLimit) || 0, body: (v) => ({ limit: v }) },
    { on: "op-seedtime-on", field: "op-seedtime", path: "seed-time-limit", own: (d) => (d.seedTimeLimit || 0) / 60,
      global: () => ((settings && settings.seedTimeLimitMinutes) || 0) / 60, body: (v) => ({ minutes: Math.round(v * 60) }) },
  ];
  function fillLimits(ds, focused) {
    if (optDirty || focused) return;
    for (const l of LIMITS) {
      const on = $(l.on), f = $(l.field), vals = ds.map(l.own), g = l.global();
      setTri(on, vals.map((v) => v > 0));
      f.value = mixedOf(vals) || !(vals[0] > 0) ? "" : +vals[0].toFixed(2);
      f.placeholder = mixedOf(vals) ? "у раздач разные значения" : g > 0 ? `как в настройках: ${+g.toFixed(2)}` : "в настройках не задано";
      f.disabled = !on.checked && !on.indeterminate;
      f.dataset.had = vals.some((v) => v > 0) ? "1" : "";
    }
  }
  const limitSent = {};
  async function saveLimit(l) {
    const on = $(l.on), list = chosen();
    if (!list.length || on.indeterminate) return;
    const v = on.checked ? Number($(l.field).value) : 0;
    if (on.checked && !(v > 0)) return; // ticked: only with a number
    const key = list.map((t) => t.hash).sort().join(",") + "|" + v;
    if (limitSent[l.path] === key) return;
    limitSent[l.path] = key; optDirty = false; optMultiAt = 0;
    await each(list, (t) => post(t, l.path, l.body(v)), list.length > 1 ? `Применено к раздачам: ${list.length}` : "Параметры раздачи сохранены");
    renderDetails();
  }
  for (const l of LIMITS) {
    const on = $(l.on), f = $(l.field);
    f.addEventListener("input", () => { optDirty = true; limitSent[l.path] = ""; });
    f.addEventListener("change", () => { if (on.indeterminate) { on.indeterminate = false; on.checked = true; } saveLimit(l); });
    f.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); f.dispatchEvent(new Event("change")); } });
    // ticked and left without a number: nothing was saved, so the box goes back
    f.addEventListener("blur", () => {
      if (!on.checked || Number(f.value) > 0) return;
      on.checked = false; f.value = ""; f.disabled = true; optDirty = false;
      if (f.dataset.had) saveLimit(l); // it had a limit of its own: emptied, it goes by the settings again
    });
    on.addEventListener("change", () => {
      f.disabled = !on.checked; limitSent[l.path] = "";
      if (!on.checked) f.value = "";
      if (on.checked && !f.value) { optDirty = true; f.focus(); } // the number comes first
      else saveLimit(l);
    });
  }
  // Where a finished torrent goes when its own field is empty: its label's folder when finished torrents are moved and
  // the label has one, else the general folder for finished torrents.
  function doneHint(label) {
    const all = (settings && settings.moveCompletedDir) || "", lf = label && settings && settings.labelPaths ? settings.labelPaths[label] || "" : "";
    return all && lf ? `папка метки: ${lf}` : all ? `общая настройка: ${all}` : "папка для завершённых";
  }
  // "Переместить завершённую раздачу в:" is saved as soon as it changes, as the rest of the tab: the box at once, the
  // folder when it is picked, on Enter or when the field is left. Several torrents whose box is half ticked (they
  // differ) are left alone until it is ticked or cleared; with their folders different and the field left empty, each
  // keeps its own.
  let moveDoneSent = "", opPathsMixed = false;
  async function saveMoveDone() {
    const on = $("op-movedone-on"), list = chosen();
    if (on.indeterminate || !list.length) return;
    const path = $("op-movedone").value.trim();
    const own = new Map((optMulti.ds || []).map((d) => [d.hash, d.moveDone || ""]));
    const keep = list.length > 1 && !path && opPathsMixed;
    const key = list.map((t) => t.hash).sort().join(",") + "|" + on.checked + "|" + path + "|" + keep;
    if (key === moveDoneSent) return;
    moveDoneSent = key; optDirty = false; optMultiAt = 0;
    await each(list, (t) => post(t, "move-done", { enabled: on.checked, path: keep ? own.get(t.hash) || "" : path }),
      list.length > 1 ? `Применено к раздачам: ${list.length}` : "Параметры раздачи сохранены");
    renderDetails();
  }
  $("op-movedone").addEventListener("input", () => { optDirty = true; moveDoneSent = ""; });
  $("op-movedone").addEventListener("change", saveMoveDone);
  $("op-movedone").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveMoveDone(); } });
  $("op-movedone-on").addEventListener("change", (e) => {
    $("op-movedone").disabled = !e.target.checked; $("op-movedone-pick").disabled = !e.target.checked;
    moveDoneSent = ""; saveMoveDone();
  });
  // The options act on every chosen torrent: one, or several at once (then the tab says so at the top).
  const optAll = (path, body) => {
    const list = chosen(); if (!list.length) return;
    optMultiAt = 0; // the states shown are asked for again at once
    each(list, (t) => post(t, path, body), list.length > 1 ? `Применено к раздачам: ${list.length}` : undefined);
  };
  $("op-seq").addEventListener("change", (e) => optAll("sequential", { enabled: e.target.checked }));
  $("op-edge").addEventListener("change", (e) => optAll("edge-pieces", { enabled: e.target.checked }));
  $("op-label").addEventListener("change", (e) => { if (e.target.value !== MIXED) optAll("label", { label: e.target.value }); });
  $("op-move").onclick = () => $("btn-move").click();

  // ---- several torrents chosen: the Options tab shows what they have in common and sets them all at once
  const MIXED = "\u0001mixed";
  let optMulti = { key: "", ds: [] }, optMultiAt = 0;
  const mixedOf = (vals) => vals.length > 1 && vals.some((v) => v !== vals[0]);
  // a check box for several torrents: ticked, empty, or half (they differ); the half state is left alone while focused
  function setTri(el, vals) {
    if (document.activeElement === el) return;
    el.indeterminate = mixedOf(vals);
    el.checked = !el.indeterminate && !!vals[0];
  }
  async function renderMultiOptions(list) {
    for (const [k, id] of Object.entries(PANES)) $(id).hidden = k !== "options";
    $("d-empty").hidden = true; $("file-actions").hidden = true;
    $("opt-none").hidden = true; optForm().hidden = false;
    const msg = $("opt-multi");
    msg.textContent = `Выбрано раздач: ${list.length}. Изменения применяются ко всем.`;
    msg.hidden = false;
    const key = list.map((t) => t.hash).sort().join(",");
    if (optMulti.key !== key || Date.now() - optMultiAt > 3000) { // the details of many torrents: not on every tick
      optMultiAt = Date.now();
      const ds = (await Promise.all(list.map((t) => api("GET", `/api/torrents/${t.hash}/details`).catch(() => null)))).filter(Boolean);
      if (chosen().map((t) => t.hash).sort().join(",") !== key) return;
      optMulti = { key, ds };
    }
    fillMultiOptions(list, optMulti.ds, key);
  }
  function fillMultiOptions(list, ds, key) {
    const focused = optForm().contains(document.activeElement);
    if (optHash !== key) { optHash = key; optDirty = false; }
    setTri($("op-seq"), ds.map((d) => !!d.sequential));
    setTri($("op-edge"), ds.map((d) => !!d.edgePieces));
    if (!optDirty && !focused) {
      const on = $("op-movedone-on"), ons = ds.map((d) => !d.moveDoneOff), paths = ds.map((d) => d.moveDone || "");
      setTri(on, ons);
      $("op-movedone").value = mixedOf(paths) ? "" : paths[0] || "";
      const labels = list.map((t) => t.label || "");
      opPathsMixed = mixedOf(paths);
      $("op-movedone").placeholder = mixedOf(paths) ? "у раздач разные папки" : doneHint(mixedOf(labels) ? "" : labels[0]);
      $("op-movedone").disabled = $("op-movedone-pick").disabled = !on.checked && !on.indeterminate;
    }
    const sel = $("op-label");
    if (document.activeElement !== sel) {
      const labels = list.map((t) => t.label || "");
      sel.innerHTML = (mixedOf(labels) ? `<option value="${MIXED}" disabled>Разные</option>` : "") + '<option value="">Без метки</option>' + allLabels().map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join("");
      sel.value = mixedOf(labels) ? MIXED : labels[0];
    }
    const saves = ds.map((d) => d.savePath || "");
    $("op-path").textContent = !saves.length ? "—" : mixedOf(saves) ? "у раздач разные папки" : saves[0];
    $("op-path").title = mixedOf(saves) ? "" : saves[0] || "";
    $("op-move").disabled = list.some((t) => t.moving);
    fillLimits(ds, focused);
  }

  async function renderDetails() {
    const t = cur();
    showTab();
    // The number of peers this torrent is connected to, in the tab row, on the peers tab only.
    const pc = $("peer-count");
    pc.hidden = tab !== "peers" || !t;
    $("peer-add").hidden = tab !== "peers" || !t;
    if (tab !== "peers" || !t) $("peer-stale").hidden = true;
    if (t) pc.textContent = `Подключено пиров: ${t.peers}` + (t.seeds ? ` · из них раздающих: ${t.seeds}` : "");
    if (!t && tab === "options" && chosen().length > 1) return renderMultiOptions(chosen());
    if (!t) { // the panel is always there; without one chosen torrent it only says so
      const n = chosen().length;
      $("file-actions").hidden = true;
      filesKey = "";
      for (const id of ["files", "pane-status", "pane-general", "pane-peers", "tr-list"]) $(id).innerHTML = "";
      for (const id of Object.values(PANES)) $(id).hidden = true; // the address form of the trackers belongs to one torrent
      $("d-empty").textContent = n > 1 ? `Выбрано раздач: ${n}. Подробности показываются, когда выбрана одна.` : "Выберите раздачу, чтобы увидеть подробности.";
      $("d-empty").hidden = false;
      return;
    }
    if (tab === "files") return renderFiles();
    if (tab === "status") return renderStatus(t, () => cur() && cur().hash === t.hash);
    if (tab === "options") {
      $("opt-none").hidden = t.hasMetadata; optForm().hidden = !t.hasMetadata;
      if (!t.hasMetadata) return;
      try { const d = await api("GET", `/api/torrents/${t.hash}/details`); if (cur() && cur().hash === t.hash) fillOptions(t, d); } catch (_) { /* retried on the next tick */ }
      return;
    }
    if (!t.hasMetadata) { $(PANES[tab]).innerHTML = '<p class="none">Ждём метаданные…</p>'; return; }
    const same = () => cur() && cur().hash === t.hash; // the selection may change while a request is out
    if (tab === "general" && $("pane-general").contains(document.activeElement)) return; // do not rebuild under the cursor
    try {
      if (tab === "general") {
        const d = await api("GET", `/api/torrents/${t.hash}/details`); if (!same()) return;
        $("pane-general").innerHTML = `<dl class="kv">
          <dt>Название</dt><dd>${esc(d.name)}</dd>
          <dt>Хэш</dt><dd>${d.hash}</dd>
          <dt>Размер</dt><dd>${bytes(d.totalSize)} · файлов: ${d.files}</dd>
          <dt>Части</dt><dd>${d.piecesDone} из ${d.pieces} · по ${bytes(d.pieceLength)}</dd>
          <dt>Папка</dt><dd>${esc(d.savePath)}</dd>
          <dt>Копия .torrent</dt><dd>${esc(d.copyPath || "не сохранена")}</dd>
          <dt>Добавлена</dt><dd>${when(d.added)}</dd>
          <dt>Создана</dt><dd>${d.createdAt && !d.createdAt.startsWith("0001") ? when(d.createdAt) : "—"}${d.createdBy ? " · " + esc(d.createdBy) : ""}</dd>
          <dt>Тип</dt><dd>${d.private ? "Приватная" : "Публичная"}</dd>
          ${d.publisherUrl ? `<dt>Раздача на трекере</dt><dd><a class="src-link" href="${esc(d.publisherUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(d.publisherUrl)}">${esc(d.publisher || hostOf(d.publisherUrl))} — открыть страницу раздачи</a></dd>` : ""}
          ${d.comment ? `<dt>Комментарий</dt><dd class="src-comment">${linkify(d.comment)}</dd>` : ""}
          <dt>Magnet-ссылка</dt><dd><button class="btn small" id="copy-magnet">Скопировать</button></dd></dl>`;
        $("copy-magnet").onclick = () => copyText(d.magnet).then(() => toast("Magnet-ссылка скопирована"), () => toast("Не удалось скопировать", true));
      } else if (tab === "peers") {
        const p = await api("GET", `/api/torrents/${t.hash}/peers`); if (!same()) return;
        if (peersBusy) return; // a click or a drag is under way: drawing again would lose it
        lastPeers = p; drawPeers();
        loadManualPeers(t, false); // for the notice about peers added by hand that went silent
      } else if (tab === "trackers") {
        const d = await api("GET", `/api/torrents/${t.hash}/details`); if (!same()) return;
        $("tr-list").innerHTML = d.trackers.length === 0 ? '<p class="none">У раздачи нет трекеров: пиры ищутся через DHT</p>' :
          `<table class="mini trk"><colgroup><col><col style="width:84px"><col style="width:250px"></colgroup><thead><tr><th>Адрес</th><th>Уровень</th><th></th></tr></thead><tbody>` +
          d.trackers.map((x) => `<tr><td><div class="tr-url${trOpen.has(x.url) ? " open" : ""}" role="button" tabindex="0" aria-expanded="${trOpen.has(x.url)}" data-url="${esc(x.url)}" title="${trOpen.has(x.url) ? "Нажмите, чтобы свернуть" : "Нажмите, чтобы показать целиком"}">${esc(x.url)}</div></td><td>${x.tier}</td><td><div class="tr-act">${x.added ? '<span class="muted small">добавлен вами</span>' : ""}<button type="button" class="btn small tr-copy" data-url="${esc(x.url)}" title="Скопировать адрес трекера">Копировать</button></div></td></tr>`).join("") + "</tbody></table>";
      }
    } catch (_) { /* transient: retried on the next tick */ }
  }
  // A long announce URL is cut with an ellipsis; a click shows all of it over several lines. What is open
  // is remembered here because the list is drawn again on every refresh.
  const trOpen = new Set();
  function toggleTracker(el) {
    const u = el.dataset.url, open = !trOpen.has(u);
    open ? trOpen.add(u) : trOpen.delete(u);
    el.classList.toggle("open", open); el.setAttribute("aria-expanded", open);
    el.title = open ? "Нажмите, чтобы свернуть" : "Нажмите, чтобы показать целиком";
  }
  $("tr-list").addEventListener("click", async (e) => {
    const b = e.target.closest(".tr-copy"); if (!b) return;
    try { await copyText(b.dataset.url); toast("Адрес трекера скопирован"); }
    catch (_) { toast("Не удалось скопировать", true); }
  });
  $("tr-list").addEventListener("click", (e) => { const el = e.target.closest(".tr-url"); if (el && !getSelection().toString()) toggleTracker(el); });
  $("tr-list").addEventListener("keydown", (e) => { const el = e.target.closest(".tr-url"); if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleTracker(el); } });
  $("tr-form").addEventListener("submit", async (e) => {
    e.preventDefault(); const t = cur(), url = $("tr-input").value.trim(); if (!t || !url) return;
    try { await post(t, "trackers", { url }); $("tr-input").value = ""; toast("Трекер добавлен"); renderDetails(); }
    catch (x) { toast(x.message, true); }
  });
  async function recheckCurrent() {
    const t = cur(); if (!t) return;
    try { await post(t, "recheck"); toast("Проверка файлов запущена"); refresh(); } catch (x) { toast(x.message, true); }
  }
  // only the chosen files of the Files tab (the pieces they lie in), not the whole torrent
  async function recheckFiles(list) {
    const t = cur(); if (!t || !list.length) return;
    try { await post(t, "recheck", { files: list }); toast(list.length > 1 ? `Проверка выбранных файлов запущена: ${list.length}` : "Проверка файла запущена"); refresh(); }
    catch (x) { toast(x.message, true); }
  }
  // ---------- data loop ----------
  let colourAsked = "";
  async function refresh() {
    if (ADD_WINDOW) return; // it shows no list
    try {
      [torrents, stats, port] = await Promise.all([api("GET", "/api/torrents"), api("GET", "/api/stats"), api("GET", "/api/port")]);
      dataLoaded = true;
      // the server gives a new label its colour while it lists the torrents: fetch the settings again to have it
      const uncoloured = torrents.filter((t) => t.label && !(settings && settings.labelColors && settings.labelColors[t.label])).map((t) => t.label).sort().join("\u0001");
      if (!settings || (uncoloured && uncoloured !== colourAsked)) { colourAsked = uncoloured; settings = await api("GET", "/api/settings"); }
      for (const h of [...sel]) if (!torrents.some((t) => t.hash === h)) sel.delete(h); // torrents that are gone
      reportMoves();
      reportErrors();
      reportCompleted();
      render();
      renderDetails();
      if ($("dlg-stats").open) renderStats();
      await checkPendingAdd();
    } catch (e) { /* transient: retried on the next tick */ }
  }
  function loop() { refresh().finally(() => setTimeout(loop, 1500)); }

  // ---------- helpers ----------
  let toastTimer;
  function toast(msg, bad) {
    if (bad) { errToast(msg); return; }
    const el = $("toast"); el.textContent = msg; el.className = "show";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.className = ""), 3500);
  }
  // An error, unlike a plain toast, stays on screen until closed by hand: a new one gets its own card instead of
  // replacing whatever error is already showing, so an earlier one is never missed because a later one covered it.
  function errToast(msg) {
    const card = document.createElement("div");
    card.className = "errtoast"; card.setAttribute("role", "alert");
    const text = document.createElement("span"); text.textContent = msg;
    const close = document.createElement("button");
    close.type = "button"; close.className = "et-close"; close.setAttribute("aria-label", "Закрыть"); close.textContent = "×";
    close.addEventListener("click", () => {
      if (card.classList.contains("out")) return;
      card.classList.add("out");
      setTimeout(() => card.remove(), 230);
    });
    card.append(text, close);
    $("errtoast").appendChild(card);
  }
  const act = (p) => p.then(refresh).catch((e) => toast(e.message, true));
  const streamPath = (h, i) => `/api/torrents/${h}/files/${i}/stream?token=${token}`;

  function askToken() { const d = $("dlg-token"); if (!d.open) d.showModal(); }

  // ---------- events ----------
  function select(h, e) {
    const ctrl = e && (e.ctrlKey || e.metaKey);
    if (e && e.shiftKey && anchor && shownHashes.includes(anchor)) {
      const a = shownHashes.indexOf(anchor), b = shownHashes.indexOf(h);
      if (!ctrl) sel.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sel.add(shownHashes[i]);
    } else if (ctrl) {
      if (!sel.delete(h)) sel.add(h);
      anchor = h;
    } else { sel.clear(); sel.add(h); anchor = h; }
    files = []; filesKey = ""; $("files").innerHTML = "";
    for (const id of ["pane-general", "pane-peers", "tr-list"]) $(id).innerHTML = "";
    render(); renderDetails();
  }
  $("rows").addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); }); // no text selection while ranging
  // The second click of a double click does what the toolbar button does. It is counted here rather than through the
  // "dblclick" event, which the browser does not send when the first click has redrawn the rows under the pointer.
  $("rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    select(tr.dataset.h, e);
    if (!REMOTE && e.detail === 2 && !e.shiftKey && !e.ctrlKey && !e.metaKey) { getSelection().removeAllRanges(); $("btn-open").onclick(); }
  });

  // Run one request per selected torrent; report failures together.
  async function each(list, fn, okMsg) {
    const errs = [];
    for (const t of list) { try { await fn(t); } catch (x) { errs.push(`${t.name || t.hash.slice(0, 8)}: ${x.message}`); } }
    await refresh();
    if (errs.length) toast(`Не удалось для ${errs.length} из ${list.length}: ${errs[0]}`, true); else if (okMsg) toast(okMsg);
  }
  const post = (t, path, body) => api("POST", `/api/torrents/${t.hash}/${path}`, body);

  // The list always fits the window: the widths below are only proportions, and the table takes the whole
  // width of the window, so the columns grow and shrink with it (a narrow window cuts long texts with an
  // ellipsis instead of adding a scroll bar). The user's widths (px at the time they were set) are kept the
  // same way, by column id.
  let colW = {};
  try { const w = JSON.parse(localStorage.getItem("colw") || "{}"); if (w && typeof w === "object") colW = w; } catch (_) {}
  const saveColW = () => { try { localStorage.setItem("colw", JSON.stringify(colW)); } catch (_) {} };
  const MIN_COL = 44;
  const widthOf = (c) => colW[c.id] || c.w || (c.id === "name" ? 340 : 100);
  let suppressClick = false; // a drag or a resize ends with a click that must not sort

  // Columns marked `fit` ("#" and "Размер") are exactly as wide as their widest text needs, header and sort
  // arrow included, in pixels: never cut, never wider than necessary. The other columns share what is left in
  // proportion to their widths.
  const measureCtx = document.createElement("canvas").getContext("2d");
  const textWidth = (text, font) => { measureCtx.font = font; return measureCtx.measureText(text).width; };
  let fitPx = {}, fitKey = "";
  function updateFit() {
    const cs = getComputedStyle(document.body), fam = cs.fontFamily, out = {};
    const fs = parseFloat(cs.fontSize) || 14, th = document.querySelector("thead th"), hfs = (th && parseFloat(getComputedStyle(th).fontSize)) || 12;
    for (const id of colIds) {
      const c = COL[id]; if (!c.fit) continue;
      // the header, with room for its sort arrow only while the list is sorted by this column
      let w = textWidth(c.title, `600 ${hfs}px ${fam}`) + (sortBy.key === id ? 14 : 0);
      for (const t of torrents) w = Math.max(w, textWidth(c.fit.text(t), `${fs}px ${fam}`));
      out[id] = Math.ceil(w) + c.fit.pad + 2;
    }
    const key = JSON.stringify(out);
    if (key === fitKey) return false;
    fitPx = out; fitKey = key;
    return true;
  }
  function applyWidths() {
    const cols = colIds.map((id) => COL[id]);
    const width = $("tbl").getBoundingClientRect().width || document.querySelector(".list").clientWidth || 1000;
    // every column is given in percent of the table (the browser does not resolve calc() with percent for
    // columns); a fitted column's percent follows from its pixels, so it keeps its size when the window changes
    const fixedPx = cols.reduce((a, c) => a + (c.fit ? fitPx[c.id] || 0 : 0), 0);
    const rest = Math.max(0, 100 - fixedPx / width * 100);
    const total = cols.reduce((a, c) => a + (c.fit ? 0 : widthOf(c)), 0) || 1;
    const cs = $("cols").children;
    cols.forEach((c, i) => {
      if (cs[i]) cs[i].style.width = (c.fit ? (fitPx[c.id] || 0) / width * 100 : widthOf(c) / total * rest).toFixed(4) + "%";
    });
  }
  try { new ResizeObserver(() => applyWidths()).observe(document.querySelector(".list")); } catch (_) { addEventListener("resize", applyWidths); }
  // header row and column widths follow the chosen columns
  function renderHead() {
    const cols = colIds.map((id) => COL[id]);
    $("head-row").innerHTML = cols.map((c) => `<th class="${c.cls}" data-sort="${c.id}" data-col="${c.id}"${c.tip ? ` title="${c.tip}"` : ""}>${c.title}${c.fit ? "" : `<i class="rs" data-rs="${c.id}" title="Потяните, чтобы изменить ширину; двойной клик — по умолчанию"></i>`}</th>`).join("");
    $("cols").innerHTML = cols.map(() => "<col>").join("");
    applyWidths();
  }
  function setCols(ids) { colIds = ids; saveCols(); renderHead(); render(); }

  // Pointer-driven so it behaves the same in the browser and in the desktop window.
  function track(e, move, done) {
    const onMove = (ev) => move(ev), onUp = (ev) => { document.removeEventListener("pointermove", onMove); document.removeEventListener("pointerup", onUp); document.removeEventListener("pointercancel", onUp); document.body.classList.remove("dragging"); done(ev); };
    document.addEventListener("pointermove", onMove); document.addEventListener("pointerup", onUp); document.addEventListener("pointercancel", onUp);
    document.body.classList.add("dragging");
  }

  // resize: drag the right edge of a header. The column takes from (or gives to) its right neighbour, so the
  // total stays the width of the window; for the last column the neighbour is the name. Double click puts
  // the default width back.
  $("head-row").addEventListener("pointerdown", (e) => {
    const h = e.target.closest(".rs"); if (!h || e.button !== 0) return;
    e.preventDefault();
    const ths = [...$("head-row").querySelectorAll("th[data-col]")];
    const idx = ths.findIndex((t) => t.dataset.col === h.dataset.rs);
    let nb = -1; // the neighbour on the right that is not fitted (the last column: the name)
    for (let k = idx + 1; k < ths.length; k++) if (!COL[ths[k].dataset.col].fit) { nb = k; break; }
    if (nb < 0) nb = ths.findIndex((t) => t.dataset.col === "name");
    if (idx < 0 || nb < 0 || nb === idx) return;
    const start = ths.map((t) => t.getBoundingClientRect().width), startX = e.clientX;
    let moved = false;
    track(e, (ev) => {
      const dx = Math.max(MIN_COL - start[idx], Math.min(ev.clientX - startX, start[nb] - MIN_COL));
      moved = true;
      ths.forEach((t, k) => { if (!COL[t.dataset.col].fit) colW[t.dataset.col] = Math.round(start[k] + (k === idx ? dx : k === nb ? -dx : 0)); });
      applyWidths();
    }, () => { if (moved) { suppressClick = true; setTimeout(() => (suppressClick = false), 0); saveColW(); } });
  });
  $("head-row").addEventListener("dblclick", (e) => {
    const h = e.target.closest(".rs"); if (!h) return;
    delete colW[h.dataset.rs]; saveColW(); applyWidths();
  });

  // move: drag a header sideways; a line shows where the column will land
  $("head-row").addEventListener("pointerdown", (e) => {
    const th = e.target.closest("th[data-col]"); if (!th || e.target.closest(".rs") || e.button !== 0) return;
    const from = th.dataset.col; if (PINNED.includes(from)) return; // the number and the name stay first
    const startX = e.clientX; let active = false, target = null, after = false;
    const clear = () => { for (const t of document.querySelectorAll("#head-row th")) t.classList.remove("drop-before", "drop-after", "drag-src"); };
    track(e, (ev) => {
      if (!active && Math.abs(ev.clientX - startX) < 6) return;
      active = true; th.classList.add("drag-src");
      target = null;
      for (const t of document.querySelectorAll("#head-row th[data-col]")) {
        const r = t.getBoundingClientRect();
        if (ev.clientX >= r.left && ev.clientX < r.right) { target = t; after = PINNED.includes(t.dataset.col) || ev.clientX > r.left + r.width / 2; }
      }
      for (const t of document.querySelectorAll("#head-row th")) t.classList.remove("drop-before", "drop-after");
      if (target && target !== th) target.classList.add(after ? "drop-after" : "drop-before");
    }, () => {
      clear();
      if (!active) return;
      suppressClick = true; setTimeout(() => (suppressClick = false), 0);
      if (!target || target === th) return;
      const to = PINNED.includes(target.dataset.col) ? "name" : target.dataset.col, ids = colIds.filter((id) => id !== from);
      ids.splice(ids.indexOf(to) + (after ? 1 : 0), 0, from);
      setCols(ids);
    });
  });
  renderHead();

  const colCtx = $("ctx");
  // ---------- density: large, standard (the default), compact (no left panel, like Transmission) ----------
  const DENSITIES = [["large", "Увеличенный", "крупные строки и отступы"], ["standard", "Стандартный", "по умолчанию"], ["compact", "Компактный", "без левой панели, прогресс линией"]];
  let density = document.documentElement.dataset.density || "standard";
  function setDensity(d) {
    if (!DENSITIES.some((x) => x[0] === d)) d = "standard";
    density = d;
    for (const r of document.querySelectorAll('input[name="dn"]')) r.checked = r.value === d; // the switch in the settings follows the hotkey
    if (d === "standard") delete document.documentElement.dataset.density; else document.documentElement.dataset.density = d;
    try { localStorage.setItem("uiDensity", d); } catch (_) {}
    if (typeof window.windowDensity === "function") window.windowDensity(d); // the app window takes the size of this density
    render(); // columns sized by their text are measured again in the new font
    dispatchEvent(new Event("resize"));
  }
  for (const r of document.querySelectorAll('input[name="dn"]')) r.checked = r.value === density;
  if (typeof window.windowDensity === "function") window.windowDensity(density); // tell the app window which density the page starts in
  $("st-resetwin").onclick = () => { if (typeof window.resetWindowSize === "function") window.resetWindowSize(); toast("Размер окна сброшен"); };
  for (const r of document.querySelectorAll('input[name="dn"]')) r.addEventListener("change", () => { if (r.checked) setDensity(r.value); });

  // right-click on the header: which columns to show
  function colMenu(x, y) {
    const items = COLS.map((c) => `<button role="menuitemcheckbox" aria-checked="${colIds.includes(c.id)}" data-col="${c.id}" ${c.always ? "disabled" : ""}><span class="ck">${colIds.includes(c.id) ? "✓" : ""}</span>${c.menu || c.title}</button>`);
    colCtx.innerHTML = items.join("") + '<hr><button role="menuitem" data-colreset="1">Столбцы по умолчанию</button>';
    colCtx.hidden = false;
    if (x !== undefined) { colCtx.style.left = Math.min(x, innerWidth - colCtx.offsetWidth - 8) + "px"; colCtx.style.top = Math.max(8, Math.min(y, innerHeight - colCtx.offsetHeight - 8)) + "px"; }
  }
  $("head-row").addEventListener("contextmenu", (e) => { e.preventDefault(); colMenu(e.clientX, e.clientY); });
  colCtx.addEventListener("click", (e) => {
    const b = e.target.closest("[data-col],[data-colreset]"); if (!b || b.disabled) return;
    e.stopPropagation(); // the menu stays open so several columns can be switched in a row
    if (b.dataset.colreset) { setCols([...DEFAULT_COLS]); return colMenu(); }
    const id = b.dataset.col;
    setCols(colIds.includes(id) ? colIds.filter((x) => x !== id) : [...colIds, id]);
    colMenu();
  });

  // ---------- height of the details panel ----------
  // Dragged by the bar above it (or with the arrow keys once it has focus), remembered.
  const detailsEl = $("details"), MIN_DETAILS = 120;
  function setDetailsH(px, save) {
    if (px == null) { detailsEl.style.height = ""; if (save) try { localStorage.removeItem("detailsH"); } catch (_) {} return; }
    const layoutH = document.querySelector(".layout").getBoundingClientRect().height + detailsEl.getBoundingClientRect().height;
    const h = Math.round(Math.min(Math.max(px, MIN_DETAILS), Math.max(MIN_DETAILS, layoutH - 260)));
    detailsEl.style.height = h + "px";
    if (save) try { localStorage.setItem("detailsH", String(h)); } catch (_) {}
  }
  try { const v = Number(localStorage.getItem("detailsH")); if (v > 0) setDetailsH(v, false); } catch (_) {}
  $("splitter").addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; e.preventDefault();
    const startY = e.clientY, startH = detailsEl.getBoundingClientRect().height;
    track(e, (ev) => setDetailsH(startH + startY - ev.clientY, false), () => setDetailsH(detailsEl.getBoundingClientRect().height, true));
  });
  $("splitter").addEventListener("dblclick", () => setDetailsH(null, true));
  $("splitter").addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 80 : 20, cur = detailsEl.getBoundingClientRect().height;
    if (e.key === "ArrowUp") { e.preventDefault(); setDetailsH(cur + step, true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setDetailsH(cur - step, true); }
  });
  addEventListener("resize", () => { if (detailsEl.style.height) setDetailsH(detailsEl.getBoundingClientRect().height, false); });

  // ---------- width of the left panel ----------
  const sideEl = $("side"), DEFAULT_SIDE = 224, MIN_SIDE = 150;
  function setSideW(px, save) {
    if (px == null) { sideEl.style.width = ""; if (save) try { localStorage.removeItem("sideW"); } catch (_) {} return; }
    const w = Math.round(Math.min(Math.max(px, MIN_SIDE), Math.max(MIN_SIDE, innerWidth * 0.5)));
    sideEl.style.width = w + "px";
    if (save) try { localStorage.setItem("sideW", String(w)); } catch (_) {}
  }
  try { const v = Number(localStorage.getItem("sideW")); if (v > 0) setSideW(v, false); } catch (_) {}
  $("side-split").addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; e.preventDefault();
    const startX = e.clientX, startW = sideEl.getBoundingClientRect().width;
    track(e, (ev) => setSideW(startW + ev.clientX - startX, false), () => setSideW(sideEl.getBoundingClientRect().width, true));
  });
  $("side-split").addEventListener("dblclick", () => setSideW(null, true));
  $("side-split").addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 80 : 20, cur = sideEl.getBoundingClientRect().width;
    if (e.key === "ArrowLeft") { e.preventDefault(); setSideW(cur - step, true); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setSideW(cur + step, true); }
  });
  addEventListener("resize", () => { if (sideEl.style.width) setSideW(sideEl.getBoundingClientRect().width, false); });

  // sorting by clicking a column header: ascending, descending, back to queue order
  $("tbl").tHead.addEventListener("click", (e) => {
    if (suppressClick || e.target.closest(".rs")) return;
    const th = e.target.closest("th[data-sort]"); if (!th) return;
    const k = th.dataset.sort;
    if (sortBy.key !== k) { sortBy.key = k; sortBy.dir = 1; } else if (sortBy.dir > 0) sortBy.dir = -1; else sortBy.key = "";
    saveSort(); render();
  });

  $("btn-toggle").onclick = () => {
    const list = chosen(); if (!list.length) return;
    const resume = list.every((t) => t.paused);
    each(list.filter((t) => t.paused === resume), (t) => post(t, resume ? "resume" : "pause"));
  };
  $("btn-pauseall").onclick = async () => {
    const pause = torrents.some((t) => !t.paused);
    try { await api("POST", "/api/pause-all", { paused: pause }); toast(pause ? "Все раздачи поставлены на паузу" : "Все раздачи продолжены"); refresh(); }
    catch (e) { toast(e.message, true); }
  };
  // Queue moves keep the relative order of the selection: going up, the first goes first.
  $("btn-up").onclick = () => each(chosen(), (t) => post(t, "queue", { move: "up" }));
  $("btn-down").onclick = () => each(chosen().reverse(), (t) => post(t, "queue", { move: "down" }));

  // Copy a stream link for an external player (VLC, mpv). Also prepares the torrent for
  // playback regardless of how the file ends up being opened (a pasted link, or the file
  // directly from Explorer): sequential mode is switched on, and the file's own priority
  // is raised, so a player opening it straight from disk still gets it fetched in order.
  async function copyLink(index) {
    const t = cur(); if (!t) return;
    if (!t.sequential) await api("POST", `/api/torrents/${t.hash}/sequential`, { enabled: true }).catch(() => {});
    await setPriority([index], "high");
    try {
      await copyText(location.origin + streamPath(t.hash, index));
      toast("Ссылка скопирована — вставьте её в VLC или mpv (Медиа → Открыть URL)");
    } catch (_) { toast("Не удалось скопировать ссылку", true); }
    refresh();
  }
  $("files").addEventListener("change", (e) => {
    const sel = e.target.closest("[data-prio]");
    if (sel) { const i = Number(sel.dataset.prio); setPriority(fileSel.has(i) && fileSel.size > 1 ? filesForAction() : [i], sel.value); }
    const ds = e.target.closest("[data-dprio]");
    if (ds && ds.value) setPriority(dirIdx.get(ds.dataset.dprio) || [], ds.value);
  });
  $("files").addEventListener("click", (e) => {
    const chev = e.target.closest("[data-toggle]");
    if (chev) {
      const t = cur(); if (!t) return;
      const o = openOf(t.hash), p = chev.dataset.toggle;
      if (o.has(p)) {
        o.delete(p);
        // a closed folder hides its files: they leave the selection, unless the whole folder is chosen (its row shows that)
        const idx = dirIdx.get(p) || [];
        if (!idx.every((i) => fileSel.has(i))) idx.forEach((i) => fileSel.delete(i));
      } else o.add(p);
      renderFiles(); return;
    }
    if (e.target.closest("select, button, option")) return;
    const row = e.target.closest(".file"); if (!row) return;
    // a double click on a file shows it in Explorer, as a double click on a torrent does (with Shift or Ctrl it only selects)
    if (!REMOTE && e.detail === 2 && row.dataset.dir === undefined && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const t = cur(); if (!t) return;
      getSelection().removeAllRanges();
      api("POST", `/api/torrents/${t.hash}/files/${row.dataset.i}/open`).catch((x) => toast(x.message, true));
      return;
    }
    if (row.dataset.dir !== undefined) dirClick(e, row.dataset.dir); else fileClick(e, Number(row.dataset.i));
  });
  // a click on the empty place of the files tab (between or below the rows) clears the selection, like in a list of torrents
  document.querySelector(".details-body").addEventListener("click", (e) => {
    if (tab !== "files" || !fileSel.size || e.target.closest(".file, select, button, option")) return;
    fileSel.clear(); fileAnchor = null; renderFileSel();
  });
  $("files").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && keyLetter(e) === "a") { e.preventDefault(); e.stopPropagation(); files.forEach((f) => fileSel.add(f.index)); renderFileSel(); }
    else if (e.key === "Escape" && fileSel.size) { e.stopPropagation(); fileSel.clear(); fileAnchor = null; renderFileSel(); }
    else if (e.key === "Delete" && fileSel.size) { e.preventDefault(); e.stopPropagation(); askDeleteFiles(); }
  });
  // right click on a file: the same priorities for the selection
  $("files").addEventListener("contextmenu", (e) => {
    const row = e.target.closest(".file"); if (!row) return;
    e.preventDefault();
    const own = row.dataset.dir !== undefined ? dirIdx.get(row.dataset.dir) || [] : [Number(row.dataset.i)], i = own[0];
    if (own.length && !own.every((x) => fileSel.has(x))) { fileSel.clear(); own.forEach((x) => fileSel.add(x)); fileAnchor = i; renderFileSel(); }
    const menu = $("ctx"), n = fileSel.size, t = cur();
    const recheckDisabled = !t || !t.hasMetadata || t.checking || !!t.moving;
    menu.innerHTML = `<div class="ctx-head">${n > 1 ? `Выбрано файлов: ${n}` : "Файл"}</div>` +
      PRIO.map(([v, name]) => `<button role="menuitem" data-fprio="${v}">${name}</button>`).join("") +
      "<hr>" + (REMOTE ? "" : `<button role="menuitem" data-fopen="${i}"${n > 1 ? " disabled" : ""}>Показать в Проводнике</button>`) +
      `<button role="menuitem" data-frecheck="1"${recheckDisabled ? " disabled" : ""}>${n > 1 ? "Проверить выбранные файлы" : "Проверить файл"}</button>` +
      `<button role="menuitem" class="danger" data-fdel="1">Удалить с диска…</button>`;
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + "px";
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + "px";
    menu.querySelector("button")?.focus();
  });
  // show one file in the file manager; delete the selected files from the disk after a confirmation
  $("ctx").addEventListener("click", async (e) => {
    const open = e.target.closest("[data-fopen]"), del = e.target.closest("[data-fdel]"), recheck = e.target.closest("[data-frecheck]");
    if (!open && !del && !recheck) return;
    e.stopPropagation(); $("ctx").hidden = true;
    if (open && !open.disabled) {
      const t = cur(); if (!t) return;
      try { await api("POST", `/api/torrents/${t.hash}/files/${open.dataset.fopen}/open`); } catch (x) { toast(x.message, true); }
    } else if (del) askDeleteFiles();
    else if (recheck && !recheck.disabled) recheckFiles(filesForAction());
  });
  function askDeleteFiles() {
    if (!fileSel.size) return;
    const chosen = files.filter((f) => fileSel.has(f.index));
    const onDisk = chosen.reduce((a, f) => a + f.size * f.progress, 0);
    $("filedel-text").textContent = `Будет удалено файлов: ${chosen.length}` + (onDisk > 0 ? ` (на диске около ${bytes(onDisk)})` : " (на диске их ещё нет)") +
      (chosen.length === 1 ? `: ${chosen[0].path.split("/").pop()}` : ".");
    $("dlg-filedel").showModal();
  }
  $("f-filedel").addEventListener("submit", async () => {
    const t = cur(); if (!t || !fileSel.size) return;
    const idx = filesForAction();
    try {
      const r = await api("POST", `/api/torrents/${t.hash}/files/delete`, { files: idx });
      toast(r && r.deleted ? `Удалено файлов: ${r.deleted}` : "Файлы отмечены «Не скачивать»");
    } catch (x) { toast(x.message, true); }
    fileSel.clear(); fileAnchor = null; renderFileSel(); refresh();
  });
  $("ctx").addEventListener("click", (e) => {
    const b = e.target.closest("[data-fprio]"); if (!b) return;

    e.stopPropagation(); $("ctx").hidden = true;
    setPriority(filesForAction(), b.dataset.fprio);
  });
  $("files").addEventListener("click", (e) => {
    const b = e.target.closest("[data-play]"); if (b) copyLink(Number(b.dataset.play));
  });
  // sidebar: one view at a time (a state, a label or a tracker)
  $("side").addEventListener("contextmenu", (e) => { e.preventDefault(); sideMenu(e.clientX, e.clientY); });
  $("ctx").addEventListener("click", (e) => {
    const b = e.target.closest("[data-sgshow],[data-sgswap],[data-sgfoldall]"); if (!b) return;
    e.stopPropagation(); // the menu stays open, so several things can be changed in a row
    if (b.dataset.sgshow) sideCfg.hidden = toggleIn(sideCfg.hidden, b.dataset.sgshow);
    else if (b.dataset.sgswap) sideCfg.order = [...sideCfg.order].reverse();
    else sideCfg.folded = sideCfg.order.every((g) => sideCfg.folded.includes(g)) ? [] : [...sideCfg.order];
    saveSideCfg(); applySideGroups(); sideMenu();
  });
  $("side").addEventListener("click", (e) => {
    const fold = e.target.closest("[data-sgfold]");
    if (fold) { sideCfg.folded = toggleIn(sideCfg.folded, fold.dataset.sgfold); saveSideCfg(); applySideGroups(); return; }
    if (e.target.closest("[data-more]")) { trackersOpen = !trackersOpen; render(); return; }
    const b = e.target.closest("[data-view]"); if (!b) return;
    const v = b.dataset.view;
    if (v.startsWith("s:")) { filter.state = v.slice(2); filter.label = ""; filter.tracker = ""; }
    else if (v.startsWith("t:")) { filter.tracker = v; filter.state = ""; filter.label = ""; }
    else { filter.label = v; filter.state = ""; filter.tracker = ""; }
    saveFilter(); render();
  });

  // move to another folder
  $("btn-move").onclick = () => {
    const list = chosen(); if (!list.length) return;
    const same = list.every((t) => t.savePath === list[0].savePath);
    $("mv-name").textContent = list.length === 1 ? `${list[0].name} — сейчас в: ${list[0].savePath}` : `Выбрано раздач: ${list.length}`;
    $("mv-input").value = same ? list[0].savePath || "" : "";
    $("mv-err").hidden = true; $("dlg-move").showModal(); $("mv-input").select();
  };
  $("f-move").addEventListener("submit", async (e) => {
    e.preventDefault(); const list = chosen(); const path = $("mv-input").value.trim(); if (!list.length || !path) return;
    // The first request shows a wrong folder in the dialog; later ones report through the toast.
    try { await post(list[0], "move", { path }); } catch (x) { $("mv-err").textContent = x.message; $("mv-err").hidden = false; return; }
    $("dlg-move").close(); toast("Перемещение начато");
    await each(list.slice(1), (t) => post(t, "move", { path }));
  });
  // ---------- push-style notifications ----------
  // A card in the corner of the window for events worth noticing (a check or a download finished). It goes
  // away by itself after a few seconds (not while the pointer is on it), by its cross, or with a click, which
  // also selects the torrent it is about.
  const PUSH_LIFE = 7000, PUSH_MAX = 4;
  const PUSH_ICON = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
    done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  };
  function push({ kind = "done", title, text, hash }) {
    const box = $("push");
    const card = document.createElement("div");
    card.className = "push " + kind; card.setAttribute("role", "status");
    card.style.setProperty("--life", PUSH_LIFE + "ms");
    card.innerHTML = `<span class="pi">${PUSH_ICON[kind] || PUSH_ICON.done}</span><span class="pt">${esc(title)}</span>` +
      `<button type="button" class="pc" aria-label="Закрыть">×</button><span class="px" title="${esc(text)}">${esc(text)}</span><i class="pbar"></i>`;
    let timer = 0, left = PUSH_LIFE, started = Date.now();
    const close = () => { clearTimeout(timer); if (card.classList.contains("out")) return; card.classList.add("out"); setTimeout(() => card.remove(), 230); };
    const arm = () => { started = Date.now(); timer = setTimeout(close, left); };
    card.addEventListener("pointerenter", () => { clearTimeout(timer); left -= Date.now() - started; });
    card.addEventListener("pointerleave", () => { if (left > 0) arm(); });
    card.querySelector(".pc").addEventListener("click", (e) => { e.stopPropagation(); close(); });
    card.addEventListener("click", () => { if (hash && torrents.some((t) => t.hash === hash)) { select(hash, null); render(); renderDetails(); } close(); });
    box.appendChild(card);
    while (box.querySelectorAll(".push:not(.out)").length > PUSH_MAX) box.querySelector(".push:not(.out)").remove(); // the oldest goes first
    arm();
  }

  // Push notifications tell about a change of a torrent's status, once, and about nothing else:
  //  - "Проверка завершена": a real check of local files (most of the pieces waited for it) is over;
  //  - "Загрузка завершена": a torrent that was downloading is complete.
  // A torrent that only waited (for its turn to be checked, or for its info) and then turned out to be
  // complete says nothing, and neither do the short blips of the engine while seeding. Several at once
  // (a start of the application brings many checks to an end) make one card, not a heap of them.
  let phaseSeen = null;
  const checkTrack = {}, pushedAt = {};
  const phaseOf = (t) => (t.checkQueued > 0 || !t.hasMetadata ? "waiting" : t.checking ? "checking" : t.progress >= 1 ? "complete" : "incomplete");
  function reportCompleted() {
    const now = {}, events = [];
    for (const t of torrents) {
      const ph = phaseOf(t), before = phaseSeen && phaseSeen[t.hash], prev = checkTrack[t.hash];
      now[t.hash] = ph;
      if (ph === "checking") {
        const seen = typeof t.checkProgress === "number" ? t.checkProgress : 1;
        checkTrack[t.hash] = { min: prev ? Math.min(prev.min, seen) : seen };
      } else if (prev && ph !== "waiting") { // the check is over (a torrent sent back to wait has not finished it)
        delete checkTrack[t.hash];
        if (prev.min < 0.95 && phaseSeen && !t.moving) events.push({ kind: "check", t });
        continue;
      }
      if (phaseSeen && !t.moving && before === "incomplete" && ph === "complete") events.push({ kind: "done", t });
    }
    phaseSeen = now;
    flushEvents(events);
  }
  function flushEvents(events) {
    const at = Date.now();
    for (const kind of ["check", "done"]) {
      const list = events.filter((e) => e.kind === kind && !(pushedAt[e.t.hash + kind] > at - 30000)); // the same torrent, the same news: once
      for (const e of list) pushedAt[e.t.hash + kind] = at;
      const title = kind === "check" ? "Проверка завершена" : "Загрузка завершена";
      if (list.length >= 3) {
        push({ kind, title, text: `${list.length} раздач: ${list.slice(0, 2).map((e) => e.t.name).join(", ")} и ещё ${list.length - 2}` });
      } else {
        for (const { t } of list) push({ kind, hash: t.hash, title, text: t.name + (kind === "check" && t.progress < 1 ? " — найдено " + Math.floor(t.progress * 100) + "%" : "") });
      }
    }
  }

  // ---------- statistics ----------
  // the period the statistics show: the session, the last day, week or month, or all time (remembered)
  let kPeriod = "all";
  try { kPeriod = localStorage.getItem("statsPeriod") || "all"; } catch (_) {}
  $("k-periods").addEventListener("click", (e) => {
    const b = e.target.closest("[data-period]"); if (!b) return;
    kPeriod = b.dataset.period; try { localStorage.setItem("statsPeriod", kPeriod); } catch (_) {}
    renderStats();
  });
  const PERIOD_DAYS = { day: 1, week: 7, month: 30 };
  function renderStats() {
    for (const b of document.querySelectorAll("#k-periods [data-period]")) b.setAttribute("aria-selected", String(b.dataset.period === kPeriod));
    const p = stats && stats.periods;
    let down, up, note = "";
    if (stats && kPeriod === "all") { down = stats.downloaded; up = stats.uploaded; }
    else if (p && kPeriod === "session") { down = p.session.down; up = p.session.up; note = `С запуска программы: ${when(p.sessionStart)}`; }
    else if (p && p[kPeriod]) {
      down = p[kPeriod].down; up = p[kPeriod].up;
      const since = p.since && !p.since.startsWith("0001") ? new Date(p.since) : null;
      if (!since || Date.now() - since.getTime() < PERIOD_DAYS[kPeriod] * 864e5 - 36e5) note = `Учёт по периодам ведётся с ${since ? since.toLocaleString(LOCALE) : "этого запуска"}`;
    }
    if (down !== undefined) {
      $("k-down").textContent = bytes(down); $("k-up").textContent = bytes(up);
      $("k-ratio").textContent = kPeriod === "all" ? stats.ratio.toFixed(2) : down > 0 ? (up / down).toFixed(2) : "—";
    }
    $("k-note").hidden = !note; $("k-note").textContent = note;
    $("k-count").textContent = torrents.length;

    const top = [...torrents].filter((t) => t.uploaded > 0).sort((a, b) => b.uploaded - a.uploaded).slice(0, 5);
    $("k-top-wrap").hidden = top.length === 0;
    $("k-top").innerHTML = top.map((t) => `<div class="toprow"><span title="${esc(t.name)}">${esc(t.name)}</span><span>${bytes(t.uploaded)}</span><span>${t.ratio.toFixed(2)}</span></div>`).join("");
  }
  $("btn-stats").onclick = () => { renderStats(); $("dlg-stats").showModal(); };

  // the text of a torrent's error, in English from its code when the server gave one
  function errText(t) { return window.__trCode(t.errorCode, t.errorArgs, t.error); }
  const shownErrors = {};
  function reportErrors() {
    for (const t of torrents) {
      const key = t.error || "";
      if (key && shownErrors[t.hash] !== key) toast(`«${t.name}»: ${t.errorKind === "disk_full" ? (noSpaceText(t.errorCode, t.errorArgs) ? lowerFirst(errText(t)) + ". Освободите место и нажмите «Продолжить»" : "не хватает места на диске. Освободите место и нажмите «Продолжить»") : t.errorKind === "write" ? "не удалось записать данные на диск, раздача остановлена" : t.errorKind === "missing" ? "файлы не найдены, раздача остановлена. Верните их на место — она проверит их и продолжит сама, или нажмите «Продолжить», чтобы скачать их заново" : errText(t)}`, true);
      shownErrors[t.hash] = key;
    }
  }
  const shownMoveMsg = {};
  function reportMoves() {
    for (const t of torrents) {
      const why = t.moveErrorCode ? lowerFirst(window.__trCode(t.moveErrorCode, t.moveErrorArgs, t.moveError)) : t.moveError;
      const msg = t.moveError ? `Не удалось переместить «${t.name}»: ${why}` : t.moveNote ? `«${t.name}»: ${t.moveNote}` : "";
      if (msg && shownMoveMsg[t.hash] !== msg) toast(msg, !!t.moveError);
      shownMoveMsg[t.hash] = msg;
    }
  }

  // The letter of a shortcut, whatever the keyboard layout is: with a Russian one e.key is "ф" for the
  // key that types "a", so shortcuts are matched by the Latin letter when the key has one and by its
  // physical position (e.code) when it does not.
  function keyLetter(e) {
    if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
    return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : "";
  }
  // Where the last click was: Ctrl+A over the details panel keeps its usual meaning (select the text there).
  let clickInDetails = false;
  document.addEventListener("pointerdown", (e) => { clickInDetails = !!e.target.closest("#details"); }, true);

  // keyboard: works when no dialog is open and no field has the focus
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") { if (e.key === "Escape") e.target.blur(); return; }
    const mod = e.ctrlKey || e.metaKey, k = keyLetter(e);
    if (mod && k === "a") {
      if (clickInDetails || e.target.closest("#details")) { // in the details panel it means "everything on this tab", not the whole page
        e.preventDefault();
        if (tab === "files") { files.forEach((f) => fileSel.add(f.index)); renderFileSel(); }
        else { const pane = $(PANES[tab]); if (pane && !pane.hidden) getSelection().selectAllChildren(pane); }
        return;
      }
      e.preventDefault(); shownHashes.forEach((h) => sel.add(h)); render();
    }
    else if (mod && e.shiftKey && k === "d") { e.preventDefault(); setDensity(DENSITIES[(DENSITIES.findIndex((x) => x[0] === density) + 1) % DENSITIES.length][0]); }
    else if ((mod && k === "f") || e.key === "/" || (!mod && !e.shiftKey && e.code === "Slash")) { e.preventDefault(); openSearch(true); }
    else if (e.key === "Escape") { sel.clear(); anchor = null; render(); }
    else if (e.key === "Delete") { if (chosen().length) { e.preventDefault(); $("btn-remove").click(); } }
    else if (e.key === " ") { if (chosen().length) { e.preventDefault(); $("btn-toggle").click(); } }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!shownHashes.length) return;
      e.preventDefault();
      const at = shownHashes.indexOf(anchor), step = e.key === "ArrowDown" ? 1 : -1;
      const next = shownHashes[Math.min(shownHashes.length - 1, Math.max(0, at < 0 ? (step > 0 ? 0 : shownHashes.length - 1) : at + step))];
      select(next, e.shiftKey ? { shiftKey: true } : null);
      document.querySelector(`#rows tr[data-h="${next}"]`)?.scrollIntoView({ block: "nearest" });
    }
  });

  // create a .torrent from local data
  let creating = false;
  $("btn-create").onclick = () => {
    for (const id of ["cr-src", "cr-out", "cr-trackers", "cr-comment"]) $(id).value = "";
    $("cr-piece").value = "0"; $("cr-seed").checked = true; $("cr-private").checked = false;
    $("cr-err").hidden = true; $("cr-status").hidden = true; $("cr-go").disabled = false; creating = false;
    $("dlg-create").showModal(); $("cr-src").focus();
  };
  $("dlg-create").addEventListener("cancel", (e) => { if (creating) e.preventDefault(); }); // do not close while hashing
  $("f-create").addEventListener("submit", async (e) => {
    e.preventDefault(); if (creating) return;
    const body = {
      source: $("cr-src").value.trim(), output: $("cr-out").value.trim(), comment: $("cr-comment").value.trim(),
      trackers: $("cr-trackers").value.split("\n").map((s) => s.trim()).filter(Boolean),
      pieceLength: Number($("cr-piece").value) || 0, seed: $("cr-seed").checked, private: $("cr-private").checked,
    };
    $("cr-err").hidden = true;
    let job;
    try { job = await api("POST", "/api/create", body); } catch (x) { $("cr-err").textContent = x.message; $("cr-err").hidden = false; return; }
    creating = true; $("cr-go").disabled = true; $("cr-status").hidden = false;
    const t0 = Date.now();
    while (job.running) {
      $("cr-status").textContent = `Создание… ${Math.round((Date.now() - t0) / 1000)} с (считаются хэши ${bytes(job.size)} данных, для больших файлов это может занять несколько минут)`;
      await new Promise((r) => setTimeout(r, 1000));
      try { job = await api("GET", `/api/create/${job.id}`); } catch (x) { job.running = false; job.error = x.message; }
    }
    creating = false; $("cr-go").disabled = false;
    if (job.error) { $("cr-status").hidden = true; $("cr-err").textContent = job.error; $("cr-err").hidden = false; refresh(); return; }
    $("dlg-create").close();
    toast(`Готово: ${job.output}` + (job.seeding ? " — раздача добавлена в список" : ""));
    refresh();
  });

  $("btn-open").onclick = async () => { const t = cur(); if (t) { try { await post(t, "open-folder"); } catch (x) { toast(x.message, true); } } };

  // right-click menu on rows: the same actions as the toolbar, for the current selection
  const ctx = $("ctx");
  const hideCtx = () => { ctx.hidden = true; };
  $("rows").addEventListener("contextmenu", (e) => {
    const tr = e.target.closest("tr"); if (!tr) return;
    e.preventDefault();
    if (!sel.has(tr.dataset.h)) select(tr.dataset.h, null);
    const list = chosen(), one = list.length === 1, busy = list.some((t) => t.moving);
    const allPaused = list.every((t) => t.paused);
    const items = [
      [allPaused ? "Продолжить" : "Приостановить", "btn-toggle", busy],
      [one && !REMOTE ? "Показать в Проводнике" : undefined, "btn-open", false],
      [null],
      ["Метка…", "btn-label", busy], ["Переместить в другую папку…", "btn-move", busy || list.some((t) => !t.hasMetadata)],
      [one ? "Проверить файлы" : undefined, "btn-recheck", busy || !list[0]?.hasMetadata],
      ["Выше в очереди", "btn-up", busy], ["Ниже в очереди", "btn-down", busy],
      [null],
      ["Удалить…", "btn-remove", busy, true],
    ];
    ctx.innerHTML = items.map(([label, id, disabled, danger]) => label === null ? "<hr>" : label === undefined ? "" :
      `<button role="menuitem" data-act="${id}" ${disabled ? "disabled" : ""} class="${danger ? "danger" : ""}">${label}</button>`).join("").replace(/(<hr>){2,}/g, "<hr>");
    ctx.hidden = false;
    ctx.style.left = Math.min(e.clientX, innerWidth - ctx.offsetWidth - 8) + "px";
    ctx.style.top = Math.min(e.clientY, innerHeight - ctx.offsetHeight - 8) + "px";
    ctx.querySelector("button:not(:disabled)")?.focus();
  });
  ctx.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]"); if (!b || b.disabled) return; hideCtx();
    if (b.dataset.act === "btn-recheck") recheckCurrent(); else $(b.dataset.act).click();
  });
  document.addEventListener("click", (e) => { if (!ctx.contains(e.target)) hideCtx(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideCtx(); }, true);
  addEventListener("blur", hideCtx); addEventListener("resize", hideCtx);
  $("rows").addEventListener("scroll", hideCtx); document.querySelector(".list").addEventListener("scroll", hideCtx);

  // filters
  $("f-q").value = filter.q; $("f-state").value = filter.state;
  $("f-q").addEventListener("input", (e) => { filter.q = e.target.value; saveFilter(); render(); renderSearchButton(); });
  // The field is open while it has a query or the focus; a click on the magnifier opens it, or closes it when it is empty.
  function openSearch(open, focus = open) {
    const box = $("search"), input = $("f-q");
    box.classList.toggle("open", open);
    input.tabIndex = open ? 0 : -1;
    $("btn-search").setAttribute("aria-expanded", open);
    if (open && focus) { input.focus(); input.select(); }
  }
  function renderSearchButton() { $("btn-search").classList.toggle("on", !!filter.q); }
  $("btn-search").onclick = () => openSearch(!($("search").classList.contains("open") && !$("f-q").value));
  $("f-q").addEventListener("blur", () => { if (!$("f-q").value) setTimeout(() => { if (document.activeElement !== $("f-q") && document.activeElement !== $("btn-search")) openSearch(false); }, 120); });
  $("f-q").addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if ($("f-q").value) { $("f-q").value = ""; filter.q = ""; saveFilter(); render(); renderSearchButton(); } else { openSearch(false); $("btn-search").focus(); }
  });
  if (filter.q) openSearch(true, false); // a query left from the last time keeps the field open
  renderSearchButton();

  $("f-state").addEventListener("change", (e) => { filter.state = e.target.value; saveFilter(); render(); });
  $("f-label").addEventListener("change", (e) => { filter.label = e.target.value; saveFilter(); render(); });
  $("f-tracker").addEventListener("change", (e) => { filter.tracker = e.target.value; saveFilter(); render(); });

  // label
  $("btn-label").onclick = () => {
    const list = chosen(); if (!list.length) return;
    $("lb-name").textContent = list.length === 1 ? list[0].name : `Выбрано раздач: ${list.length}`;
    $("lb-input").value = list.every((t) => t.label === list[0].label) ? list[0].label || "" : "";
    $("dlg-label").showModal(); $("lb-input").select(); $("lb-input").click();
  };
  $("f-label-form").addEventListener("submit", (e) => {
    e.preventDefault(); const list = chosen(); if (!list.length) return;
    const label = $("lb-input").value.trim();
    $("dlg-label").close();
    each(list, (t) => post(t, "label", { label }));
  });

  // peers added by hand: they are kept with the torrent, and one that has gone silent for long is offered for removal
  const PEER_WHY = { format: "нужен адрес вида хост:порт", port: "порт должен быть от 1 до 65535", address: "такой адрес не может быть у пира", resolve: "не удалось найти адрес по имени" };
  let manualPeers = { hash: "", at: 0, list: [] };
  function drawStaleChip() {
    const t = cur(), chip = $("peer-stale");
    const n = t && tab === "peers" && manualPeers.hash === t.hash ? manualPeers.list.filter((p) => p.stale).length : 0;
    chip.hidden = n === 0;
    if (n) chip.textContent = `Давно не отвечают: ${n}`;
  }
  async function loadManualPeers(t, force) {
    if (!t) return [];
    if (!force && manualPeers.hash === t.hash && Date.now() - manualPeers.at < 20000) { drawStaleChip(); return manualPeers.list; }
    try { manualPeers = { hash: t.hash, at: Date.now(), list: await api("GET", `/api/torrents/${t.hash}/manual-peers`) }; }
    catch (_) { if (manualPeers.hash !== t.hash) return []; }
    drawStaleChip();
    return manualPeers.list;
  }
  const daysAgo = (s) => (s && !s.startsWith("0001") ? Math.floor((Date.now() - new Date(s).getTime()) / 86400000) : null);
  function peerStatus(p) {
    if (p.connected) return { cls: "ok", text: "подключён" };
    const d = daysAgo(p.lastSeen) ?? daysAgo(p.added);
    const when = d === null ? "связи ещё не было" : d === 0 ? "связь была сегодня" : `связи нет ${d} дн.`;
    return p.stale ? { cls: "bad", text: `давно не отвечает: ${when}` } : { cls: "", text: when };
  }
  function drawSavedPeers() {
    const list = manualPeers.list, stale = list.filter((p) => p.stale);
    $("pe-saved").hidden = list.length === 0;
    $("pe-list").innerHTML = list.map((p) => {
      const s = peerStatus(p);
      return `<div class="pe-row"><span class="pe-addr">${esc(p.addr)}</span><span class="pe-st ${s.cls}">${esc(s.text)}</span><button type="button" class="btn small" data-rmpeer="${esc(p.addr)}" title="Забыть этого пира и закрыть соединение с ним" aria-label="Удалить ${esc(p.addr)}">✕</button></div>`;
    }).join("");
    $("pe-clean").hidden = stale.length === 0;
    if (stale.length) $("pe-clean").textContent = `Удалить давно не отвечающих (${stale.length})`;
  }
  async function openPeersDialog(fresh) {
    const t = cur(); if (!t) return;
    $("pe-name").textContent = t.name || t.hash;
    if (fresh) { $("pe-input").value = ""; $("pe-err").hidden = true; }
    await loadManualPeers(t, true);
    drawSavedPeers();
    if (!$("dlg-peers").open) $("dlg-peers").showModal();
    $("pe-input").focus();
  }
  $("peer-add").onclick = () => openPeersDialog(true);
  $("peer-stale").onclick = () => openPeersDialog(true);
  async function removeSavedPeers(addrs) {
    const t = cur(); if (!t || !addrs.length) return;
    try { await api("POST", `/api/torrents/${t.hash}/manual-peers/remove`, { addrs }); }
    catch (x) { toast(x.message, true); return; }
    await loadManualPeers(t, true);
    drawSavedPeers();
    renderDetails();
  }
  $("pe-list").addEventListener("click", (e) => { const b = e.target.closest("[data-rmpeer]"); if (b) removeSavedPeers([b.dataset.rmpeer]); });
  $("pe-clean").onclick = () => removeSavedPeers(manualPeers.list.filter((p) => p.stale).map((p) => p.addr));
  $("f-peers").addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = cur(); if (!t) { $("dlg-peers").close(); return; }
    const peers = $("pe-input").value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!peers.length) { $("pe-err").textContent = "Введите хотя бы один адрес."; $("pe-err").hidden = false; return; }
    let r;
    try { r = await post(t, "peers", { peers }); }
    catch (x) { $("pe-err").textContent = x.message; $("pe-err").hidden = false; return; }
    const errs = r.errors || [];
    if (r.added + r.known > 0) toast(r.added ? `Пиров добавлено: ${r.added}` + (r.known ? `, уже были известны: ${r.known}` : "") : `Эти пиры уже известны раздаче: ${r.known}`);
    await loadManualPeers(t, true);
    if (!errs.length) { $("dlg-peers").close(); renderDetails(); return; }
    // what was fine is done; what was not stays in the box, each with its reason
    $("pe-input").value = errs.map((x) => x.addr).join("\n");
    $("pe-err").textContent = errs.map((x) => `${x.addr} — ${PEER_WHY[x.reason] || "не подошёл"}`).join("\n");
    $("pe-err").style.whiteSpace = "pre-line";
    $("pe-err").hidden = false;
    drawSavedPeers();
  });

  // remove
  let removing = [];
  $("btn-remove").onclick = () => {
    removing = chosen(); if (!removing.length) return;
    const names = removing.slice(0, 3).map((t) => t.name || t.hash.slice(0, 8)).join(", ");
    $("rm-title").textContent = removing.length === 1 ? "Удалить раздачу?" : `Удалить раздачи (${removing.length})?`;
    $("rm-name").textContent = removing.length > 3 ? `${names} и ещё ${removing.length - 3}` : names;
    $("rm-data").checked = false; $("dlg-remove").showModal();
  };
  $("f-remove").addEventListener("submit", async (e) => {
    e.preventDefault();
    const list = removing, withData = $("rm-data").checked;
    $("dlg-remove").close();
    await each(list, (t) => api("DELETE", `/api/torrents/${t.hash}${withData ? "?data=1" : ""}`),
      withData ? "Удалено вместе с файлами и копиями .torrent" : "Удалено из списка (файлы остались)");
    for (const t of list) if (!torrents.some((x) => x.hash === t.hash)) sel.delete(t.hash);
    render();
  });

  // ---------- "Add torrents" dialog ----------
  // A list of torrents (files, magnet links, infohashes), each with its own options and, for
  // .torrent files, a choice of files. "Apply to all" copies one entry's options to the rest.
  let addInfo = null;        // what GET /api/add-dialog returned
  let adItems = [];          // the entries on the list
  let adSel = -1;            // index of the selected entry
  let adTab = "files";
  let adBusy = false;

  const optDefaults = () => {
    const d = addInfo.defaults;
    return { savePath: "", moveDoneOn: d.moveDoneEnabled || !!addInfo.moveCompletedDir, moveDone: d.moveDone || "", label: "", paused: !!d.paused, sequential: !!d.sequential,
      edgePieces: !!d.edgePieces, skipCheck: !!d.skipCheck, preallocate: !!addInfo.preallocate, maxConns: 0 };
  };
  const adCur = () => adItems[adSel];

  // In the desktop app the dialog is a window of its own (see ?window=add): the files that were dropped are queued for
  // it, and the app is asked to open it. Without that (a browser) or when the app cannot (inline), the dialog is here.
  async function openAdd(files, inline) {
    if (!ADD_WINDOW && !inline && typeof window.openAddWindow === "function") {
      try {
        for (const f of files || []) {
          const fd = new FormData(); fd.append("file", f);
          const st = await api("POST", "/api/stage", fd);
          await api("POST", "/api/pending-add", { stage: st.id });
        }
      } catch (x) { toast(x.message, true); return; }
      let err = "";
      try { err = await window.openAddWindow(); } catch (x) { err = String(x); }
      if (!err) return;
      files = undefined; // the window could not be opened: what was queued shows up here after a while, the dialog opens now
    }
    try { addInfo = await api("GET", "/api/add-dialog"); } catch (x) { return toast(x.message, true); }
    if (!$("dlg-add").open) {
      adItems = []; adSel = -1; adTab = "files"; adBusy = false; $("addw-err").hidden = true;
      renderAdd(); $("dlg-add").showModal();
    }
    if (files && files.length) await stageFiles(files);
  }

  // The Linux program shows its window in the user's own browser, where nothing is bound to the page: the system section
  // of the settings asks the program over the API instead (see api.Desktop). The texts there speak of Windows; here
  // they speak of the desktop, and the window's own settings (closing, size) are not shown, as there is no window.
  const BROWSER_APP = !window.__equinoxDesktop && !!window.__equinoxBrowserApp;
  const SYSTEM_SECTION = !!window.__equinoxDesktop || BROWSER_APP;
  if (BROWSER_APP) {
    const tryApi = async (method, path, body) => { try { await api(method, path, body); return ""; } catch (x) { return x.message; } };
    window.getAutostart = async () => !!(await api("GET", "/api/desktop/autostart")).on;
    window.setAutostart = (on) => tryApi("PUT", "/api/desktop/autostart", { on });
    window.registerHandlers = () => tryApi("POST", "/api/desktop/default-app");
    $("st-autostart-t").textContent = "Запускать при входе в систему";
    $("st-starthidden-h").textContent = "Тихий запуск: браузер не открывается, раздачи работают. Действует на запуск при входе в систему";
    $("fs-window").hidden = true;
    $("st-notify-t").textContent = "Показывать уведомление, когда загрузка завершена или раздача остановлена лимитом";
    $("st-assoc-h").textContent = "Чтобы файлы .torrent и magnet-ссылки (в том числе из браузера) сразу открывались в Equinox, сделайте его программой по умолчанию.";
  }

  // A magnet link or .torrent file opened from outside the app (Explorer, a second launch) lands
  // here instead of being added at once, so it shows up in the same dialog as anything dropped or
  // typed by hand.
  async function checkPendingAdd() {
    if (!window.__equinoxDesktop && !window.__equinoxBrowserApp) return;
    let items;
    try { items = await api("GET", "/api/pending-add" + (ADD_WINDOW ? "?for=window" : "")); } catch (_) { return; }
    if (!items || !items.length) return;
    await openAdd(undefined, true); // what has waited so long that no window came for it: the dialog is here
    for (const p of items) {
      if (p.kind === "magnet" && p.magnet) addLinks(p.magnet);
      else if (p.kind === "stage" && p.stage) await attachStaged(p.stage);
    }
    renderAdd();
  }
  async function attachStaged(id) {
    let st;
    try { st = await api("GET", `/api/stage/${id}`); } catch (x) { toast(x.message, true); return; }
    if (adItems.some((x) => x.hash === st.hash)) return; // already on the list
    adItems.push({ kind: "file", name: st.name, size: st.size, hash: st.hash, exists: st.exists, stage: st.id, files: st.files || [],
      sel: (st.files || []).map(() => true), open: null, opts: optDefaults(), error: "" });
    adSel = adItems.length - 1;
  }

  async function stageFiles(list) {
    for (const f of list) {
      const fd = new FormData(); fd.append("file", f);
      try {
        const st = await api("POST", "/api/stage", fd);
        adItems.push({ kind: "file", name: st.name, size: st.size, hash: st.hash, exists: st.exists, stage: st.id, files: st.files || [],
          sel: (st.files || []).map(() => true), open: null, opts: optDefaults(), error: "" });
        adSel = adItems.length - 1;
      } catch (x) { toast(`${f.name}: ${x.message}`, true); }
    }
    renderAdd();
  }

  // Parses the lines first and adds nothing if one of them is not understood, so the text can
  // be corrected and sent again without duplicates; entries already on the list are skipped.
  function addLinks(text) {
    const found = [], bad = [];
    for (const raw of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      if (/^magnet:/i.test(raw)) {
        const q = new URLSearchParams(raw.slice(raw.indexOf("?") + 1));
        const hash = (q.get("xt") || "").replace(/^urn:btih:/i, "").toLowerCase();
        found.push({ kind: "magnet", name: q.get("dn") || (hash ? "magnet: " + hash.slice(0, 12) + "…" : "magnet"), size: 0, hash, exists: false, magnet: raw });
      } else if (/^[0-9a-f]{40}$/i.test(raw) || /^[a-z2-7]{32}$/i.test(raw)) {
        found.push({ kind: "hash", name: raw, size: 0, hash: raw.toLowerCase(), exists: false, infohash: raw });
      } else bad.push(raw.length > 60 ? raw.slice(0, 60) + "…" : raw);
    }
    if (bad.length) return bad;
    for (const e of found) {
      if (e.hash && adItems.some((x) => x.hash === e.hash)) continue;
      adItems.push({ ...e, opts: optDefaults(), error: "" });
      adSel = adItems.length - 1;
    }
    return bad;
  }

  // A magnet link or a direct link to a .torrent file, added the way a dropped file is (see the "drop" handler
  // below, the only place this is used): queued for the window for adding torrents if there is one to open or
  // wake, falling back to the dialog in this window if that does not work.
  async function openAddLink(link) {
    const web = /^https?:\/\//i.test(link);
    const stageOne = () => api("POST", "/api/stage-url", { url: link });
    if (!ADD_WINDOW && typeof window.openAddWindow === "function") {
      try {
        if (web) await api("POST", "/api/pending-add", { stage: (await stageOne()).id });
        else await api("POST", "/api/pending-add", { magnet: link });
      } catch (x) { toast(x.message, true); return; }
      let err = "";
      try { err = await window.openAddWindow(); } catch (x) { err = String(x); }
      if (!err) return;
    }
    await openAdd(undefined, true);
    if (web) { try { await attachStaged((await stageOne()).id); } catch (x) { toast(x.message, true); } }
    else { const bad = addLinks(link); if (bad.length) toast(`Не похоже на ссылку: ${bad.join("; ")}`, true); }
    renderAdd();
  }
  // -- list
  function renderAdd() {
    const n = adItems.length;
    $("addw-title").textContent = `Добавить раздачи (${n})`;
    $("addw-list").innerHTML = n === 0 ? '<div class="none">Список пуст. Добавьте .torrent файлы, ссылки (magnet или на .torrent) или infohash.</div>' :
      adItems.map((e, i) => `<div class="addw-row" role="option" data-i="${i}" aria-selected="${i === adSel}">
        <span class="nm" title="${esc(e.name)}">${esc(e.name)}</span>
        ${e.kind === "magnet" ? '<span class="badge">magnet</span>' : e.kind === "hash" ? '<span class="badge">infohash</span>' : ""}
        ${e.exists ? '<span class="badge warn">уже добавлена</span>' : ""}
        ${e.error ? `<span class="badge bad" title="${esc(e.error)}">ошибка</span>` : ""}
        <span class="sz">${e.size ? bytes(e.size) : ""}</span></div>`).join("");
    $("addw-remove").disabled = adSel < 0 || adBusy;
    $("addw-go").disabled = n === 0 || adBusy;
    $("addw-go").textContent = n > 1 ? `Добавить (${n})` : "Добавить";
    renderAdFiles(); fillOpts();
    const err = adCur() && adCur().error;
    $("addw-err").hidden = !err; if (err) $("addw-err").textContent = `${adCur().name}: ${err}`;
    fitAddWindow();
  }
  // The window made for adding is as high as the dialog needs: low with "Ещё" folded, higher with it open. The page
  // works out the height (the parts above the files and options, the taller of the options and a few rows of files,
  // the buttons below) and the program sets the window to it.
  // Until the window has its new height, the content may be taller than the window for a moment: no scroll bar is
  // shown in that moment (it would flash up and vanish), the class "fitting" hides it until the window is resized.
  let fitTimer = 0, fitDone = 0;
  const fitEnd = () => { clearTimeout(fitDone); $("dlg-add").classList.remove("fitting"); };
  addEventListener("resize", () => { if ($("dlg-add").classList.contains("fitting")) { clearTimeout(fitDone); fitDone = setTimeout(fitEnd, 60); } });
  // the fonts can come after the first measure and make the texts longer
  if (ADD_WINDOW && document.fonts) document.fonts.ready.then(() => { if ($("dlg-add").open) fitAddWindow(); });
  function fitAddWindow() {
    if (!ADD_WINDOW || typeof window.resizeAddWindow !== "function") return;
    $("dlg-add").classList.add("fitting"); // at once, before the next paint
    clearTimeout(fitDone); fitDone = setTimeout(fitEnd, 400); // the height did not change, or the window did not answer
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      const d = $("dlg-add"), split = d.querySelector(".addw-split"), foot = d.querySelector(":scope > .row-end");
      if (!d.open || !split || !foot) return;
      const cs = getComputedStyle(d);
      // measured as if nothing were scrolled: when the window was too low and the dialog or the options were scrolled
      // down, the parts would come out shorter than they are and the window would stay too low
      const above = split.getBoundingClientRect().top - d.getBoundingClientRect().top + d.scrollTop;
      const err = $("addw-err").hidden ? 0 : $("addw-err").getBoundingClientRect().height + 8;
      // the options' own height (the column itself is stretched to the window, so its last item is measured), or
      // room for a few rows of files
      const side = $("addw-opts"), kids = [...side.children].filter((k) => k.offsetParent !== null);
      const last = kids[kids.length - 1];
      const body = Math.max(last ? last.getBoundingClientRect().bottom - side.getBoundingClientRect().top + side.scrollTop : 0, 220);
      const need = above + body + err + foot.getBoundingClientRect().height + parseFloat(cs.paddingBottom) + 14;
      window.resizeAddWindow(Math.ceil(need * (window.devicePixelRatio || 1)));
    }, 30);
  }

  // -- files tab: a tree with check boxes
  function fileTree(e) {
    const root = { name: e.name, path: "", dirs: new Map(), files: [] };
    e.files.forEach((f, i) => {
      if (f.pad) return; // zeros between files (BEP 47): kept for the indexes, never shown
      const parts = (f.path || e.name).split("/");
      let node = root;
      for (const p of parts.slice(0, -1)) {
        if (!node.dirs.has(p)) node.dirs.set(p, { name: p, path: node.path + p + "/", dirs: new Map(), files: [] });
        node = node.dirs.get(p);
      }
      node.files.push({ i, name: parts[parts.length - 1], size: f.size });
    });
    return root;
  }
  const treeIdx = (n) => [...n.files.map((f) => f.i), ...[...n.dirs.values()].flatMap(treeIdx)];

  // Selection changes keep the tree DOM (and its scroll position and focused checkbox).
  function updateAdFileSelection() {
    const box = $("addw-files"), e = adCur();
    if (!e || e.kind !== "file") return;
    const dirs = new Map();
    function count(n) {
      let total = n.files.length, picked = 0;
      for (const f of n.files) if (e.sel[f.i]) picked++;
      for (const d of n.dirs.values()) {
        const c = count(d); total += c.total; picked += c.picked;
      }
      const result = { total, picked };
      dirs.set(n.path, result);
      return result;
    }
    const all = count(fileTree(e));
    for (const c of box.querySelectorAll("input[data-file]")) c.checked = !!e.sel[Number(c.dataset.file)];
    for (const c of box.querySelectorAll("input[data-dir]")) {
      const d = dirs.get(c.dataset.dir);
      if (!d) continue;
      c.checked = d.total > 0 && d.picked === d.total;
      c.indeterminate = d.picked > 0 && d.picked < d.total;
      c.dataset.state = c.indeterminate ? "some" : c.checked ? "all" : "none";
    }
    const pickedSize = e.files.reduce((a, f, i) => a + (e.sel[i] && !f.pad ? f.size : 0), 0);
    box.querySelector(".tree-tools .muted").textContent = `Выбрано ${all.picked} из ${all.total} · ${bytes(pickedSize)}`;
  }

  function renderAdFiles(keepScroll = false) {
    const box = $("addw-files"), e = adCur();
    if (!e) { box.innerHTML = '<p class="note">Выберите раздачу из списка.</p>'; return; }
    if (e.kind !== "file") {
      box.innerHTML = '<p class="note">Список файлов появится после получения метаданных. Чтобы выбрать файлы до начала загрузки, отметьте справа «Добавить в паузе» и выберите файлы в панели подробностей.</p>';
      return;
    }
    const scrollTop = keepScroll ? (box.querySelector(".tree")?.scrollTop || 0) : 0;
    const root = fileTree(e);
    if (e.open === null) { // expand everything unless the tree is huge
      e.open = new Set([""]);
      if (e.files.length <= 300) { const walk = (n) => { e.open.add(n.path); n.dirs.forEach(walk); }; walk(root); }
    }
    const rows = [];
    const draw = (n, depth) => {
      const idx = treeIdx(n), on = idx.filter((i) => e.sel[i]).length, total = idx.reduce((a, i) => a + e.files[i].size, 0);
      const state = on === 0 ? "none" : on === idx.length ? "all" : "some";
      const isRoot = n.path === "", single = isRoot && e.files.length === 1;
      if (!isRoot) { // the top level itself gets no row: its folder is the torrent's own

        const open = e.open.has(n.path);
        rows.push(`<div class="tree-row" style="padding-left:${depth * 18}px"><button type="button" class="fold" data-fold="${esc(n.path)}" aria-label="Свернуть или развернуть">${open ? "▾" : "▸"}</button>
          <input type="checkbox" data-dir="${esc(n.path)}" data-state="${state}" ${state === "all" ? "checked" : ""} aria-label="${esc(n.name)}"><span class="nm" title="${esc(n.name)}">${esc(n.name)}</span><span class="sz">${bytes(total)}</span></div>`);
        if (!open) return;
      }
      for (const d of n.dirs.values()) draw(d, isRoot ? 0 : depth + 1);
      for (const f of n.files) rows.push(`<div class="tree-row" style="padding-left:${single ? 0 : (isRoot ? 0 : depth + 1) * 18 + 18}px">
        <input type="checkbox" data-file="${f.i}" ${e.sel[f.i] ? "checked" : ""} aria-label="${esc(f.name)}"><span class="nm" title="${esc(f.name)}">${esc(f.name)}</span><span class="sz">${bytes(f.size)}</span></div>`);
    };
    draw(root, 0);
    box.innerHTML = `<div class="tree-tools"><button type="button" class="btn small" id="tr-all">Все</button><button type="button" class="btn small" id="tr-none">Ничего</button>
      <span class="muted small"></span></div><div class="tree">${rows.join("")}</div>`;
    updateAdFileSelection();
    box.querySelector(".tree").scrollTop = scrollTop;
  }

  // -- options tab
  const AO = { save: "ao-save", moveOn: "ao-movedone-on", move: "ao-movedone", label: "ao-label", paused: "ao-paused", edges: "ao-edges", seq: "ao-seq", skip: "ao-skip", prealloc: "ao-prealloc", conns: "ao-conns", connsDef: "ao-conns-def" };
  function fillOpts() {
    const e = adCur(), on = !!e;
    for (const id of Object.values(AO)) $(id).disabled = !on;
    for (const b of ["ao-reset", "ao-save-defaults"]) $(b).disabled = !on;
    $("ao-all").disabled = !on || adItems.length < 2;
    if (!e) return;
    const o = e.opts;
    $(AO.save).value = o.savePath; $(AO.moveOn).checked = o.moveDoneOn; $(AO.move).value = o.moveDone; $(AO.move).disabled = !o.moveDoneOn;
    document.querySelector('[data-pick="ao-movedone"]').disabled = !o.moveDoneOn;
    $(AO.label).value = o.label; $(AO.paused).checked = o.paused; $(AO.edges).checked = o.edgePieces; $(AO.seq).checked = o.sequential;
    $(AO.skip).checked = o.skipCheck; $(AO.prealloc).checked = o.preallocate;
    // "Как в настройках программы" instead of "0 — as in the settings": ticked, the field shows the program's number, greyed
    const ownConns = Number(o.maxConns) > 0;
    $(AO.connsDef).checked = !ownConns; $(AO.conns).disabled = !ownConns;
    $(AO.conns).value = ownConns ? o.maxConns : programConns();
    const d = optDefaults(); // something set under "Ещё" that differs from the defaults is not hidden
    if (o.skipCheck !== d.skipCheck || o.preallocate !== d.preallocate || Number(o.maxConns) !== 0) setAoMore(true, false);
    aoHints(o);
  }
  // With finished torrents moved (a folder given here or the general one), the label's folder is where the torrent goes
  // when it finishes and it is downloaded into the general folder; without, it is downloaded straight into the label's.
  function aoHints(o) {
    const lf = (addInfo && addInfo.labels && addInfo.labels[o.label.trim()]) || "", all = (addInfo && addInfo.moveCompletedDir) || "";
    const moves = o.moveDoneOn && (o.moveDone.trim() || all);
    $(AO.save).placeholder = lf && !moves ? `папка метки: ${lf}` : `по умолчанию: ${addInfo ? addInfo.dataDir : ""}`;
    $(AO.move).placeholder = lf && all ? `папка метки: ${lf}` : all ? `общая настройка: ${all}` : "папка для завершённых";
  }
  const programConns = () => (addInfo && addInfo.maxConnsPerTorrent) || "";
  function readOpts() {
    const e = adCur(); if (!e) return;
    const o = e.opts;
    o.savePath = $(AO.save).value; o.moveDoneOn = $(AO.moveOn).checked; o.moveDone = $(AO.move).value; o.label = $(AO.label).value;
    o.paused = $(AO.paused).checked; o.edgePieces = $(AO.edges).checked; o.sequential = $(AO.seq).checked;
    o.skipCheck = $(AO.skip).checked; o.preallocate = $(AO.prealloc).checked;
    const ownConns = !$(AO.connsDef).checked, typed = Math.floor(Number($(AO.conns).value));
    $(AO.conns).disabled = !ownConns;
    if (!ownConns) $(AO.conns).value = programConns();
    o.maxConns = !ownConns ? 0 : typed >= 1 ? typed : programConns() || 1; // a limit of its own is at least 1
    $(AO.move).disabled = !o.moveDoneOn; document.querySelector('[data-pick="ao-movedone"]').disabled = !o.moveDoneOn;
    aoHints(o);
  }

  // "Ещё": the options people rarely change, folded under a link; the choice is remembered
  function setAoMore(open, remember) {
    $("ao-extra").hidden = !open;
    $("ao-more").setAttribute("aria-expanded", String(open));
    $("ao-more").querySelector(".ao-arr").textContent = open ? "▾" : "▸";
    $("ao-more-t").textContent = open ? "Меньше" : "Ещё";
    if (remember) try { localStorage.setItem("adMore", open ? "1" : ""); } catch (_) {}
    fitAddWindow();
  }
  try { setAoMore(localStorage.getItem("adMore") === "1", false); } catch (_) { setAoMore(false, false); }
  $("ao-more").onclick = () => setAoMore($("ao-extra").hidden, true);

  // -- events
  $("btn-add").onclick = () => openAdd();
  $("addw-list").addEventListener("click", (e) => { const r = e.target.closest("[data-i]"); if (r) { adSel = Number(r.dataset.i); renderAdd(); } });
  $("addw-file").onclick = () => $("addw-fileinput").click();
  // A server on another machine (Umbrel): a .torrent may lie there, in Downloads or a folder added to the app, rather
  // than on the computer the page is open on. The picker shows the server's folders; the file is read there.
  let serverTorrentDir = "";
  $("addw-server").hidden = !REMOTE;
  $("addw-server").onclick = async () => {
    const paths = await pickFolder("Файлы .torrent на сервере", serverTorrentDir, "torrent"); // several can be chosen
    if (!paths || !paths.length) return;
    serverTorrentDir = paths[0].replace(/[\\/][^\\/]*$/, ""); // the next time the picker opens where this one was
    try {
      const r = await api("POST", "/api/stage-path", { paths });
      let first = -1;
      for (const st of r.staged) {
        if (!adItems.some((x) => x.hash === st.hash)) {
          adItems.push({ kind: "file", name: st.name, size: st.size, hash: st.hash, exists: st.exists, stage: st.id, files: st.files || [],
            sel: (st.files || []).map(() => true), open: null, opts: optDefaults(), error: "" });
        }
        if (first < 0) first = adItems.findIndex((x) => x.hash === st.hash);
      }
      if (first >= 0) adSel = first;
      renderAdd();
      // one that could not be added does not keep the others off the list; the person learns which it was
      const why = r.failed.map((f) => window.__trCode(f.code, f.args, f.error));
      if (why.length === 1) toast(why[0], true);
      else if (why.length) toast(`Не добавлено файлов: ${why.length}. ${why.join(" ")}`, true);
    } catch (x) { toast(x.message, true); }
  };
  $("addw-fileinput").addEventListener("change", async (e) => { const fl = [...e.target.files]; e.target.value = ""; if (fl.length) await stageFiles(fl); });
  $("addw-remove").onclick = () => {
    const e = adCur(); if (!e) return;
    if (e.stage) api("DELETE", `/api/stage/${e.stage}`).catch(() => {});
    adItems.splice(adSel, 1); adSel = Math.min(adSel, adItems.length - 1); renderAdd();
  };
  $("addw-links").onclick = () => { $("lk-text").value = ""; $("lk-err").hidden = true; $("dlg-links").showModal(); $("lk-text").focus(); };
  // A line that is a web address leads to a .torrent file: the program downloads it and it goes on the list as a file that
  // was chosen. The magnets and infohashes are put on the list first; a link that could not be downloaded stays in the
  // text with the reason, so the rest is not added twice when it is sent again.
  const isWebLink = (l) => /^https?:\/\//i.test(l);
  $("lk-ok").onclick = async () => {
    const lines = $("lk-text").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const links = lines.filter(isWebLink);
    const bad = addLinks(lines.filter((l) => !isWebLink(l)).join("\n"));
    if (bad.length) { $("lk-err").textContent = `Не похоже на ссылку или infohash: ${bad.join("; ")}`; $("lk-err").hidden = false; renderAdd(); return; }
    const failed = [], left = [];
    if (links.length) {
      const ok = $("lk-ok"), label = ok.textContent;
      ok.disabled = true; ok.textContent = "Загружаю…";
      try {
        for (const link of links) {
          try {
            const st = await api("POST", "/api/stage-url", { url: link });
            if (adItems.some((x) => x.hash === st.hash)) { api("DELETE", `/api/stage/${st.id}`).catch(() => {}); continue; } // already on the list
            adItems.push({ kind: "file", name: st.name, size: st.size, hash: st.hash, exists: st.exists, stage: st.id, files: st.files || [],
              sel: (st.files || []).map(() => true), open: null, opts: optDefaults(), error: "" });
            adSel = adItems.length - 1;
          } catch (x) { failed.push(`${link.length > 70 ? link.slice(0, 70) + "…" : link}\n${x.message}`); left.push(link); }
        }
      } finally { ok.disabled = false; ok.textContent = label; }
    }
    if (failed.length) { $("lk-text").value = left.join("\n"); $("lk-err").textContent = failed.join("\n"); $("lk-err").hidden = false; renderAdd(); return; }
    $("dlg-links").close(); renderAdd();
  };
  $("addw-opts").addEventListener("input", readOpts);
  $("addw-opts").addEventListener("change", () => { readOpts(); });
  $("ao-reset").onclick = () => { const e = adCur(); if (e) { e.opts = optDefaults(); fillOpts(); } };
  $("ao-all").onclick = () => {
    const e = adCur(); if (!e) return;
    adItems.forEach((x) => { x.opts = { ...e.opts }; });
    toast(`Параметры применены ко всем раздачам в списке (${adItems.length})`);
  };
  $("ao-save-defaults").onclick = async () => {
    const o = adCur() && adCur().opts; if (!o) return;
    try {
      addInfo = await api("PUT", "/api/add-defaults", { paused: o.paused, sequential: o.sequential, edgePieces: o.edgePieces, skipCheck: o.skipCheck, moveDoneEnabled: o.moveDoneOn, moveDone: o.moveDone.trim() });
      toast("Сохранено: эти значения будут предлагаться при следующих добавлениях");
    } catch (x) { toast(x.message, true); }
  };
  $("addw-files").addEventListener("click", (ev) => {
    const e = adCur(); if (!e) return;
    const fold = ev.target.closest("[data-fold]");
    if (fold) { const p = fold.dataset.fold; e.open.has(p) ? e.open.delete(p) : e.open.add(p); renderAdFiles(true); return; }
    if (ev.target.id === "tr-all" || ev.target.id === "tr-none") { e.sel.fill(ev.target.id === "tr-all"); updateAdFileSelection(); }
  });
  $("addw-files").addEventListener("change", (ev) => {
    const e = adCur(); if (!e) return;
    const f = ev.target.closest("[data-file]"), d = ev.target.closest("[data-dir]");
    if (f) e.sel[Number(f.dataset.file)] = f.checked;
    else if (d) { // a folder switches everything below it
      const idx = treeIdx((function find(n) { if (n.path === d.dataset.dir) return n; for (const c of n.dirs.values()) { const r = find(c); if (r) return r; } return null; })(fileTree(e)) || { files: [], dirs: new Map() });
      idx.forEach((i) => (e.sel[i] = d.checked));
    }
    updateAdFileSelection();
  });
  $("dlg-add").addEventListener("cancel", (ev) => { if (adBusy) ev.preventDefault(); });
  $("dlg-add").addEventListener("close", () => { // in the window made for adding, closing the dialog is closing the window
    if (ADD_WINDOW) setTimeout(() => {
      if ($("dlg-add").open) return;
      if (typeof window.closeAddWindow === "function") return window.closeAddWindow();
      window.close();
      // a browser tab opened by the Linux program cannot close itself: it becomes the list of torrents
      setTimeout(() => location.replace("/"), 300);
    }, 500);
  });
  $("dlg-add").addEventListener("close", () => { // forget what was staged but not added
    for (const e of adItems) if (e.stage) api("DELETE", `/api/stage/${e.stage}`).catch(() => {});
    adItems = []; adSel = -1;
  });

  $("addw-go").onclick = async () => {
    if (adBusy || !adItems.length) return;
    for (const [i, e] of adItems.entries()) {
      e.error = "";
      if (e.kind === "file" && e.files.length && !e.sel.some((s, i) => s && !e.files[i].pad)) { adSel = i; adTab = "files"; e.error = "выберите хотя бы один файл"; renderAdd(); return; }
    }
    const items = adItems.map((e) => {
      const o = e.opts;
      const options = { savePath: o.savePath.trim(), label: o.label.trim(), paused: o.paused, sequential: o.sequential, edgePieces: o.edgePieces, skipCheck: o.skipCheck,
        moveDone: o.moveDoneOn ? o.moveDone.trim() : "", moveDoneOff: !o.moveDoneOn, preallocate: o.preallocate === addInfo.preallocate ? null : o.preallocate, maxConns: Number(o.maxConns) || 0,
        files: e.kind === "file" && e.sel.some((x) => !x) ? e.sel.map((x) => (x ? "normal" : "skip")) : [] };
      return e.kind === "file" ? { stage: e.stage, options } : e.kind === "magnet" ? { magnet: e.magnet, options } : { infohash: e.infohash, options };
    });
    adBusy = true; $("addw-go").disabled = true; $("addw-go").textContent = "Добавляю…";
    let res;
    try { res = (await api("POST", "/api/add-batch", { items })).results; }
    catch (x) { adBusy = false; renderAdd(); $("addw-err").textContent = x.message; $("addw-err").hidden = false; return; }
    adBusy = false;
    const failed = [];
    let added = 0, already = 0;
    adItems.forEach((e, i) => {
      const r = res[i];
      if (r && r.ok) { r.exists ? already++ : added++; if (e.stage) e.stage = ""; }
      else { e.error = (r && r.error) || "не удалось добавить"; failed.push(e); }
    });
    adItems = failed; adSel = failed.length ? 0 : -1;
    refresh();
    if (!failed.length) {
      $("dlg-add").close();
      toast(`Добавлено: ${added}` + (already ? `, уже были в списке: ${already}` : ""));
    } else {
      renderAdd();
      toast(`Добавлено: ${added}. Не удалось: ${failed.length} — они остались в списке с описанием ошибки`, true);
    }
  };

  // drag & drop of .torrent files opens the dialog with them on the list
  let dragDepth = 0;
  addEventListener("dragenter", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { dragDepth++; $("drop").hidden = false; } });
  addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => {
    dragDepth = 0; $("drop").hidden = true;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      const fl = [...e.dataTransfer.files].filter((f) => /\.torrent$/i.test(f.name));
      if (fl.length) openAdd(fl); else toast("Нужен файл .torrent", true);
      return;
    }
    // Not a file (a column being moved, or a link dragged from a browser's address bar): without this, the
    // desktop window would navigate itself to whatever was dropped, page, key and all the bindings a page of
    // this program gets (see w.Init in cmd/equinox/main_windows.go) — always block that, dropped link or not.
    e.preventDefault();
    if (!e.dataTransfer) return;
    const text = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "").trim();
    const line = text.split(/\r?\n/).find((l) => l && !l.startsWith("#")) || ""; // a uri-list may have # comments first
    if (/^(https?:|magnet:)/i.test(line)) openAddLink(line);
  });
  // turtle
  $("s-turtle").onclick = () => act(api("POST", "/api/altspeed", { enabled: !(stats && stats.altSpeed) }));

  // Right click on the turtle: the limits in one small window, no trip to the settings.
  const limitsPop = $("limits-pop");
  const LP_IDS = ["lp-down", "lp-up", "lp-adown", "lp-aup"]; // in the order of LIMIT_KEYS
  limitBind(LP_IDS);
  const hideLimits = () => { limitsPop.hidden = true; $("s-turtle").classList.remove("tip-off"); };
  function showLimits() {
    if (!settings) return;
    limitFillAll(LP_IDS, bitsMode());
    LIMIT_KEYS.forEach((key, i) => nolimSet(LP_IDS[i], settings[LIMIT_CFG[key]]));
    $("lp-on").checked = !!(stats && stats.altSpeed); $("lp-err").hidden = true;
    limitsPop.hidden = false;
    $("s-turtle").classList.add("tip-off"); // the tooltip would cover the window
    const r = $("s-turtle").getBoundingClientRect();
    limitsPop.style.left = Math.max(8, Math.min(r.left, innerWidth - limitsPop.offsetWidth - 8)) + "px";
    limitsPop.style.top = Math.max(8, r.top - limitsPop.offsetHeight - 10) + "px";
    $("lp-down").focus();
  }
  $("s-turtle").addEventListener("contextmenu", (e) => { e.preventDefault(); limitsPop.hidden ? showLimits() : hideLimits(); });
  document.addEventListener("pointerdown", (e) => { if (!limitsPop.hidden && !limitsPop.contains(e.target) && !$("s-turtle").contains(e.target)) hideLimits(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !limitsPop.hidden) { hideLimits(); $("s-turtle").focus(); } }, true);
  addEventListener("resize", hideLimits);
  $("f-limits").addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = (id) => Math.max(0, Math.floor(Number($(id).value) || 0));
    try {
      // only the limits: what this window does not show is left as it is (another window may have just changed it)
      const lim = {};
      for (const [i, key] of LIMIT_KEYS.entries()) {
        const id = LP_IDS[i], v = nolimRead(id, () => limitRead(id, $(id + "-u").value));
        if (v === null) { $("lp-err").textContent = NOLIM_ASK(); $("lp-err").hidden = false; $(id).focus(); return; }
        lim[LIMIT_CFG[key]] = v;
      }
      settings = await api("PUT", "/api/settings", { ...lim, limitUnits: limitUnitsOf(LP_IDS) });
      if (!!$("lp-on").checked !== !!(stats && stats.altSpeed)) await api("POST", "/api/altspeed", { enabled: $("lp-on").checked });
      hideLimits(); toast("Ограничения сохранены"); refresh();
    } catch (x) { $("lp-err").textContent = x.message; $("lp-err").hidden = false; }
  });
  $("lp-more").onclick = () => { hideLimits(); try { localStorage.setItem("setSection", "speed"); } catch (_) {} $("btn-settings").click(); };


  // ---------- sections of the settings ----------
  const setPanes = $("set-panes"), setSearch = $("set-search");
  const navButtons = () => [...document.querySelectorAll("#set-nav [data-sec]")];
  function showSection(id) {
    if (setSearch.value) { setSearch.value = ""; applySearch(); }
    const btns = navButtons();
    const btn = btns.find((b) => b.dataset.sec === id && !b.hidden) || btns.find((b) => !b.hidden);
    id = btn.dataset.sec;
    for (const b of btns) { b.setAttribute("aria-selected", b === btn); b.tabIndex = b === btn ? 0 : -1; }
    for (const p of document.querySelectorAll("#dlg-settings .set-pane")) p.hidden = p.dataset.sec !== id;
    if (id === "updates") loadChangelog();
    setPanes.scrollTop = 0;
    try { localStorage.setItem("setSection", id); } catch (_) {}
  }
  $("set-nav").addEventListener("click", (e) => { const b = e.target.closest("[data-sec]"); if (b) showSection(b.dataset.sec); });
  $("set-nav").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const btns = navButtons().filter((b) => !b.hidden);
    const i = btns.findIndex((b) => b.getAttribute("aria-selected") === "true");
    const next = btns[(i + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length];
    showSection(next.dataset.sec); next.focus();
  });
  // A field the browser refuses (say a negative number) may sit in a section that is not shown:
  // switch to it, or the form would fail without a word.
  $("f-settings").addEventListener("invalid", (e) => { const p = e.target.closest(".set-pane"); if (p && p.hidden) showSection(p.dataset.sec); }, true);
  const openSection = () => { let id = "speed"; try { id = localStorage.getItem("setSection") || id; } catch (_) {} showSection(id); };

  // Search: while something is typed, every section that has a match is shown one after the other (each with its
  // title), and only the rows (and groups) that match stay. Clearing the box, or choosing a section, goes back.
  const norm = (t) => t.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
  function applySearch() {
    const q = norm(setSearch.value.trim());
    setPanes.classList.toggle("searching", !!q);
    const visibleNav = new Set(navButtons().filter((b) => !b.hidden).map((b) => b.dataset.sec));
    let any = false;
    for (const pane of setPanes.querySelectorAll(".set-pane")) {
      pane.classList.remove("sf-hit");
      const nav = navButtons().find((b) => b.dataset.sec === pane.dataset.sec);
      if (nav) nav.classList.remove("sf-none");
      for (const el of pane.querySelectorAll(".sf-hide")) el.classList.remove("sf-hide");
      if (!q || !visibleNav.has(pane.dataset.sec)) continue;
      let hits = 0;
      for (const fs of pane.querySelectorAll("fieldset")) {
        const rows = [...fs.querySelectorAll(".srow")];
        const legend = fs.querySelector("legend");
        let n = 0;
        if (legend && norm(legend.textContent).includes(q)) n = rows.length || 1;
        else if (!rows.length) n = norm(fs.textContent).includes(q) ? 1 : 0;
        else for (const r of rows) { if (norm(r.textContent).includes(q)) n++; else r.classList.add("sf-hide"); }
        if (!n) fs.classList.add("sf-hide"); else hits += n;
      }
      if (hits) { pane.classList.add("sf-hit"); any = true; } else if (nav) nav.classList.add("sf-none");
    }
    $("set-none").hidden = !q || any;
  }
  setSearch.addEventListener("input", applySearch);
  setSearch.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && setSearch.value) { e.preventDefault(); e.stopPropagation(); setSearch.value = ""; openSection(); }
    else if (e.key === "Enter") e.preventDefault(); // Enter in the search must not save the form
  });

  // settings
  const ST_LIMIT_IDS = ["st-down", "st-up", "st-altdown", "st-altup"]; // in the order of LIMIT_KEYS
  const ST_LIMIT_TG = ["tg-down", "tg-up", "tg-altdown", "tg-altup"];

  // A toggle in front of a field: the field works only while the box is ticked (instead of "empty = off" or
  // "0 = no limit"). Switching it off keeps what was typed, so ticking it again brings it back.
  const TOGGLE_FALLBACK = { "st-maxactive": 3, "st-maxseeds": 5, "st-maxchecks": 1, "st-maxmoves": 1, "st-ratio": 2, "st-seedtime": 24 };
  const tgMemo = {};
  const tgField = (cb) => $(cb.dataset.for);
  const isLimitField = (el) => ST_LIMIT_IDS.includes(el.id);
  function tgApply(cb) {
    const el = tgField(cb), u = $(el.id + "-u"), pickBtn = document.querySelector(`[data-pick="${el.id}"]`);
    el.disabled = !cb.checked; if (u) u.disabled = !cb.checked; if (pickBtn) pickBtn.disabled = !cb.checked;
    el.closest(".srow").classList.toggle("off", !cb.checked);
  }
  // sets a toggle from a stored value (0 or "" is off)
  function tgSet(cbId, on, value) {
    const cb = $(cbId), el = tgField(cb);
    cb.checked = !!on;
    delete tgMemo[el.id];
    if (isLimitField(el)) { limitFill(el.id, value || 0, $(el.id + "-u").value); if (!on) el.value = ""; }
    else el.value = on ? value : "";
    tgApply(cb);
  }
  function tgChange(cb) {
    const el = tgField(cb);
    if (!cb.checked) {
      tgMemo[el.id] = isLimitField(el) ? limitRead(el.id, $(el.id + "-u").value) : el.value;
      if (isLimitField(el)) limitFill(el.id, 0, $(el.id + "-u").value);
      el.value = "";
    } else {
      const m = tgMemo[el.id];
      if (isLimitField(el)) { if (m) limitFill(el.id, m, $(el.id + "-u").value); }
      else if (m) el.value = m;
      else if (TOGGLE_FALLBACK[el.id] !== undefined) el.value = TOGGLE_FALLBACK[el.id];
    }
    tgApply(cb);
    if (cb.checked) el.focus();
  }
  for (const cb of document.querySelectorAll("#dlg-settings input.tg")) cb.addEventListener("change", () => tgChange(cb));
  // what a field holds for saving: nothing while its box is not ticked
  const tgText = (cbId, fieldId) => ($(cbId).checked ? $(fieldId).value.trim() : "");
  const tgNum = (cbId, fieldId) => ($(cbId).checked ? Number($(fieldId).value) || 0 : 0);

  // One function per section puts the values of a settings object into its fields: the same for opening the dialog
  // (the saved settings) and for "reset the section" (the defaults the daemon gives).
  const FILL = {
    speed(s) {
      const bits = s.speedUnit === "bits";
      $("st-unit-bits").checked = bits; $("st-unit-bytes").checked = !bits;
      limitFillAll(ST_LIMIT_IDS, bits, s);
      LIMIT_KEYS.forEach((key, i) => tgSet(ST_LIMIT_TG[i], s[LIMIT_CFG[key]] > 0, s[LIMIT_CFG[key]]));
      fillSchedule(s.altSchedule || {});
    },
    folders(s, isReset) {
      if (!isReset) $("st-data").value = s.dataDir; // a reset keeps the folder: its default depends on the machine
      tgSet("tg-movedone", s.moveCompletedDir, s.moveCompletedDir || ""); tgSet("tg-watch", s.watchDir, s.watchDir || ""); tgSet("tg-copydir", s.torrentCopyDir, s.torrentCopyDir || "");
      $("st-copy").value = s.copyRemovePolicy;
      $("st-addpaused").checked = !!(s.add && s.add.paused); $("st-addseq").checked = !!(s.add && s.add.sequential); $("st-addedge").checked = !!(s.add && s.add.edgePieces);
      $("st-prealloc").checked = !!s.preallocate;
    },
    queue(s) {
      tgSet("tg-maxactive", s.maxActiveDownloads > 0, s.maxActiveDownloads); tgSet("tg-maxseeds", s.maxActiveSeeds > 0, s.maxActiveSeeds);
      tgSet("tg-maxchecks", (s.maxConcurrentChecks ?? 2) > 0, s.maxConcurrentChecks ?? 2); tgSet("tg-maxmoves", (s.maxConcurrentMoves ?? 1) > 0, s.maxConcurrentMoves ?? 1);
      tgSet("tg-ratio", s.ratioLimit > 0, s.ratioLimit); tgSet("tg-seedtime", s.seedTimeLimitMinutes > 0, (s.seedTimeLimitMinutes || 0) / 60);
    },
    network(s, isReset) {
      fillNetwork(s.network || {});
      // a port given at start (a container publishes just that one) is shown but not changed; "reset" keeps it too
      const fixed = !!(settings && settings.portFixed);
      $("st-port-num").value = fixed ? settings.listenPort : s.listenPort;
      $("st-router").value = s.routerAddress || "";
      $("st-port-num").readOnly = fixed; $("st-port-rnd").hidden = fixed; $("st-port-fixed").hidden = !fixed;
      $("st-port-note").hidden = fixed || !(port && s.listenPort !== port.port);
      if (!isReset) { $("st-port").textContent = portDetails(port); $("st-mapping").checked = !!port.enabled; } // the mapping applies at once, not on Save
    },
    view(s, isReset) {
      $("st-trackericons").checked = s.trackerIcons !== false;
      if (!isReset) return;
      // the language is chosen here but applied on Save; the theme and the density apply at once
      $("lg-system").checked = true;
      for (const id of ["th-system", "dn-standard"]) { const r = $(id); if (!r.checked) { r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); } }
    },
    system(s, isReset) {
      $("st-starthidden").checked = s.startHidden !== false; $("st-closetray").checked = s.closeToTray !== false; $("st-mintray").checked = !!s.minimizeToTray;
      $("st-remwin").checked = !!s.rememberWindow; $("st-notify").checked = s.notifyOnComplete !== false;
      if (isReset && SYSTEM_SECTION) $("st-autostart").checked = false;
    },
  };
  // "Сбросить раздел к умолчаниям": the fields get the defaults, nothing is saved until "Сохранить"
  document.querySelectorAll("#dlg-settings [data-reset]").forEach((btn) => {
    btn.onclick = async () => {
      let d;
      try { d = await api("GET", "/api/settings/defaults"); } catch (e) { return toast(e.message, true); }
      FILL[btn.closest(".set-pane").dataset.sec](d, true);
      toast("Раздел сброшен к умолчаниям. Нажмите «Сохранить», чтобы применить.");
    };
  });
  $("btn-settings").onclick = async () => {
    try { settings = await api("GET", "/api/settings"); port = await api("GET", "/api/port"); } catch (e) { return toast(e.message, true); }
    for (const r of document.querySelectorAll('input[name="lg"]')) r.checked = r.value === window.__langPref;
    for (const id of Object.keys(FILL)) FILL[id](settings);
    $("st-autoupdate").checked = settings.autoUpdateCheck !== false;
    $("sn-system").hidden = !SYSTEM_SECTION;
    $("st-wizard").title = window.__equinoxDesktop ? "Пошаговая помощь: папки, скорость, порт, запуск с Windows" : "Пошаговая помощь: папки, скорость, порт";
    if (SYSTEM_SECTION && typeof window.getAutostart === "function") window.getAutostart().then((on) => { $("st-autostart").checked = !!on; }).catch(() => {});
    openLabelRows();
    setSearch.value = ""; applySearch();
    openSection();
    loadAbout();
    $("st-err").hidden = true; $("dlg-settings").showModal();
    (document.querySelector('#set-nav [tabindex="0"]') || setSearch).focus(); // the menu gets the focus
  };
  // The changelog of the program (the CHANGELOG.md it carries, in Russian): each version is folded, and opens on a click.
  let changelogShown = false;
  async function loadChangelog() {
    if (changelogShown) return;
    let d;
    try { d = await api("GET", "/api/changelog"); } catch (_) { $("up-log").innerHTML = `<p class="muted small" style="padding:8px 12px">${L("Не удалось загрузить", "Could not load")}</p>`; return; }
    changelogShown = true;
    // the latest versions are shown, the older ones are folded behind a button
    const SHOWN = 3, rel = d.releases || [];
    if (!rel.length) { $("up-log").innerHTML = `<p class="muted small" style="padding:8px 12px">${L("Записей пока нет", "No entries yet")}</p>`; return; }
    const item = (r) => `<details class="cl-item"><summary><b>${esc(r.version)}</b>${r.version === d.current ? `<span class="badge">${L("установлена", "installed")}</span>` : ""}</summary><div class="cl-body">${mdLite(r.body)}</div></details>`;
    const rest = rel.slice(SHOWN);
    $("up-log").innerHTML = rel.slice(0, SHOWN).map(item).join("") + (rest.length
      ? `<div class="cl-old" hidden>${rest.map(item).join("")}</div><button type="button" class="cl-more" aria-expanded="false">${L("Показать старые версии", "Show older versions")} (${rest.length})</button>` : "");
    const more = $("up-log").querySelector(".cl-more");
    if (more) more.onclick = () => {
      const old = $("up-log").querySelector(".cl-old"), open = old.hidden;
      old.hidden = !open; more.setAttribute("aria-expanded", open);
      more.textContent = open ? L("Свернуть старые версии", "Hide older versions") : `${L("Показать старые версии", "Show older versions")} (${rest.length})`;
    };
  }
  // "О приложении": fetched once and cached, since it never changes while the app is running.
  let aboutInfo = null;
  async function loadAbout() {
    if (!aboutInfo) { try { aboutInfo = await api("GET", "/api/about"); } catch (_) { return; } }
    $("ab-version").textContent = "версия " + aboutInfo.version;
    $("ab-build").textContent = aboutInfo.goVersion + ", " + aboutInfo.os;
    $("ab-engine").textContent = aboutInfo.engine || "—";
    renderUpdate();
    if (!lastUpdate) checkUpdate(false);
  }
  limitBind(ST_LIMIT_IDS);
  for (const r of [$("st-unit-bytes"), $("st-unit-bits")]) r.addEventListener("change", () => { limitFollow(ST_LIMIT_IDS, $("st-unit-bits").checked); ST_LIMIT_IDS.forEach((id, i) => { if (!$(ST_LIMIT_TG[i]).checked) $(id).value = ""; }); });
  $("st-mapping").onchange = async (e) => {
    try { port = await api("POST", "/api/port/mapping", { enabled: e.target.checked }); $("st-port").textContent = portDetails(port); renderPort(); }
    catch (x) { e.target.checked = !e.target.checked; toast(x.message, true); }
  };
  $("st-port-refresh").onclick = async () => {
    const btn = $("st-port-refresh");
    btn.disabled = true;
    $("st-port").textContent = "Проверяем…";
    try {
      await api("POST", "/api/port/refresh");
      toast("Проверка запущена");
    } catch (e) { toast(e.message, true); }
    // The check itself runs in the background on the daemon; the next couple of refresh()
    // ticks (loop() polls every 1.5s) pick up the result through renderPort() above. A fixed
    // wait here is a compromise: long enough for a typical router round trip, short enough
    // that the button does not stay disabled if it takes longer.
    setTimeout(() => { btn.disabled = false; }, 4000);
  };
  $("f-settings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = (id) => Number($(id).value) || 0;
    const langChoice = (document.querySelector('input[name="lg"]:checked') || {}).value || "system"; // system, ru or en
    for (const [cb, field, what] of [["tg-movedone", "st-movedone", "Переносить завершённые загрузки в"], ["tg-watch", "st-watch", "Папка автодобавления"], ["tg-copydir", "st-copydir", "Сохранять копии .torrent файлов в"]]) {
      if ($(cb).checked && !$(field).value.trim()) { $("st-err").textContent = `${L("Укажите папку или снимите галочку", "Choose a folder or untick the box")}: ${L(what, EN_NAMES[what])}`; $("st-err").hidden = false; showSection(document.getElementById(field).closest(".set-pane").dataset.sec); $(field).focus(); return; }
    }
    try {
      // labels deleted in the settings are taken off their torrents first
      for (const name of lbDeleted) for (const t of torrents.filter((x) => x.label === name)) await api("POST", `/api/torrents/${t.hash}/label`, { label: "" });
      lbDeleted = new Set();
      settings = await api("PUT", "/api/settings", {
        ...limitReadOff(), limitUnits: limitUnitsOf(ST_LIMIT_IDS),
        language: langChoice === "system" ? "" : langChoice, // the tray and the notifications of the program follow it
        trackerIcons: $("st-trackericons").checked,
        network: readNetwork(),
        dataDir: $("st-data").value.trim(), moveCompletedDir: tgText("tg-movedone", "st-movedone"), watchDir: tgText("tg-watch", "st-watch"), torrentCopyDir: tgText("tg-copydir", "st-copydir"), labelPaths: readLabelPaths(), labelColors: readLabelColors(),
        preallocate: $("st-prealloc").checked, listenPort: n("st-port-num"), routerAddress: $("st-router").value.trim(),
        ratioLimit: tgNum("tg-ratio", "st-ratio"), seedTimeLimitMinutes: Math.round(tgNum("tg-seedtime", "st-seedtime") * 60), maxConcurrentChecks: tgNum("tg-maxchecks", "st-maxchecks"), maxConcurrentMoves: tgNum("tg-maxmoves", "st-maxmoves"), speedUnit: $("st-unit-bits").checked ? "bits" : "bytes", addPaused: $("st-addpaused").checked, addSequential: $("st-addseq").checked, addEdgePieces: $("st-addedge").checked, notifyOnComplete: $("st-notify").checked, autoUpdateCheck: $("st-autoupdate").checked, startHidden: $("st-starthidden").checked, closeToTray: $("st-closetray").checked, minimizeToTray: $("st-mintray").checked, rememberWindow: $("st-remwin").checked, maxActiveDownloads: tgNum("tg-maxactive", "st-maxactive"), maxActiveSeeds: tgNum("tg-maxseeds", "st-maxseeds"), altSchedule: readSchedule(), copyRemovePolicy: $("st-copy").value,
      });
      if (SYSTEM_SECTION && typeof window.setAutostart === "function") {
        const err = await window.setAutostart($("st-autostart").checked);
        if (err) { toast("Не удалось изменить автозапуск: " + err, true); }
      }
      scheduleUpdateChecks(settings);
      // the language is applied by a new load of the page: i18n.js reads the choice when it starts
      if (langChoice !== window.__langPref) {
        try { if (langChoice === "system") localStorage.removeItem("uiLang"); else localStorage.setItem("uiLang", langChoice); } catch (_) {}
        location.reload();
        return;
      }
      $("dlg-settings").close(); toast("Настройки сохранены"); refresh(); checkRestart();
    } catch (x) { $("st-err").textContent = x.message; $("st-err").hidden = false; }
  });

  $("st-assoc").onclick = async () => {
    if (typeof window.registerHandlers !== "function") return;
    const err = await window.registerHandlers();
    if (err) toast("Не удалось зарегистрировать приложение: " + err, true);
    else if (BROWSER_APP) toast("Equinox открывает файлы .torrent и magnet-ссылки");
  };

  const EN_NAMES = { "Переносить завершённые загрузки в": "Move finished downloads to", "Папка автодобавления": "Watch folder", "Сохранять копии .torrent файлов в": "Keep copies of .torrent files in" };
  // the four speed limits for saving: a limit whose box is not ticked is "no limit"
  function limitReadOff() {
    const v = limitReadAll(ST_LIMIT_IDS);
    LIMIT_KEYS.forEach((key, i) => { if (!$(ST_LIMIT_TG[i]).checked) v[LIMIT_CFG[key]] = 0; });
    return v;
  }

  // connection settings
  const NW_CHECKS = { dht: "nw-dht", pex: "nw-pex", utp: "nw-utp", tcp: "nw-tcp", ipv6: "nw-ipv6", webseeds: "nw-web", acceptIncoming: "nw-in" };
  function fillNetwork(n) {
    $("nw-conns").value = n.maxConnsPerTorrent; $("nw-half").value = n.maxHalfOpenPerTorrent; $("nw-enc").value = n.encryption || "prefer";
    for (const [k, id] of Object.entries(NW_CHECKS)) $(id).checked = !!n[k];
  }
  function readNetwork() {
    const n = { maxConnsPerTorrent: Number($("nw-conns").value) || 0, maxHalfOpenPerTorrent: Number($("nw-half").value) || 0, encryption: $("nw-enc").value };
    for (const [k, id] of Object.entries(NW_CHECKS)) n[k] = $(id).checked;
    return n;
  }

  // "restart required" bar: some settings are read only when the engine starts
  const WHY = { dht: "DHT", pex: "PEX", utp: "uTP", tcp: "TCP", ipv6: "IPv6", webseeds: "веб-сиды", incoming: "входящие соединения",
    encryption: "шифрование", halfopen: "попытки соединения", port: "порт" };
  async function checkRestart() {
    try {
      const r = await api("GET", "/api/restart-required");
      $("restart-bar").hidden = !r.required;
      if (!r.required) return;
      const canRestart = typeof window.restartApp === "function";
      $("restart-text").textContent = `Изменения вступят в силу после перезапуска: ${r.reasons.map((k) => WHY[k] || k).join(", ")}.` + (canRestart ? "" : " Перезапустите приложение.");
      $("btn-restart").hidden = !canRestart;
    } catch (_) { /* not critical */ }
  }
  $("btn-restart").onclick = async () => {
    try { toast("Перезапуск…"); const err = await window.restartApp(); if (err) toast("Не удалось перезапустить: " + err, true); }
    catch (x) { toast("Не удалось перезапустить: " + x, true); }
  };

  // Updates: GET /api/update works for both variants; installing (desktop only) runs the
  // downloaded installer silently and reopens the app once it is done.
  let lastUpdate = null;
  async function checkUpdate(force) {
    try { lastUpdate = await api("GET", "/api/update" + (force ? "?force=1" : "")); }
    catch (_) { return null; }
    renderUpdate();
    return lastUpdate;
  }
  function renderUpdate() {
    const r = lastUpdate, available = !!(r && r.available);
    const canInstall = available && window.__equinoxDesktop && typeof window.installUpdate === "function";
    const badge = $("btn-update-badge");
    badge.hidden = !available;
    if (available) badge.title = `Доступна версия Equinox ${r.version}. Нажмите, чтобы ${canInstall ? "установить" : "открыть страницу релиза"}.`;

    $("ab-update-box").hidden = !available;
    if (available) $("ab-update-text").textContent = `Доступна версия ${r.version}.`;
    $("ab-update-install").hidden = !canInstall;
    $("ab-update-link").hidden = !available || canInstall;
    if (available) $("ab-update-link").href = r.url || "#";
    $("ab-update-status").textContent = r ? (available ? "" : "у вас последняя версия") : "Не удалось проверить";
  }
  let updatePollTimer = null;
  function stopUpdatePoll() { if (updatePollTimer) { clearInterval(updatePollTimer); updatePollTimer = null; } }
  const UPDATE_PHASE_LABELS = { downloading: "Скачивание установщика…", verifying: "Проверка контрольной суммы…", installing: "Установка обновления…", error: "Не удалось обновиться" };
  function renderUpdateProgress(p) {
    const bar = $("up-bar"), phase = p && p.phase;
    $("up-status").textContent = (phase && UPDATE_PHASE_LABELS[phase]) || "Подготовка…";
    if (phase === "downloading") { bar.classList.remove("indeterminate"); $("up-bar-fill").style.width = Math.round((p.percent || 0) * 100) + "%"; }
    else { bar.classList.add("indeterminate"); }
    const failed = phase === "error";
    $("up-err").hidden = !failed;
    if (failed) $("up-err").textContent = (p && p.error) || "Неизвестная ошибка";
    $("up-close").hidden = !failed;
    if (failed) stopUpdatePoll();
  }
  async function installUpdateNow() {
    renderUpdateProgress(null);
    $("dlg-update-progress").showModal();
    let err;
    try { err = await window.installUpdate(); }
    catch (x) { err = String(x); }
    if (err) { renderUpdateProgress({ phase: "error", error: err }); return; }
    stopUpdatePoll();
    updatePollTimer = setInterval(async () => {
      try { renderUpdateProgress(await api("GET", "/api/update-progress")); }
      catch (_) { /* the app is about to restart itself; the window closing is feedback enough */ }
    }, 400);
  }
  // ---------- what is new, and the confirmation, before an update is installed ----------
  // The description of a release is Markdown written on GitHub. It is turned into HTML here by hand for the few
  // things that occur in it (paragraphs, lists, headings, `code`, **bold**, links); the text is escaped first, so
  // nothing in it can become markup, and only http(s) links are made.
  function mdLite(src) {
    const inline = (t) => esc(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    const out = []; let list = false, para = [];
    const endPara = () => { if (para.length) { out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; } };
    const endList = () => { if (list) { out.push("</ul>"); list = false; } };
    for (const raw of String(src).split(/\r?\n/)) {
      const line = raw.trim(); let m;
      if (!line) { endPara(); endList(); }
      else if ((m = line.match(/^#{1,6}\s+(.*)$/))) { endPara(); endList(); out.push("<h4>" + inline(m[1]) + "</h4>"); }
      else if ((m = line.match(/^[-*]\s+(.*)$/))) { endPara(); if (!list) { out.push("<ul>"); list = true; } out.push("<li>" + inline(m[1]) + "</li>"); }
      else if (list && /^\s/.test(raw)) out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, " " + inline(line) + "</li>"); // a wrapped list item
      else { endList(); para.push(line); }
    }
    endPara(); endList();
    return out.join("");
  }
  async function openUpdateInfo() {
    if (!lastUpdate || !lastUpdate.available) return;
    const r = lastUpdate;
    let cur = "";
    try { cur = (await api("GET", "/api/about")).version || ""; } catch (_) {}
    $("ui-title").textContent = `Доступна версия ${r.version}`;
    $("ui-sub").textContent = cur ? `Сейчас установлена версия ${cur}.` : "";
    $("ui-notes").innerHTML = r.notes && r.notes.trim() ? mdLite(r.notes) : '<p class="muted">Описание изменений не указано.</p>';
    const canInstall = window.__equinoxDesktop && typeof window.installUpdate === "function";
    $("ui-install").hidden = !canInstall;
    $("ui-open").hidden = !r.url; $("ui-open").href = r.url || "#";
    $("ui-hint").textContent = canInstall ? "Программа скачает установщик, проверит его контрольную сумму, обновится и перезапустится." : "Установка из этого окна недоступна: скачайте новую версию со страницы релиза.";
    $("dlg-update-info").showModal();
    $("ui-notes").scrollTop = 0;
  }
  $("ui-install").onclick = () => { $("dlg-update-info").close(); installUpdateNow(); };

  $("btn-update-badge").onclick = openUpdateInfo;
  $("ab-update-install").onclick = openUpdateInfo;
  $("ab-check-update").onclick = async () => { $("ab-update-status").textContent = "Проверка…"; await checkUpdate(true); };
  $("up-close").onclick = () => { stopUpdatePoll(); $("dlg-update-progress").close(); };
  // No Escape-to-cancel while it is actually doing something (only once it has failed and stopped).
  $("dlg-update-progress").addEventListener("cancel", (e) => { if ($("up-close").hidden) e.preventDefault(); });

  // schedule: weekday chips (values are JS weekdays: 0 = Sunday)
  const DAYS = [[1, "Пн"], [2, "Вт"], [3, "Ср"], [4, "Чт"], [5, "Пт"], [6, "Сб"], [0, "Вс"]];
  $("sc-days").innerHTML = DAYS.map(([v, n]) => `<label><input type="checkbox" value="${v}"><span>${n}</span></label>`).join("");
  function fillSchedule(sc) {
    $("sc-on").checked = !!sc.enabled; $("sc-from").value = sc.from || "23:00"; $("sc-to").value = sc.to || "07:00";
    const on = new Set(sc.days || []);
    $("sc-days").querySelectorAll("input").forEach((i) => (i.checked = on.has(Number(i.value)))); // none checked = every day
  }
  function readSchedule() {
    return { enabled: $("sc-on").checked, from: $("sc-from").value, to: $("sc-to").value,
      days: [...$("sc-days").querySelectorAll("input:checked")].map((i) => Number(i.value)) };
  }

  // ---------- labels in the settings ----------
  // One row per label: its name and the folder for new torrents that get it. A label that torrents
  // carry cannot be deleted here (it would come back at once); take it off the torrents first.
  let lbRows = []; // { name, path, color }
  let lbDeleted = new Set(); // labels deleted here that torrents still carry: taken off them when the settings are saved
  function openLabelRows() {
    const paths = (settings && settings.labelPaths) || {};
    const names = new Set([...Object.keys(paths), ...torrents.map((t) => t.label).filter(Boolean)]);
    lbRows = [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ name, path: paths[name] || "", color: labelColor(name) }));
    lbDeleted = new Set();
    $("lb-new").value = ""; $("lb-err").hidden = true;
    renderLabelRows();
  }
  function renderLabelRows() {
    const used = (n) => torrents.filter((t) => t.label === n).length;
    $("lb-rows").innerHTML = lbRows.length === 0 ? '<div class="lb-none">Меток пока нет. Введите название ниже и нажмите «Добавить метку».</div>' :
      lbRows.map((r, i) => {
        const n = used(r.name);
        return `<div class="lb-row" data-i="${i}"><span class="lb-name" title="${esc(r.name)}"><i class="tagdot lc-${r.color}"></i>${esc(r.name)}<small>${n ? `раздач: ${n}` : "не назначена"}</small></span>` +
          `<span class="pick"><input data-lbpath="${i}" value="${esc(r.path)}" placeholder="общая папка загрузок" autocomplete="off" aria-label="Папка для метки ${esc(r.name)}">` +
          `<button type="button" class="btn small" data-lbpick="${i}">Обзор…</button></span>` +
          `<button type="button" class="btn small danger" data-lbdel="${i}">Удалить</button></div>`;
      }).join("");
  }
  // A label that no torrent carries goes at once; one that torrents carry needs a confirmation that says what happens to them.
  let lbAsk = -1;
  function askDeleteLabel(i) {
    const r = lbRows[i]; if (!r) return;
    const n = torrents.filter((t) => t.label === r.name).length;
    if (!n) { lbRows.splice(i, 1); renderLabelRows(); return; }
    lbAsk = i;
    const word = n % 10 === 1 && n % 100 !== 11 ? "раздача" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "раздачи" : "раздач";
    const fate = n % 10 === 1 && n % 100 !== 11 ? "она окажется без метки и будет перенесена" : "они окажутся без метки и будут перенесены";
    $("lbdel-text").textContent = `Метка «${r.name}» назначена: ${n} ${word}. После удаления ${fate} в группу «Без метки».`;
    $("dlg-lbdel").showModal();
  }
  $("f-lbdel").addEventListener("submit", () => {
    const r = lbRows[lbAsk]; if (!r) return;
    lbDeleted.add(r.name); lbRows.splice(lbAsk, 1); lbAsk = -1; renderLabelRows();
  });
  function addLabelRow() {
    const name = $("lb-new").value.trim(), err = $("lb-err");
    const bad = !name ? "Введите название метки." : [...name].length > 40 ? "Название длиннее 40 символов." :
      lbRows.some((r) => r.name === name) ? "Такая метка уже есть." : "";
    err.textContent = bad; err.hidden = !bad;
    if (bad) return;
    lbDeleted.delete(name); // adding it again cancels its deletion
    lbRows.push({ name, path: "", color: newLabelColor() }); lbRows.sort((a, b) => a.name.localeCompare(b.name));
    $("lb-new").value = ""; renderLabelRows();
    $("lb-rows").querySelector(`[data-lbpath="${lbRows.findIndex((r) => r.name === name)}"]`)?.focus();
  }
  $("lb-add").onclick = addLabelRow;
  $("lb-new").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addLabelRow(); } });
  $("lb-rows").addEventListener("input", (e) => { const i = e.target.dataset.lbpath; if (i !== undefined) lbRows[i].path = e.target.value; });
  $("lb-rows").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-lbdel]"), pick = e.target.closest("[data-lbpick]");
    if (del) askDeleteLabel(Number(del.dataset.lbdel));
    if (pick) {
      const r = lbRows[Number(pick.dataset.lbpick)];
      const dir = await pickFolder("Папка для метки «" + r.name + "»", r.path); if (dir) { r.path = dir; renderLabelRows(); }
    }
  });
  function readLabelColors() {
    const out = {};
    for (const r of lbRows) out[r.name] = r.color;
    return out;
  }
  function readLabelPaths() {
    const out = {};
    for (const r of lbRows) out[r.name] = r.path.trim();
    return out;
  }
  $("st-port-num").addEventListener("input", () => { $("st-port-note").hidden = !(port && Number($("st-port-num").value) !== port.port); });

  // ---------- folder picker (our own window, the same in the browser and in the app) ----------
  // any: a file can be chosen as well as a folder; torrents: only .torrent files can be chosen (any = "torrent"), several
  // at once (click, Ctrl+click, Shift+click for a run of them, Ctrl+A for all in the folder), and the answer is a list
  const pk = { resolve: null, data: null, sel: "", seq: 0, any: false, torrents: false, picked: [], anchor: -1 };
  const pkFinish = (v) => { const r = pk.resolve; pk.resolve = null; if (r) r(pk.torrents && v ? [].concat(v) : v); };
  const PK_HINT = $("pk-path").getAttribute("placeholder");
  const isTorrentName = (n) => /\.torrent$/i.test(n);
  const pkCanChoose = (v) => !!v && (!pk.torrents || isTorrentName(v));
  function pickFolder(title, initial, any) {
    return new Promise((resolve) => {
      if ($("dlg-picker").open) return resolve("");
      pk.resolve = resolve; pk.sel = ""; pk.picked = []; pk.anchor = -1; pk.torrents = any === "torrent"; pk.any = any === true;
      $("pk-path").placeholder = PK_HINT;
      $("pk-list").setAttribute("aria-multiselectable", pk.torrents);
      $("pk-path-l").textContent = pk.torrents ? "Выбранный файл" : "Выбранная папка";
      $("pk-newbtn").hidden = pk.torrents;
      $("pk-title").textContent = title || "Выбор папки";
      $("pk-newrow").hidden = true; $("pk-err").hidden = true; $("pk-path").value = initial || "";
      $("dlg-picker").showModal();
      pkGo(initial || "");
    });
  }
  $("dlg-picker").addEventListener("close", () => pkFinish("")); // closed without choosing
  async function pkGo(path) {
    const seq = ++pk.seq;
    let d;
    try { d = await api("GET", "/api/fs?path=" + encodeURIComponent(path)); }
    catch (x) { $("pk-err").textContent = x.message; $("pk-err").hidden = false; return; }
    if (seq !== pk.seq) return; // a newer request is on its way
    if (!d) { $("pk-err").textContent = "Сервер не вернул список папок."; $("pk-err").hidden = false; return; }
    pk.data = d; pk.sel = ""; pk.picked = []; pk.anchor = -1;
    $("pk-path").placeholder = PK_HINT;
    $("pk-err").hidden = true;
    $("pk-path").value = pk.torrents ? "" : d.path; // choosing a .torrent: a folder is only the way to it
    renderPicker();
  }
  // How full a disk is, for the bar under a place: the share used, the caption, and the colour (yellow under a tenth
  // free, red under 2% or 1 GB). null when the server could not tell (a network folder): then there is no bar.
  function diskBar(total, free) {
    if (!(total > 0) || !(free >= 0)) return null;
    const share = free / total;
    return { used: Math.min(100, Math.round((1 - share) * 1000) / 10), text: `Свободно ${sizeText(free)} из ${sizeText(total)}`,
      cls: share < 0.02 || free < 2 ** 30 ? "bad" : share < 0.1 ? "warn" : "" };
  }
  const pkDate = (s) => { const t = Date.parse(s); return t > 31536000000 ? new Date(t).toLocaleDateString(LOCALE) + " " + new Date(t).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : ""; };
  function renderPicker() {
    const d = pk.data; if (!d) return;
    $("pk-up").disabled = d.parent === null;
    $("pk-newbtn").disabled = !d.path;
    $("pk-crumbs").innerHTML = d.crumbs.map((c, i) => (i ? '<span class="sep">›</span>' : "") + `<button type="button" data-go="${esc(c.path)}">${esc(c.name)}</button>`).join("");
    $("pk-crumbs").scrollLeft = 1e6;
    const inside = (p) => d.path && (d.path === p || d.path.toLowerCase().startsWith(p.replace(/[\\/]+$/, "").toLowerCase() + (p.endsWith("\\") || p.endsWith("/") ? "" : "\\")) );
    const cur = d.places.filter((p) => d.path === p.path);
    const curPlace = cur[0] || d.places.filter((p) => p.kind === "drive" && inside(p.path))[0] ||
      d.places.filter((p) => p.kind === "place" && (d.path === p.path || d.path.startsWith(p.path + "/")))[0]; // Umbrel's folders, by their names
    let last = "";
    $("pk-places").innerHTML = d.places.map((p) => {
      const sep = last && last !== p.kind && (p.kind === "drive") ? '<div class="sp"></div>' : "";
      last = p.kind;
      const bar = diskBar(p.totalBytes, p.freeBytes);
      const label = bar ? `<span class="pl"><span>${esc(p.name)}</span><span class="dbar ${bar.cls}"><i style="width:${bar.used}%"></i></span><span class="cap">${bar.text}</span></span>` : `<span>${esc(p.name)}</span>`;
      return sep + `<button type="button" data-go="${esc(p.path)}" title="${esc(p.path)}"${bar ? ' class="disk"' : ""}${curPlace === p ? ' aria-current="true"' : ""}><svg class="i"><use href="#i-folder"/></svg>${label}</button>`;
    }).join("");
    const rows = d.entries.map((e, i) => e.dir ?
      `<div class="pk-row dir" role="option" data-i="${i}" data-path="${esc(e.path)}"><span class="nm"><svg class="i"><use href="#i-folder"/></svg><span>${esc(e.name)}</span></span><span class="r dt"></span><span class="dt">${pkDate(e.modified)}</span></div>` :
      pk.any || (pk.torrents && isTorrentName(e.name)) ? `<div class="pk-row file pick" role="option" data-i="${i}" data-path="${esc(e.path)}"><span class="nm"><svg class="i"><use href="#i-newfile"/></svg><span>${esc(e.name)}</span></span><span class="r dt">${bytes(e.size)}</span><span class="dt">${pkDate(e.modified)}</span></div>` :
      `<div class="pk-row file" aria-disabled="true"><span class="nm"><svg class="i"><use href="#i-newfile"/></svg><span>${esc(e.name)}</span></span><span class="r dt">${bytes(e.size)}</span><span class="dt">${pkDate(e.modified)}</span></div>`);
    $("pk-list").innerHTML = (d.error ? `<div class="pk-msg">${esc(window.__trCode(d.errorCode, null, d.error))}</div>` : "") + rows.join("") +
      (!d.error && d.entries.length === 0 ? `<div class="pk-msg">${pk.torrents ? "Здесь пусто." : "Здесь пусто. Можно выбрать эту папку или создать в ней новую."}</div>` : "") +
      (d.truncated ? '<div class="pk-msg">Показаны первые записи, остальные скрыты.</div>' : "");
    $("pk-ok").disabled = !pkCanChoose($("pk-path").value.trim());
    $("pk-free").textContent = !pk.torrents && d.freeBytes != null ? "Свободно " + sizeText(d.freeBytes) : "";
  }
  const PK_ROWS = ".pk-row.dir, .pk-row.file.pick";
  const pkFiles = () => [...$("pk-list").querySelectorAll(".pk-row.file.pick")].map((r) => r.dataset.path);
  // e: the click or key that chose it; with .torrent files Ctrl adds or takes one away and Shift takes the run from the last one
  function pkSelect(path, e) {
    pk.sel = path;
    if (pk.torrents) {
      const files = pkFiles(), i = files.indexOf(path);
      if (i < 0) { pk.picked = []; pk.anchor = -1; } // a folder: only the way to the files
      else if (e && e.shiftKey && pk.anchor >= 0) pk.picked = files.slice(Math.min(pk.anchor, i), Math.max(pk.anchor, i) + 1);
      else if (e && (e.ctrlKey || e.metaKey)) { pk.picked = pk.picked.includes(path) ? pk.picked.filter((p) => p !== path) : [...pk.picked, path]; pk.anchor = i; }
      else { pk.picked = [path]; pk.anchor = i; }
    }
    pkMark();
  }
  // keep: the field holds what the person is typing, it is not to be replaced
  function pkMark(keep) {
    const path = pk.sel, set = new Set(pk.torrents ? pk.picked : [path]);
    for (const r of $("pk-list").querySelectorAll(PK_ROWS)) {
      const on = set.has(r.dataset.path) || (r.dataset.path === path && r.classList.contains("dir"));
      r.classList.toggle("sel", on); r.setAttribute("aria-selected", on);
      if (r.dataset.path === path) r.scrollIntoView({ block: "nearest" });
    }
    const many = pk.torrents && pk.picked.length > 1;
    $("pk-path").placeholder = many ? `Выбрано файлов: ${pk.picked.length}` : PK_HINT;
    if (!keep) $("pk-path").value = many ? "" : pk.torrents ? pk.picked[0] || path || "" : path || (pk.data && pk.data.path) || "";
    $("pk-ok").disabled = !many && !pkCanChoose($("pk-path").value.trim());
  }
  // what "Выбрать" gives: the .torrent files picked, in the order of the folder, or what the field says
  function pkChosen() {
    if (pk.torrents && pk.picked.length > 1) { const order = pkFiles(); return [...pk.picked].sort((a, b) => order.indexOf(a) - order.indexOf(b)); }
    const v = $("pk-path").value.trim();
    return pkCanChoose(v) ? v : "";
  }
  $("pk-list").addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); }); // Shift+click picks files, not the text
  $("pk-list").addEventListener("click", (e) => { const r = e.target.closest(PK_ROWS); if (r) pkSelect(r.dataset.path, e); });
  $("pk-list").addEventListener("dblclick", (e) => {
    const r = e.target.closest(PK_ROWS); if (!r) return;
    if (r.classList.contains("file")) { pkFinish(r.dataset.path); $("dlg-picker").close(); } // a file is chosen at once
    else pkGo(r.dataset.path);
  });
  $("pk-list").addEventListener("keydown", (e) => {
    const rows = [...$("pk-list").querySelectorAll(PK_ROWS)]; if (!rows.length) return;
    const i = rows.findIndex((r) => r.dataset.path === pk.sel);
    const how = { shiftKey: e.shiftKey }; // Shift+arrow takes a run of files, as in a file manager
    if (e.key === "ArrowDown") { e.preventDefault(); pkSelect(rows[Math.min(rows.length - 1, i + 1)].dataset.path, how); }
    else if (e.key === "ArrowUp") { e.preventDefault(); pkSelect(rows[Math.max(0, i - 1)].dataset.path, how); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && pk.torrents) {
      e.preventDefault();
      const files = pkFiles(); if (!files.length) return;
      pk.picked = files; pk.anchor = 0; pk.sel = files[0]; pkMark();
    }
    else if (e.key === "Enter" && i >= 0) {
      e.preventDefault();
      if (rows[i].classList.contains("file")) { pkFinish(pkChosen() || pk.sel); $("dlg-picker").close(); } else pkGo(pk.sel);
    }
    else if (e.key === "Backspace" && pk.data && pk.data.parent !== null) { e.preventDefault(); pkGo(pk.data.parent); }
  });
  for (const id of ["pk-crumbs", "pk-places"]) $(id).addEventListener("click", (e) => { const b = e.target.closest("[data-go]"); if (b) pkGo(b.dataset.go); });
  $("pk-up").onclick = () => { if (pk.data && pk.data.parent !== null) pkGo(pk.data.parent); };
  $("pk-path").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); const v = $("pk-path").value.trim();
    if (pk.torrents && isTorrentName(v)) { pkFinish(v); $("dlg-picker").close(); } else if (v) pkGo(v);
  });
  $("pk-path").addEventListener("input", () => {
    if (pk.picked.length > 1) { pk.picked = []; pk.anchor = -1; pkMark(true); } // typing a path drops the files picked in the list
    $("pk-ok").disabled = !pkCanChoose($("pk-path").value.trim());
  });
  $("pk-ok").onclick = () => { const v = pkChosen(); if (!v) return; pkFinish(v); $("dlg-picker").close(); };
  // new folder
  $("pk-newbtn").onclick = () => { $("pk-newrow").hidden = !$("pk-newrow").hidden; if (!$("pk-newrow").hidden) { $("pk-newname").value = ""; $("pk-newname").focus(); } };
  $("pk-newcancel").onclick = () => { $("pk-newrow").hidden = true; };
  async function pkMake() {
    const name = $("pk-newname").value.trim(); if (!name || !pk.data || !pk.data.path) return;
    try {
      const r = await api("POST", "/api/fs/mkdir", { parent: pk.data.path, name });
      $("pk-newrow").hidden = true; await pkGo(r.path);
    } catch (x) { $("pk-err").textContent = x.message; $("pk-err").hidden = false; }
  }
  $("pk-newok").onclick = pkMake;
  $("pk-newname").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pkMake(); } else if (e.key === "Escape") { e.stopPropagation(); $("pk-newrow").hidden = true; } });

  // every "Обзор…" button in the page opens it and puts the answer into its field
  document.querySelectorAll("[data-pick]").forEach((b) => {
    b.addEventListener("click", async () => {
      const input = $(b.dataset.pick);
      const any = b.hasAttribute("data-pick-any"); // this field takes a file as well as a folder
      const dir = await pickFolder(any ? "Выберите файл или папку" : "Выберите папку", input.value, any);
      if (dir) { input.value = dir; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); }
    });
  });

  // ---------- theme: as in the system (the default), dark, or light ----------
  // <head> sets the attribute before the first paint; this keeps it in step with the choice and, for "as in
  // the system", with the system.
  const themeQuery = matchMedia("(prefers-color-scheme: dark)");
  let theme = "system";
  try { const t = localStorage.getItem("uiTheme"); if (t === "light" || t === "dark") theme = t; } catch (_) {}
  function applyTheme() {
    const light = theme === "light" || (theme === "system" && !themeQuery.matches);
    document.documentElement.dataset.theme = light ? "light" : "dark";
    for (const r of document.querySelectorAll('input[name="th"]')) r.checked = r.value === theme;
    setTimeout(syncTitleBar, 60);
  }
  function setTheme(t) {
    theme = t === "light" || t === "dark" ? t : "system";
    try { localStorage.setItem("uiTheme", theme); } catch (_) {}
    applyTheme();
  }
  for (const r of document.querySelectorAll('input[name="th"]')) r.addEventListener("change", () => { if (r.checked) setTheme(r.value); });
  themeQuery.addEventListener("change", () => { if (theme === "system") applyTheme(); });

  // In the desktop window a link to another site opens in the user's browser (the program hands the address over).
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || typeof window.openExternal !== "function") return;
    const href = a.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(href) || a.origin === location.origin) return;
    e.preventDefault();
    window.openExternal(href);
  });

  // In the desktop window the title bar takes the colours of the top bar (and follows the light or dark theme).
  function syncTitleBar() {
    if (typeof window.setTitleBar !== "function") return;
    const bar = document.querySelector(".topbar");
    if (!bar) return;
    window.setTitleBar(getComputedStyle(bar).backgroundColor, getComputedStyle(document.body).color);
  }
  applyTheme();

  // token dialog
  $("f-token").addEventListener("submit", (e) => {
    e.preventDefault(); token = $("in-token").value.trim();
    try { localStorage.setItem("token", token); } catch (_) {}
    $("dlg-token").close(); refresh();
  });
  $("dlg-token").addEventListener("cancel", (e) => e.preventDefault()); // cannot be dismissed without a key

  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

  // ---------- first-run guide ("Быстрая настройка") ----------
  const wz = { steps: [], i: 0, cur: null, port: null, bits: false };
  const wzDesktop = () => !!window.__equinoxDesktop;
  const wzSections = () => [...document.querySelectorAll("#dlg-wizard [data-wz]")];
  function wzShow() {
    const sec = wz.steps[wz.i];
    for (const s of wzSections()) s.hidden = s !== sec;
    $("wz-title").textContent = sec.dataset.title;
    $("wz-count").textContent = wz.i > 0 && wz.i < wz.steps.length - 1 ? `Шаг ${wz.i} из ${wz.steps.length - 2}` : "";
    $("wz-dots").innerHTML = wz.steps.map((_, k) => `<i class="${k === wz.i ? "on" : k < wz.i ? "past" : ""}"></i>`).join("");
    const last = wz.i === wz.steps.length - 1;
    $("wz-back").hidden = wz.i === 0;
    $("wz-skip").hidden = last;
    $("wz-next").textContent = last ? "Готово" : wz.i === 0 ? "Начать" : "Далее";
    $("wz-err").hidden = true;
    if (last) wzSummary();
  }
  const wzUnit = () => $("wz-unit-bits").checked;
  function wzSummary() {
    const bits = wzUnit(), li = [];
    const lim = (id) => (nolimRead(id, () => limitReadPlain(id, bits)) ? `${$(id).value} ${limitUnit(bits)}` : "без ограничения");
    li.push(`Папка загрузок: ${$("wz-data").value.trim() || "—"}`);
    li.push($("wz-done").value.trim() ? `Готовые перемещаются в: ${$("wz-done").value.trim()}` : "Готовые остаются там, где скачались");
    li.push($("wz-watch").value.trim() ? `Папка автодобавления: ${$("wz-watch").value.trim()}` : "Папка автодобавления: выключена");
    li.push($("wz-copydir").value.trim() ? `Копии .torrent файлов: ${$("wz-copydir").value.trim()}` : "Копии .torrent файлов: не сохраняются");
    li.push(`Скорость: загрузка ${lim("wz-down")}, отдача ${lim("wz-up")}`);
    li.push(`Порт ${Number($("wz-port").value) || "—"}, автоматический проброс: ${$("wz-mapping").checked ? "включён" : "выключен"}`);
    if (wzDesktop()) li.push(`Запуск вместе с Windows: ${$("wz-autostart").checked ? ($("wz-starthidden").checked ? "да, в трее" : "да") : "нет"}; закрытие окна ${$("wz-closetray").checked ? "прячет в трей" : "завершает программу"}`);
    $("wz-sum").innerHTML = li.map((t) => `<li>${esc(t)}</li>`).join("");
  }
  async function openWizard() {
    if ($("dlg-wizard").open) return;
    try { wz.cur = await api("GET", "/api/settings"); wz.port = await api("GET", "/api/port"); } catch (e) { return toast(e.message, true); }
    const s = wz.cur, bits = s.speedUnit === "bits";
    wz.bits = bits;
    $("wz-data").value = s.dataDir || ""; $("wz-done").value = s.moveCompletedDir || ""; $("wz-watch").value = s.watchDir || ""; $("wz-copydir").value = s.torrentCopyDir || ""; $("wz-paused").checked = !!(s.add && s.add.paused);
    $("wz-unit-bits").checked = bits; $("wz-unit-bytes").checked = !bits;
    limitFillPlain("wz-down", s.downLimitKBps, bits); limitFillPlain("wz-up", s.upLimitKBps, bits);
    nolimSet("wz-down", s.downLimitKBps); nolimSet("wz-up", s.upLimitKBps);
    $("wz-speed-legend").textContent = `Ограничения скорости, ${limitUnit(bits)}`;
    $("wz-port").value = s.listenPort; $("wz-mapping").checked = !!wz.port.enabled; $("wz-port-note").hidden = true;
    $("wz-port").readOnly = !!s.portFixed; $("wz-port-rnd").hidden = !!s.portFixed; $("wz-port-fixed").hidden = !s.portFixed;
    $("wz-starthidden").checked = s.startHidden !== false; $("wz-closetray").checked = s.closeToTray !== false; $("wz-notify").checked = s.notifyOnComplete !== false;
    $("wz-autostart").checked = false;
    if (wzDesktop() && typeof window.getAutostart === "function") window.getAutostart().then((on) => { $("wz-autostart").checked = !!on; }).catch(() => {});
    wz.steps = wzSections().filter((x) => x.dataset.wz !== "system" || wzDesktop());
    // the step about Windows is only in the desktop app: elsewhere (Umbrel, the server) the welcome does not promise it
    $("wz-lead").textContent = wzDesktop() ? "Несколько вопросов, и клиент готов к работе: куда качать, какую скорость использовать, как соединяться с другими и как вести себя в Windows." : "Несколько вопросов, и клиент готов к работе: куда качать, какую скорость использовать и как соединяться с другими.";
    wz.i = 0; wzShow();
    $("dlg-wizard").showModal();
  }
  limitFieldsDirty(["wz-down", "wz-up"]);
  for (const r of [$("wz-unit-bytes"), $("wz-unit-bits")]) r.addEventListener("change", () => {
    const bits = wzUnit();
    if (bits === wz.bits) return;
    limitRefitPlain(["wz-down", "wz-up"], wz.bits, bits); wz.bits = bits;
    for (const id of ["wz-down", "wz-up"]) if ($(id + "-nl").checked) $(id).value = ""; // refitted to "0": it stays empty
    $("wz-speed-legend").textContent = `Ограничения скорости, ${limitUnit(bits)}`;
  });
  // a random port from the range the system keeps for private use, away from well-known services
  const randomPort = () => 49152 + Math.floor(Math.random() * (65535 - 49152 + 1));
  for (const [btn, field] of [["wz-port-rnd", "wz-port"], ["st-port-rnd", "st-port-num"]]) {
    $(btn).onclick = () => { $(field).value = randomPort(); $(field).dispatchEvent(new Event("input", { bubbles: true })); };
  }
  $("wz-port").addEventListener("input", () => { $("wz-port-note").hidden = !(wz.port && Number($("wz-port").value) !== wz.port.port); });
  $("wz-assoc").onclick = async () => {
    if (typeof window.registerHandlers !== "function") return;
    const err = await window.registerHandlers();
    if (err) { $("wz-err").textContent = "Не удалось зарегистрировать приложение: " + err; $("wz-err").hidden = false; }
  };
  async function wzSkip() { // leave the defaults, but do not ask again
    try { settings = await api("PUT", "/api/settings", { setupDone: true }); } catch (_) {}
    if ($("dlg-wizard").open) $("dlg-wizard").close();
  }
  async function wzFinish() {
    const bits = wzUnit(), n = (id) => Number($(id).value) || 0;
    const port = n("wz-port");
    if (!$("wz-data").value.trim()) { $("wz-err").textContent = "Укажите папку для загрузок."; $("wz-err").hidden = false; return; }
    if (port < 1 || port > 65535) { $("wz-err").textContent = "Порт должен быть от 1 до 65535."; $("wz-err").hidden = false; return; }
    const body = { setupDone: true,
      dataDir: $("wz-data").value.trim(), moveCompletedDir: $("wz-done").value.trim(), watchDir: $("wz-watch").value.trim(), torrentCopyDir: $("wz-copydir").value.trim(), addPaused: $("wz-paused").checked,
      speedUnit: bits ? "bits" : "bytes", listenPort: port };
    if (!wzSpeedOK()) { wz.i = wz.steps.findIndex((x) => x.dataset.wz === "speed"); wzShow(); wzSpeedOK(); return; }
    body.downLimitKBps = nolimRead("wz-down", () => limitReadPlain("wz-down", bits));
    body.upLimitKBps = nolimRead("wz-up", () => limitReadPlain("wz-up", bits));
    if (wzDesktop()) Object.assign(body, { startHidden: $("wz-starthidden").checked, closeToTray: $("wz-closetray").checked, notifyOnComplete: $("wz-notify").checked });
    $("wz-next").disabled = true;
    try {
      settings = await api("PUT", "/api/settings", body);
      if ($("wz-mapping").checked !== !!wz.port.enabled) await api("POST", "/api/port/mapping", { enabled: $("wz-mapping").checked });
      if (wzDesktop() && typeof window.setAutostart === "function") {
        const err = await window.setAutostart($("wz-autostart").checked);
        if (err) toast("Не удалось изменить автозапуск: " + err, true);
      }
      $("dlg-wizard").close(); toast("Настройка сохранена"); refresh(); checkRestart();
    } catch (x) { $("wz-err").textContent = x.message; $("wz-err").hidden = false; }
    finally { $("wz-next").disabled = false; }
  }
  // a speed step left with a cleared "Без ограничения" box and no limit in its field: the step says so and stays
  function wzSpeedOK() {
    for (const id of ["wz-down", "wz-up"]) {
      if (nolimRead(id, () => limitReadPlain(id, wzUnit())) === null) { $("wz-err").textContent = NOLIM_ASK(); $("wz-err").hidden = false; $(id).focus(); return false; }
    }
    return true;
  }
  $("wz-next").onclick = () => {
    if (wz.steps[wz.i].dataset.wz === "speed" && !wzSpeedOK()) return;
    if (wz.i < wz.steps.length - 1) { wz.i++; wzShow(); } else wzFinish();
  };
  $("wz-back").onclick = () => { if (wz.i > 0) { wz.i--; wzShow(); } };
  $("wz-skip").onclick = wzSkip;
  $("dlg-wizard").addEventListener("cancel", (e) => { e.preventDefault(); wzSkip(); }); // Esc counts as "skip"
  $("st-wizard").onclick = () => { $("dlg-settings").close(); openWizard(); };
  // A label field with a list of the labels in the look of the program (the browser's own list of a <datalist> is a
  // grey system box): the list opens on focus, narrows to what is typed, and is driven by the arrows, Enter and Escape.
  function labelPicker(input, labels = allLabels, color = labelColor) {
    const box = document.createElement("div");
    box.className = "lpick"; box.hidden = true; box.setAttribute("role", "listbox");
    input.after(box);
    input.setAttribute("aria-autocomplete", "list");
    let items = [], at = -1, typed = false, picking = false;
    const draw = () => {
      const q = typed ? input.value.trim().toLowerCase() : "";
      items = labels().filter((l) => !q || l.toLowerCase().includes(q));
      if (!items.length) { box.hidden = true; return; }
      box.innerHTML = items.map((l, i) => `<button type="button" role="option" tabindex="-1" data-lp="${i}" aria-selected="${i === at}"><i class="tagdot lc-${color(l)}"></i><span>${esc(l)}</span></button>`).join("");
      // fixed to the window, so the list may hang below the dialog instead of giving it a scrollbar; upwards when
      // there is no room under the field
      const r = input.getBoundingClientRect();
      box.hidden = false;
      box.style.left = r.left + "px"; box.style.width = r.width + "px";
      const h = box.offsetHeight;
      box.style.top = (r.bottom + 4 + h > innerHeight - 8 && r.top - 4 - h > 8 ? r.top - 4 - h : r.bottom + 4) + "px";
      const cur = box.querySelector('[aria-selected="true"]'); if (cur) cur.scrollIntoView({ block: "nearest" });
    };
    const pick = (i) => {
      picking = true;
      input.value = items[i]; box.hidden = true; typed = false;
      input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
      picking = false;
    };
    const open = () => { if (box.hidden) { at = -1; typed = false; draw(); } };
    input.addEventListener("focus", open);
    input.addEventListener("click", open);
    addEventListener("resize", () => { box.hidden = true; });
    addEventListener("scroll", (e) => { if (e.target !== box) box.hidden = true; }, true);
    input.addEventListener("input", () => { if (picking) return; typed = true; at = -1; draw(); });
    input.addEventListener("blur", () => setTimeout(() => { box.hidden = true; }, 120));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (box.hidden) { draw(); return; }
        at = e.key === "ArrowDown" ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0); draw();
      } else if (e.key === "Enter" && !box.hidden && at >= 0) { e.preventDefault(); pick(at); }
      else if (e.key === "Escape" && !box.hidden) { e.preventDefault(); e.stopPropagation(); box.hidden = true; }
    });
    box.addEventListener("mousedown", (e) => { const b = e.target.closest("[data-lp]"); if (b) { e.preventDefault(); pick(Number(b.dataset.lp)); } });
  }
  labelPicker($("lb-input"));
  // The separate add window has no main-page torrents/settings. Read the fresh
  // dialog response lazily so reopening also picks up labels and colour changes.
  labelPicker($("ao-label"),
    () => Object.keys((addInfo && addInfo.labels) || {}).filter(Boolean).sort((a, b) => a.localeCompare(b)),
    (name) => labelColor(name, addInfo && addInfo.labelColors));

  // the first start: offer the guide once
  if (!ADD_WINDOW) (async () => { if (!token) return; try { const s = await api("GET", "/api/settings"); if (!s.setupDone) openWizard(); } catch (_) {} })();

  if (!token) askToken();
  if (ADD_WINDOW) {
    // the dialog is open from the start; what arrives (a file, a magnet link) is put on its list as it comes
    window.checkPendingAddNow = checkPendingAdd;
    openAdd().then(() => {
      $("dlg-add").tabIndex = -1; $("dlg-add").focus(); // not on the close button
      // drawn: the window, which has been out of sight until now, may appear (a timer, not animation frames: a hidden
      // window gets none)
      setTimeout(() => { if (typeof window.addWindowReady === "function") window.addWindowReady(); }, 120);
      const again = () => checkPendingAdd().finally(() => setTimeout(again, 700)); again(); });
  } else {
    loop();
    checkRestart(); setInterval(checkRestart, 20000);
  }
  // Updates: an automatic check shortly after start and then every 15 minutes, unless turned off; a manual check (the About section's button) always works regardless. The
  // schedule is made again when the settings are saved. Only the first schedule after the check was off makes the
  // check at once: a new period alone does not.
  let updStartTimer = null, updTimer = null;
  function scheduleUpdateChecks(s) {
    clearInterval(updTimer);
    const wasOn = updTimer !== null;
    updTimer = null;
    if (!s || s.autoUpdateCheck === false) { clearTimeout(updStartTimer); updStartTimer = null; return; }
    const every = 15 * 60000; // the period is fixed (the same as the daemon's, config.UpdateCheckInterval)
    updTimer = setInterval(() => checkUpdate(true), every); // the timer is due, so it must not be answered from the cache
    if (!wasOn && updStartTimer === null) updStartTimer = setTimeout(() => { updStartTimer = null; checkUpdate(false); }, 5000);
  }
  if (!ADD_WINDOW) (async () => {
    if (!token) return;
    try { scheduleUpdateChecks(await api("GET", "/api/settings")); } catch (_) {}
  })();
  // The tray menu's "Настройки": the desktop program opens the settings of a window that exists (openSettingsNow), or
  // makes the window with #settings in its address.
  window.openSettingsNow = () => { if (!ADD_WINDOW) $("btn-settings").click(); };
  if (location.hash === "#settings" || linkSettings) {
    history.replaceState(null, "", location.pathname + location.search);
    setTimeout(window.openSettingsNow, 600);
  }
})();
