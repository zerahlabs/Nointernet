(() => {
  "use strict";

  const READ_KEY = "qi.read";
  const KEY_KEY = "qi.dropKey";
  const THEME_KEY = "qi.theme";
  const LAYOUT_KEY = "qi.layout";
  const MAX_READ = 2000;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const UNITS = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]];
  const SRC_LABELS = { reddit: "Reddit", linkedin: "LinkedIn", news: "News", youtube: "YouTube", manual: "Personal" };
  const TARGET_LABELS = {
    reddit: ["Subreddit name", "technology"],
    news: ["News RSS feed URL", "https://feeds.bbci.co.uk/news/world/rss.xml"],
    rss: ["RSS / Atom feed URL", "https://example.com/rss.xml"],
    youtube: ["YouTube channel ID (starts with UC)", "UCYO_jab_esuFRV4b17AJtAw"],
    linkedin: ["LinkedIn RSS / bridge URL", "https://rss.example.com/linkedin"],
  };

  // Static authored SVG icon paths (zero HTML injection risk, unified 1.8px stroke).
  const ICONS = {
    plus: ["M12 5v14", "M5 12h14"],
    search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.3-4.3"],
    settings: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"],
    sun: ["M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z", "M12 1v2", "M12 21v2", "M4.22 4.22l1.42 1.42", "M18.36 18.36l1.42 1.42", "M1 12h2", "M21 12h2", "M4.22 19.78l1.42-1.42", "M18.36 5.64l1.42-1.42"],
    moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"],
    share: ["M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8", "M16 6l-4-4-4 4", "M12 2v13"],
    check: ["M20 6L9 17l-5-5"],
    circle: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z"],
    edit: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"],
    pin: ["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"],
    stream: ["M4 6h16", "M4 12h16", "M4 18h10"],
    grid: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"],
    list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
    home: ["M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z"],
    bookmark: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"],
    globe: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M2 12h20", "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"],
    play: ["M6 4l14 8-14 8z"],
    image: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z", "M21 15l-5-5L5 21"],
    type: ["M4 7V4h16v3", "M9 20h6", "M12 4v16"],
    message: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
    link: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
    spark: ["M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3z"],
    note: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M8 13h8", "M8 17h5"],
    tag: ["M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z", "M7 7h.01"],
    refresh: ["M21 12a9 9 0 0 0-15.5-6.36L3 8", "M3 3v5h5", "M3 12a9 9 0 0 0 15.5 6.36L21 16", "M16 16h5v5"],
  };

  function svgIcon(name, cls = "ico") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", cls);
    for (const d of ICONS[name] || ICONS.circle) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    return svg;
  }

  const RAIL_GROUPS = {
    "rail-library": [
      { id: "all", label: "All Items", icon: "home" },
      { id: "unread", label: "Unread", icon: "circle" },
      { id: "Pinned", label: "Pinned", icon: "pin" },
      { id: "Saved", label: "Saved & Mine", icon: "bookmark" },
    ],
    "rail-streams": [
      { id: "src:reddit", label: "Reddit", icon: "message" },
      { id: "src:linkedin", label: "LinkedIn", icon: "link" },
      { id: "src:news", label: "News", icon: "globe" },
      { id: "Video", label: "Videos", icon: "play" },
      { id: "kind:photo", label: "Photos", icon: "image" },
      { id: "kind:text", label: "Text notes", icon: "type" },
    ],
    "rail-topics": [
      { id: "AI", label: "AI", icon: "spark" },
      { id: "Tech", label: "Tech", icon: "tag" },
      { id: "Business", label: "Business", icon: "tag" },
      { id: "World", label: "World", icon: "globe" },
      { id: "Deep Read", label: "Deep Read", icon: "note" },
    ],
  };

  const FILTER_TITLES = {
    all: "All Items", unread: "Unread", Pinned: "Pinned", Saved: "Saved & Mine",
    "src:reddit": "Reddit", "src:linkedin": "LinkedIn", "src:news": "News",
    Video: "Videos", "kind:photo": "Photos", "kind:text": "Text Notes",
    AI: "AI", Tech: "Tech", Business: "Business", World: "World", "Deep Read": "Deep Read",
  };

  const state = {
    items: [],
    meta: {},
    prefs: { brand: "Quiet Internet", include_keywords: [], mute_keywords: [], taste_note: "", sources: [] },
    updated: null,
    filter: "all",
    query: "",
    layout: loadPref(LAYOUT_KEY, "stream"),
    theme: loadPref(THEME_KEY, "auto"),
    read: loadRead(),
    expanded: new Set(),
    pendingAction: null,
    confirmDeleteId: null,
    loaded: false,
    etag: null,
    refreshing: false,
  };

  function loadPref(k, fallback) {
    try { return localStorage.getItem(k) || fallback; } catch { return fallback; }
  }
  function savePref(k, v) {
    try { localStorage.setItem(k, v); } catch { /* blocked */ }
  }
  function loadRead() {
    try { return new Set(JSON.parse(localStorage.getItem(READ_KEY) || "[]")); }
    catch { return new Set(); }
  }
  function saveRead() {
    const list = [...state.read].slice(-MAX_READ);
    state.read = new Set(list);
    try { localStorage.setItem(READ_KEY, JSON.stringify(list)); } catch { /* blocked */ }
  }

  function rel(iso) {
    if (!iso) return "";
    const diff = (Date.parse(iso) - Date.now()) / 1000;
    for (const [unit, secs] of UNITS) {
      if (Math.abs(diff) >= secs) return rtf.format(Math.round(diff / secs), unit);
    }
    return "just now";
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
  }

  function dropKey() {
    try { return localStorage.getItem(KEY_KEY) || ""; } catch { return ""; }
  }

  function requireKey(after) {
    if (dropKey()) { after(); return; }
    state.pendingAction = after;
    $("key-msg").textContent = "";
    $("key-dialog").showModal();
  }

  async function apiAuth(url, method, body) {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", authorization: "Bearer " + dropKey() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) {
      try { localStorage.removeItem(KEY_KEY); } catch { /* ignore */ }
      return { res, data: { error: "Drop key rejected. Re-enter it and try again." } };
    }
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  function applyBrand() {
    const brand = (state.prefs && state.prefs.brand) || "Quiet Internet";
    const h1 = $("brand-title");
    if (h1) h1.textContent = brand;
    const sb = $("sidebar-brand");
    if (sb) sb.textContent = brand;
    document.title = brand;
  }

  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === "dark" || state.theme === "light") root.setAttribute("data-theme", state.theme);
    else root.removeAttribute("data-theme");
    const btn = $("theme-toggle");
    const darkActive = state.theme === "dark" || (state.theme === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", darkActive ? "#11110f" : "#f7f5f0");
    if (btn) {
      btn.replaceChildren(svgIcon(darkActive ? "sun" : "moon"));
      btn.setAttribute("title", `Theme: ${state.theme} (T)`);
    }
  }

  function applyLayout() {
    const list = $("feed");
    const main = document.querySelector("main");
    if (list) list.className = "feed" + (state.layout !== "stream" ? ` layout-${state.layout}` : "");
    if (main) main.classList.toggle("is-grid", state.layout === "grid");
    for (const mode of ["stream", "grid", "compact"]) {
      const b = $(`layout-${mode}`);
      if (b) b.setAttribute("aria-pressed", String(state.layout === mode));
    }
  }

  function parseLines(raw) {
    return String(raw || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  }
  function splitCsv(raw) {
    return String(raw || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  }

  function isMuted(it) {
    const mutes = (state.prefs && state.prefs.mute_keywords) || [];
    if (!mutes.length || it.pinned || it.manual || it.edited) return false;
    const hay = [it.title, it.summary, it.body, it.source, it.note].filter(Boolean).join(" ").toLowerCase();
    return mutes.some((w) => w && hay.includes(w.toLowerCase()));
  }

  function matchesFilter(it, f) {
    if (isMuted(it)) return false;
    if (f === "all") return true;
    if (f === "unread") return !state.read.has(it.id);
    if (f === "Pinned") return !!it.pinned;
    if (f === "Saved") return !!it.manual;
    if (f === "src:reddit") return it.source_type === "reddit" || it.tag === "Reddit";
    if (f === "src:linkedin") return it.source_type === "linkedin" || it.tag === "LinkedIn";
    if (f === "src:news") return it.source_type === "news" || it.tag === "News" || it.category === "World";
    if (f === "kind:photo") return it.kind === "photo" || (Array.isArray(it.images) && it.images.length > 0);
    if (f === "kind:text") return it.kind === "text";
    return it.category === f;
  }

  function visible() {
    const q = state.query.trim().toLowerCase();
    return state.items.filter((it) => {
      if (!matchesFilter(it, state.filter)) return false;
      if (!q) return true;
      const hay = [it.title, it.summary, it.body, it.source, it.note, it.tag, it.category].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  // ---------- feed ----------

  async function load({ conditional = false } = {}) {
    try {
      const headers = {};
      if (conditional && state.etag) headers["if-none-match"] = state.etag;
      const tok = dropKey();
      if (tok) headers.authorization = "Bearer " + tok;
      const res = await fetch("/api/feed", { cache: "no-cache", headers });
      if (res.status === 401) {
        try { localStorage.removeItem(KEY_KEY); } catch { /* ignore */ }
        state.loaded = true;
        const skel = $("skeletons");
        if (skel) skel.hidden = true;
        const ls = $("lock-screen");
        if (ls) {
          ls.hidden = false;
          const pinInput = ls.querySelector("input[name=pin]");
          if (pinInput) setTimeout(() => pinInput.focus(), 60);
        }
        return false;
      }
      if (res.status === 304) return false;
      if (!res.ok) throw new Error("HTTP " + res.status);
      if ($("lock-screen")) $("lock-screen").hidden = true;
      if (res.headers && typeof res.headers.get === "function") {
        state.etag = res.headers.get("etag") || state.etag;
      }
      const feed = await res.json();
      state.items = Array.isArray(feed.items) ? feed.items : [];
      state.meta = feed.metadata || {};
      if (feed.prefs && typeof feed.prefs === "object") state.prefs = { ...state.prefs, ...feed.prefs };
      state.updated = feed.updated_at;
      state.loaded = true;
      applyBrand();
      render();
      return true;
    } catch {
      state.loaded = true;
      const skel = $("skeletons");
      if (skel) skel.hidden = true;
      if (!state.items.length) {
        $("status").textContent = "Couldn’t load the feed. Check your connection and retry.";
        $("status").hidden = false;
      } else {
        toast("Offline — showing saved feed");
      }
      return false;
    } finally {
      updateHealth();
      renderInspector();
    }
  }

  function setRefreshSpin(on) {
    for (const id of ["refresh-btn", "bnav-refresh"]) {
      const btn = $(id);
      if (!btn) continue;
      btn.classList.toggle("is-spinning", on);
      btn.disabled = on;
    }
  }

  async function refreshLatest() {
    if (state.refreshing) return;
    state.refreshing = true;
    setRefreshSpin(true);
    const ptr = $("ptr-indicator");
    if (ptr && !ptr.hidden) ptr.textContent = "Checking for latest items…";
    try {
      // Zero-token fast path: if drop key is set, ask the Worker for delta-only new items.
      if (dropKey()) {
        const { res, data } = await apiAuth("/api/refresh", "POST", {});
        if (res.ok) {
          if (data.throttled) {
            await load({ conditional: true });
            toast(`Up to date (0 tokens · next check in ${data.retry_after_s}s)`);
          } else if (data.added > 0) {
            state.etag = null;
            await load();
            toast(`+${data.added} fresh ${data.added === 1 ? "item" : "items"} (0 tokens)`);
          } else {
            await load({ conditional: true });
            toast("Already up to date (0 tokens)");
          }
          return;
        }
      }
      // Fallback / read-only refresh: ETag-conditional GET (0 tokens, 304 when unchanged).
      const changed = await load({ conditional: true });
      toast(changed ? "Feed refreshed" : "Already up to date");
    } catch {
      toast("Offline — showing cached feed");
    } finally {
      state.refreshing = false;
      setRefreshSpin(false);
      if (ptr) ptr.hidden = true;
    }
  }

  function renderRail() {
    for (const [containerId, entries] of Object.entries(RAIL_GROUPS)) {
      const host = $(containerId);
      if (!host) continue;
      host.replaceChildren();
      for (const entry of entries) {
        const count = state.items.filter((it) => matchesFilter(it, entry.id)).length;
        const btn = el("button", "rail-item");
        btn.type = "button";
        btn.dataset.filter = entry.id;
        btn.setAttribute("aria-pressed", String(state.filter === entry.id));
        btn.appendChild(svgIcon(entry.icon, "ico ico-sm"));
        btn.appendChild(el("span", "rail-item-label", entry.label));
        if (count > 0 || entry.id === "all" || entry.id === "unread") {
          btn.appendChild(el("span", "rail-badge", String(count)));
        }
        btn.addEventListener("click", () => selectFilter(entry.id));
        host.appendChild(btn);
      }
    }
  }

  function renderInspector() {
    const stats = $("snapshot-stats");
    if (stats) {
      stats.replaceChildren();
      const total = state.items.length;
      const unread = state.items.filter((i) => !state.read.has(i.id) && !isMuted(i)).length;
      const pinned = state.items.filter((i) => i.pinned).length;
      const scored = state.items.filter((i) => i.score != null);
      const avg = scored.length ? (scored.reduce((s, i) => s + i.score, 0) / scored.length).toFixed(1) : "—";
      const rows = [
        ["Items in edition", String(total)],
        ["Unread", String(unread)],
        ["Pinned", String(pinned)],
        ["Avg AI score", scored.length ? `${avg}/10` : avg],
      ];
      for (const [label, val] of rows) {
        const r = el("div", "stat-row");
        r.append(el("span", null, label), el("strong", null, val));
        stats.appendChild(r);
      }
    }
    const lu = $("last-updated");
    if (lu) {
      lu.textContent = state.updated && state.updated !== "1970-01-01T00:00:00.000Z"
        ? `Updated ${rel(state.updated)}`
        : "Not synced yet";
    }
    const ms = $("inspector-sources");
    if (ms) {
      ms.replaceChildren();
      const entries = Object.entries(state.meta.sources || {}).slice(0, 8);
      if (!entries.length) {
        ms.appendChild(el("li", "muted", "No source report yet."));
      } else {
        for (const [id, s] of entries) {
          const li = el("li");
          const left = el("span", "mini-src-name");
          left.append(el("span", "dot " + (s.status === "degraded" ? "dot-warn" : "dot-ok")), el("span", null, s.name || id));
          li.append(left, el("span", "mini-src-count", s.status === "degraded" ? "warn" : String(s.items || 0)));
          ms.appendChild(li);
        }
      }
    }
  }

  function render() {
    const skel = $("skeletons");
    if (skel && state.loaded) skel.hidden = true;

    renderRail();
    renderInspector();

    const list = $("feed");
    list.replaceChildren();
    const items = visible();

    const vt = $("view-title");
    if (vt) vt.textContent = state.query.trim() ? `Search: “${state.query.trim()}”` : (FILTER_TITLES[state.filter] || state.filter);
    const vc = $("view-count");
    if (vc) vc.textContent = `${items.length} ${items.length === 1 ? "item" : "items"}`;

    const summaryEl = $("feed-summary");
    if (summaryEl) {
      const hiddenCount = state.items.filter(isMuted).length;
      if (state.items.length && (state.query.trim() || hiddenCount)) {
        const parts = [`${items.length} shown`];
        if (hiddenCount) parts.push(`${hiddenCount} muted`);
        summaryEl.textContent = parts.join(" · ");
        summaryEl.hidden = false;
      } else {
        summaryEl.hidden = true;
      }
    }

    const status = $("status");
    status.replaceChildren();
    if (!state.items.length) {
      status.appendChild(el("p", "empty-text", state.meta.message || "Nothing here yet. Click Compose or Drop to add your first post or link."));
      status.hidden = false;
    } else if (!items.length) {
      const msg = state.query.trim()
        ? "No items match your search."
        : state.filter === "unread" ? "You’re all caught up."
        : state.filter === "src:reddit" ? "No Reddit posts yet. Drop a Reddit link or add OAuth credentials in Sources."
        : state.filter === "src:linkedin" ? "No LinkedIn posts yet. Paste any LinkedIn post link to save it here."
        : "Nothing in this view yet.";
      status.appendChild(el("p", "empty-text", msg));
      if (!state.query.trim() && (state.filter === "src:reddit" || state.filter === "src:linkedin" || state.filter === "Saved" || state.filter === "kind:photo" || state.filter === "kind:text")) {
        const cta = el("button", "btn primary small", state.filter === "kind:text" ? "Write a note" : state.filter === "kind:photo" ? "Add a photo post" : "Drop a link");
        cta.type = "button";
        cta.addEventListener("click", () => openDrop(state.filter === "kind:text" || state.filter === "kind:photo" ? "post" : "drop"));
        status.appendChild(cta);
      }
      status.hidden = false;
    } else {
      status.hidden = true;
    }

    const frag = document.createDocumentFragment();
    items.forEach((it, idx) => frag.appendChild(card(it, idx === 0 && state.layout === "stream" && (it.pinned || (it.score != null && it.score >= 8)))));
    list.appendChild(frag);
  }

  function sourcePillClass(it) {
    if (it.source_type === "reddit" || it.tag === "Reddit") return "pill pill-reddit";
    if (it.source_type === "linkedin" || it.tag === "LinkedIn") return "pill pill-linkedin";
    if (it.source_type === "news" || it.tag === "News") return "pill pill-news";
    if (it.source_type === "youtube" || it.kind === "video") return "pill pill-video";
    return "pill pill-tag";
  }

  function card(it, featured = false) {
    const isRead = state.read.has(it.id);
    const li = el("li", "card" + (isRead ? " is-read" : "") + (it.pinned ? " is-pinned" : "") + (featured ? " is-featured" : ""));
    li.dataset.id = it.id;

    // Header row: badges + timestamp
    const head = el("div", "card-head");
    const badges = el("div", "card-badges");
    if (it.pinned) {
      const p = el("span", "pill pill-accent");
      p.append(svgIcon("pin", "ico ico-sm"), el("span", null, "Pinned"));
      badges.appendChild(p);
    }
    const srcLabel = SRC_LABELS[it.source_type] || it.tag;
    if (srcLabel) badges.appendChild(el("span", sourcePillClass(it), srcLabel));
    badges.appendChild(el("span", "pill", it.category || "Tech"));
    if (it.score != null) {
      badges.appendChild(el("span", "score-pill" + (it.score >= 8 ? " high" : ""), `${it.score}/10`));
    }
    if (it.edited) badges.appendChild(el("span", "pill pill-tag", "Edited"));
    head.appendChild(badges);
    const when = rel(it.published_at || it.added_at);
    if (when) head.appendChild(el("span", "card-time", when));
    li.appendChild(head);

    // Media lead for video/photo cards when featured or in grid mode
    const imgs = Array.isArray(it.images) && it.images.length ? it.images : it.thumbnail ? [it.thumbnail] : [];

    // Headline
    const h = el("h2");
    if (it.url) {
      const a = el("a", null, it.title);
      a.href = it.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.referrerPolicy = "no-referrer";
      h.appendChild(a);
    } else {
      h.textContent = it.title;
    }
    li.appendChild(h);

    // Body or summary
    if (it.body) {
      const expanded = state.expanded.has(it.id);
      const long = it.body.length > 260;
      const bodyText = long && !expanded ? it.body.slice(0, 260).trimEnd() + "…" : it.body;
      li.appendChild(el("p", "body-text", bodyText));
      if (long) {
        const more = el("button", "more-btn", expanded ? "Show less" : "Read more");
        more.type = "button";
        more.addEventListener("click", () => {
          if (expanded) state.expanded.delete(it.id);
          else state.expanded.add(it.id);
          render();
        });
        li.appendChild(more);
      }
    } else if (it.summary) {
      li.appendChild(el("p", "summary", it.summary));
    }

    if (it.note && it.note !== it.summary) {
      const nb = el("p", "note-box");
      nb.append(svgIcon("note", "ico ico-sm"), el("span", null, it.note));
      li.appendChild(nb);
    }

    // Media: YouTube lite embed, direct HTTPS video, or photo gallery
    if (it.youtube_id) {
      li.appendChild(liteVideo(it));
    } else if (it.video_url) {
      const video = el("video", "video-el");
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      if (imgs[0]) video.poster = imgs[0];
      video.src = it.video_url;
      li.appendChild(video);
    } else if (imgs.length) {
      li.appendChild(mediaGrid(imgs, it.title));
    }

    // Footer: source + actions
    const foot = el("div", "card-foot");
    const meta = el("div", "meta");
    meta.appendChild(el("span", "source-name", it.source || "Personal"));
    if (it.kind && it.kind !== "article") meta.appendChild(el("span", null, "· " + it.kind));
    foot.appendChild(meta);

    const actions = el("div", "actions");
    const share = el("button", "act-btn");
    share.type = "button";
    share.append(svgIcon("share", "ico ico-sm"), el("span", null, "Share"));
    share.addEventListener("click", () => shareItem(it));

    const read = el("button", "act-btn");
    read.type = "button";
    read.setAttribute("aria-pressed", String(isRead));
    read.append(svgIcon(isRead ? "circle" : "check", "ico ico-sm"), el("span", null, isRead ? "Mark unread" : "Mark read"));
    read.addEventListener("click", () => toggleRead(it.id));

    const edit = el("button", "act-btn");
    edit.type = "button";
    edit.append(svgIcon("edit", "ico ico-sm"), el("span", null, "Edit"));
    edit.addEventListener("click", () => openEdit(it));

    const pin = el("button", "act-btn");
    pin.type = "button";
    pin.setAttribute("aria-pressed", String(Boolean(it.pinned)));
    pin.append(svgIcon("pin", "ico ico-sm"), el("span", null, it.pinned ? "Unpin" : "Pin"));
    pin.addEventListener("click", () => togglePin(it));

    actions.append(share, read, edit, pin);
    foot.appendChild(actions);
    li.appendChild(foot);
    return li;
  }

  function mediaGrid(imgs, title) {
    const grid = el("div", `media-grid g${Math.min(imgs.length, 4)}`);
    for (const src of imgs.slice(0, 4)) {
      const btn = el("button", "media-btn");
      btn.type = "button";
      btn.setAttribute("aria-label", "View image: " + title);
      const img = el("img", "thumb");
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.alt = "";
      img.src = src;
      img.addEventListener("error", () => {
        btn.remove();
        if (!grid.children.length) grid.remove();
      });
      btn.addEventListener("click", () => openLightbox(src, title));
      btn.appendChild(img);
      grid.appendChild(btn);
    }
    return grid;
  }

  function openLightbox(src, alt) {
    const slot = $("lightbox-slot");
    if (!slot) return;
    const img = el("img");
    img.src = src;
    img.alt = alt || "";
    slot.replaceChildren(img);
    $("lightbox-dialog").showModal();
  }

  function liteVideo(it) {
    const wrap = el("div", "lite-wrap");
    const btn = el("button", "lite");
    btn.type = "button";
    btn.setAttribute("aria-label", "Play video: " + it.title);
    const img = el("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.alt = "";
    img.src = it.thumbnail || `https://i.ytimg.com/vi/${it.youtube_id}/hqdefault.jpg`;
    btn.appendChild(img);
    btn.addEventListener("click", () => {
      const frame = el("iframe");
      frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(it.youtube_id)}?autoplay=1&rel=0`;
      frame.title = it.title;
      frame.allow = "autoplay; encrypted-media; picture-in-picture";
      frame.allowFullscreen = true;
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      wrap.replaceChildren(frame);
    });
    wrap.appendChild(btn);
    return wrap;
  }

  async function shareItem(it) {
    const textVal = it.body || it.summary || it.title;
    const data = it.url ? { title: it.title, text: textVal, url: it.url } : { title: it.title, text: textVal };
    if (navigator.share) {
      try { await navigator.share(data); return; }
      catch (err) { if (err && err.name === "AbortError") return; }
    }
    const copyText = it.url || `${it.title}\n${textVal}`;
    try {
      await navigator.clipboard.writeText(copyText);
      toast(it.url ? "Link copied" : "Post copied");
    } catch {
      toast(copyText.slice(0, 60));
    }
  }

  function toggleRead(id) {
    if (state.read.has(id)) state.read.delete(id);
    else state.read.add(id);
    saveRead();
    render();
  }

  async function togglePin(it) {
    requireKey(async () => {
      const { res, data } = await apiAuth(`/api/item/${it.id}`, "PATCH", { pinned: !it.pinned });
      if (!res.ok) { toast(data.error || "Could not update pin"); return; }
      toast(it.pinned ? "Unpinned" : "Pinned to top");
      await load();
    });
  }

  // ---------- health ----------

  function updateHealth() {
    const sources = state.meta.sources || {};
    const entries = Object.entries(sources);
    const degraded = entries.filter(([, s]) => s.status === "degraded");
    const cls = "dot " + (degraded.length ? "dot-warn" : entries.length ? "dot-ok" : "dot-idle");
    const label = degraded.length ? `${degraded.length} sources degraded` : entries.length ? "All sources healthy" : "No source report yet";
    $("health-dot").className = cls;
    $("health").setAttribute("aria-label", label);
    if ($("rail-health-dot")) $("rail-health-dot").className = cls;
    if ($("rail-health-text")) $("rail-health-text").textContent = degraded.length ? `${degraded.length} degraded` : entries.length ? `${entries.length} sources ok` : "Sources idle";
  }

  function openHealth() {
    const list = $("health-list");
    list.replaceChildren();
    const entries = Object.entries(state.meta.sources || {});
    if (!entries.length) list.appendChild(el("li", null, "No source report yet."));
    for (const [id, s] of entries) {
      const li = el("li");
      li.appendChild(el("span", "dot " + (s.status === "degraded" ? "dot-warn" : "dot-ok")));
      const body = el("div");
      body.appendChild(el("strong", null, s.name || id));
      const detail = s.status === "degraded" ? `Degraded: ${s.reason || "unknown reason"}` : `OK · ${s.items || 0} items`;
      body.appendChild(el("small", null, detail + (s.updated_at ? ` · ${rel(s.updated_at)}` : "")));
      li.appendChild(body);
      list.appendChild(li);
    }
    $("health-dialog").showModal();
  }

  // ---------- drop / compose ----------

  function setCreateMode(mode) {
    const isPost = mode === "post";
    $("drop-form").hidden = isPost;
    $("post-form").hidden = !isPost;
    $("tab-drop").setAttribute("aria-selected", String(!isPost));
    $("tab-post").setAttribute("aria-selected", String(isPost));
    $("drop-title").textContent = isPost ? "Create a post" : "Drop a link";
  }

  function openDrop(mode = "drop") {
    $("drop-msg").textContent = "";
    if ($("post-msg")) $("post-msg").textContent = "";
    requireKey(() => {
      $("drop-form").reset();
      $("post-form").reset();
      setCreateMode(mode);
      const dlg = $("drop-dialog");
      dlg.showModal();
      const first = mode === "post" ? dlg.querySelector("#post-form input[name=title]") : dlg.querySelector("#drop-form input[name=url]");
      if (first) first.focus();
    });
  }

  async function submitDrop(ev) {
    ev.preventDefault();
    const form = $("drop-form");
    const btn = $("drop-submit");
    const msg = $("drop-msg");
    const data = new FormData(form);
    const url = String(data.get("url") || "").trim();
    msg.textContent = "";
    btn.disabled = true;
    try {
      const { res, data: body } = await apiAuth("/api/drop", "POST", {
        url,
        title: String(data.get("title") || "").trim() || undefined,
        note: String(data.get("note") || "").trim() || undefined,
        category: String(data.get("category") || "Tech"),
      });
      if (!res.ok) { msg.textContent = body.error || "Couldn’t save the link."; return; }
      $("drop-dialog").close();
      toast(body.duplicate ? "Already saved" : "Saved");
      await load();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      msg.textContent = "Offline. Try again when you’re connected.";
    } finally {
      btn.disabled = false;
    }
  }

  async function submitPost(ev) {
    ev.preventDefault();
    const form = $("post-form");
    const btn = $("post-submit");
    const msg = $("post-msg");
    const fd = new FormData(form);
    const images = parseLines(fd.get("images"));
    msg.textContent = "";
    btn.disabled = true;
    try {
      const { res, data: body } = await apiAuth("/api/post", "POST", {
        title: String(fd.get("title") || "").trim() || undefined,
        body: String(fd.get("body") || "").trim() || undefined,
        kind: String(fd.get("kind") || "text"),
        tag: String(fd.get("tag") || "Personal"),
        category: String(fd.get("category") || "Tech"),
        source: String(fd.get("source") || "").trim() || undefined,
        url: String(fd.get("url") || "").trim() || undefined,
        images: images.length ? images : undefined,
        video_url: String(fd.get("video_url") || "").trim() || undefined,
        pinned: Boolean(fd.get("pinned")),
      });
      if (!res.ok) { msg.textContent = body.error || "Couldn’t publish post."; return; }
      $("drop-dialog").close();
      toast(body.duplicate ? "Already in your feed" : "Published");
      await load();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      msg.textContent = "Offline. Try again when you’re connected.";
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- edit / delete ----------

  function openEdit(it) {
    requireKey(() => {
      state.confirmDeleteId = null;
      const form = $("edit-form");
      $("edit-msg").textContent = "";
      $("edit-delete").textContent = "Delete";
      form.elements.id.value = it.id;
      form.elements.title.value = it.title || "";
      form.elements.summary.value = it.summary || "";
      form.elements.body.value = it.body || "";
      form.elements.note.value = it.note || "";
      form.elements.category.value = it.category || "Tech";
      form.elements.kind.value = it.kind || "article";
      form.elements.source.value = it.source || "";
      form.elements.tag.value = it.tag || "";
      form.elements.url.value = it.url || "";
      const imgs = Array.isArray(it.images) && it.images.length ? it.images : it.thumbnail ? [it.thumbnail] : [];
      form.elements.images.value = imgs.join("\n");
      form.elements.video_url.value = it.video_url || (it.youtube_id ? `https://www.youtube.com/watch?v=${it.youtube_id}` : "");
      form.elements.pinned.checked = Boolean(it.pinned);
      $("edit-dialog").showModal();
    });
  }

  async function submitEdit(ev) {
    ev.preventDefault();
    const form = $("edit-form");
    const btn = $("edit-submit");
    const msg = $("edit-msg");
    const id = form.elements.id.value;
    msg.textContent = "";
    btn.disabled = true;
    try {
      const { res, data } = await apiAuth(`/api/item/${id}`, "PATCH", {
        title: form.elements.title.value.trim(),
        summary: form.elements.summary.value.trim(),
        body: form.elements.body.value.trim(),
        note: form.elements.note.value.trim(),
        category: form.elements.category.value,
        kind: form.elements.kind.value,
        source: form.elements.source.value.trim(),
        tag: form.elements.tag.value,
        url: form.elements.url.value.trim(),
        images: parseLines(form.elements.images.value),
        video_url: form.elements.video_url.value.trim(),
        pinned: form.elements.pinned.checked,
      });
      if (!res.ok) { msg.textContent = data.error || "Could not save edits."; return; }
      $("edit-dialog").close();
      toast("Changes saved");
      await load();
    } catch {
      msg.textContent = "Offline. Try again when you’re connected.";
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteCurrent() {
    const id = $("edit-form").elements.id.value;
    if (state.confirmDeleteId !== id) {
      state.confirmDeleteId = id;
      $("edit-delete").textContent = "Confirm delete";
      return;
    }
    const { res, data } = await apiAuth(`/api/item/${id}`, "DELETE");
    if (!res.ok) { $("edit-msg").textContent = data.error || "Could not delete item."; return; }
    $("edit-dialog").close();
    toast("Removed from feed");
    await load();
  }

  // ---------- prefs & sources ----------

  function setPrefsTab(tab) {
    const isSrc = tab === "sources";
    $("prefs-form").hidden = isSrc;
    $("sources-panel").hidden = !isSrc;
    $("ptab-taste").setAttribute("aria-selected", String(!isSrc));
    $("ptab-sources").setAttribute("aria-selected", String(isSrc));
  }

  function renderSources() {
    const ul = $("sources-list");
    ul.replaceChildren();
    const sources = Array.isArray(state.prefs.sources) ? state.prefs.sources : [];
    if (!sources.length) {
      ul.appendChild(el("li", "muted", "No custom sources saved yet. Add subreddits, news feeds, YouTube channels, or LinkedIn RSS below."));
      return;
    }
    for (const s of sources) {
      const li = el("li", "source-row" + (s.enabled === false ? " is-off" : ""));
      const meta = el("div", "source-meta");
      meta.appendChild(el("strong", null, s.name));
      const detail = s.subreddit ? `r/${s.subreddit}` : s.channel_id || s.url || s.type;
      meta.appendChild(el("small", null, `${s.type.toUpperCase()} · ${s.category} · ${detail}`));
      const acts = el("div", "source-actions");
      const tog = el("button", "btn ghost small", s.enabled === false ? "Enable" : "Pause");
      tog.type = "button";
      tog.addEventListener("click", () => updateSources(sources.map((x) => (x.id === s.id ? { ...x, enabled: s.enabled === false } : x))));
      const rem = el("button", "btn ghost small danger", "Remove");
      rem.type = "button";
      rem.addEventListener("click", () => updateSources(sources.filter((x) => x.id !== s.id)));
      acts.append(tog, rem);
      li.append(meta, acts);
      ul.appendChild(li);
    }
  }

  async function updateSources(nextSources) {
    requireKey(async () => {
      const { res, data } = await apiAuth("/api/prefs", "PUT", { sources: nextSources });
      if (!res.ok) { $("src-msg").textContent = data.error || "Could not update sources."; return; }
      state.prefs = data.prefs;
      $("src-msg").textContent = "";
      renderSources();
      toast("Sources updated");
    });
  }

  function openPrefs(tab = "taste") {
    $("prefs-msg").textContent = "";
    $("src-msg").textContent = "";
    const f = $("prefs-form");
    f.elements.brand.value = state.prefs.brand || "Quiet Internet";
    f.elements.include_keywords.value = (state.prefs.include_keywords || []).join(", ");
    f.elements.mute_keywords.value = (state.prefs.mute_keywords || []).join(", ");
    f.elements.taste_note.value = state.prefs.taste_note || "";
    renderSources();
    setPrefsTab(tab);
    $("prefs-dialog").showModal();
  }

  async function savePrefs(ev) {
    ev.preventDefault();
    const f = $("prefs-form");
    requireKey(async () => {
      const { res, data } = await apiAuth("/api/prefs", "PUT", {
        brand: f.elements.brand.value.trim(),
        include_keywords: splitCsv(f.elements.include_keywords.value),
        mute_keywords: splitCsv(f.elements.mute_keywords.value),
        taste_note: f.elements.taste_note.value.trim(),
      });
      if (!res.ok) { $("prefs-msg").textContent = data.error || "Could not save preferences."; return; }
      state.prefs = data.prefs;
      applyBrand();
      render();
      $("prefs-dialog").close();
      toast("Preferences saved");
    });
  }

  async function addSource(ev) {
    ev.preventDefault();
    const f = $("add-source-form");
    const type = f.elements.type.value;
    const name = f.elements.name.value.trim();
    const target = f.elements.target.value.trim();
    const category = f.elements.category.value;
    const id = `${type}-${name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || `${type}-${Date.now()}`;
    const entry = { id, name, type, category, enabled: true };
    if (type === "reddit") entry.subreddit = target.replace(/^r\//i, "");
    else if (type === "youtube") entry.channel_id = target;
    else entry.url = target;
    await updateSources([...(state.prefs.sources || []), entry]);
    if (!$("src-msg").textContent) f.reset();
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify({ prefs: state.prefs, items: state.items, exported_at: new Date().toISOString() }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "my-personal-internet-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Backup downloaded");
  }

  async function loginWithPin(pin) {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function saveKey(ev) {
    ev.preventDefault();
    const key = String(new FormData($("key-form")).get("key") || "").trim();
    const msg = $("key-msg");
    if (!key) return;
    msg.textContent = "";
    let toStore = key;
    try {
      const { res, data } = await loginWithPin(key);
      if (res.ok && data.token) {
        toStore = data.token;
      } else if (res.status === 401 || res.status === 429) {
        msg.textContent = data.error || "Invalid PIN.";
        return;
      }
    } catch {
      /* Offline/legacy fallback: store raw key */
    }
    try { localStorage.setItem(KEY_KEY, toStore); } catch {
      msg.textContent = "This browser blocked local storage.";
      return;
    }
    $("key-dialog").close();
    const next = state.pendingAction;
    state.pendingAction = null;
    if (next) next();
    else openDrop("drop");
  }

  async function submitLock(ev) {
    ev.preventDefault();
    const form = $("lock-form");
    const btn = $("lock-submit");
    const msg = $("lock-msg");
    const pin = String(new FormData(form).get("pin") || "").trim();
    if (!pin) return;
    msg.textContent = "";
    btn.disabled = true;
    try {
      const { res, data } = await loginWithPin(pin);
      if (!res.ok || !data.token) {
        msg.textContent = data.error || "Wrong PIN.";
        form.elements.pin.value = "";
        form.elements.pin.focus();
        return;
      }
      try { localStorage.setItem(KEY_KEY, data.token); } catch { /* ignore */ }
      form.reset();
      $("lock-screen").hidden = true;
      state.etag = null;
      await load();
      toast("Unlocked");
    } catch {
      msg.textContent = "Offline. Try again when connected.";
    } finally {
      btn.disabled = false;
    }
  }

  async function signOut() {
    try { localStorage.removeItem(KEY_KEY); } catch { /* ignore */ }
    if ("caches" in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.endsWith("-feed")).map((k) => caches.delete(k)));
      } catch { /* ignore */ }
    }
    state.items = [];
    state.etag = null;
    $("prefs-dialog").close();
    render();
    toast("Signed out");
    await load();
  }

  // ---------- controls & icons ----------

  function hydrateIcons() {
    const put = (id, name, cls) => { const n = $(id); if (n) n.replaceChildren(svgIcon(name, cls)); };
    put("search-toggle", "search");
    put("search-icon", "search", "ico ico-sm");
    put("prefs-open", "settings");
    put("rail-prefs", "settings");
    put("drop-open", "plus", "ico ico-lg");
    put("layout-stream", "stream", "ico ico-sm");
    put("layout-grid", "grid", "ico ico-sm");
    put("layout-compact", "list", "ico ico-sm");
    const cta = document.querySelector(".cta-plus");
    if (cta) cta.replaceChildren(svgIcon("plus", "ico ico-sm"));
    const qp = $("quick-post");
    if (qp) qp.replaceChildren(svgIcon("edit", "ico ico-sm"), el("span", null, "Write post"));
    const ql = $("quick-link");
    if (ql) ql.replaceChildren(svgIcon("link", "ico ico-sm"), el("span", null, "Drop link"));
    put("refresh-btn", "refresh");
    const bHome = $("bnav-home");
    if (bHome) bHome.replaceChildren(svgIcon("home", "ico ico-sm"), el("span", null, "Home"));
    const bUnread = $("bnav-unread");
    if (bUnread) bUnread.replaceChildren(svgIcon("circle", "ico ico-sm"), el("span", null, "Unread"));
    const bAdd = $("bnav-add");
    if (bAdd) bAdd.replaceChildren(svgIcon("plus", "ico ico-lg"));
    const bRef = $("bnav-refresh");
    if (bRef) bRef.replaceChildren(svgIcon("refresh", "ico ico-sm"), el("span", null, "Refresh"));
    const bSearch = $("bnav-search");
    if (bSearch) bSearch.replaceChildren(svgIcon("search", "ico ico-sm"), el("span", null, "Search"));
  }

  function syncBottomNav() {
    if ($("bnav-home")) $("bnav-home").setAttribute("aria-pressed", String(state.filter === "all"));
    if ($("bnav-unread")) $("bnav-unread").setAttribute("aria-pressed", String(state.filter === "unread"));
  }

  function selectFilter(id) {
    state.filter = id;
    for (const b of document.querySelectorAll(".filters button[data-filter]")) {
      b.setAttribute("aria-pressed", String(b.dataset.filter === id));
    }
    syncBottomNav();
    render();
  }

  function toggleSearch(force) {
    const bar = $("search-bar");
    const show = typeof force === "boolean" ? force : bar.hidden;
    bar.hidden = !show;
    $("search-toggle").setAttribute("aria-expanded", String(show));
    if (show) $("search-input").focus();
    else {
      state.query = "";
      $("search-input").value = "";
      render();
    }
  }

  function cycleTheme() {
    const darkNow = state.theme === "dark" || (state.theme === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    state.theme = darkNow ? "light" : "dark";
    savePref(THEME_KEY, state.theme);
    applyTheme();
  }

  function setLayout(mode) {
    state.layout = mode;
    savePref(LAYOUT_KEY, mode);
    applyLayout();
    render();
  }

  function onKeydown(ev) {
    const tag = ev.target && ev.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    if (ev.key === "/") { ev.preventDefault(); toggleSearch(true); }
    else if (ev.key === "r" || ev.key === "R") { ev.preventDefault(); refreshLatest(); }
    else if (ev.key === "n" || ev.key === "N") { ev.preventDefault(); openDrop("post"); }
    else if (ev.key === "t" || ev.key === "T") { cycleTheme(); }
    else if (ev.key === "g" || ev.key === "G") {
      const order = ["stream", "grid", "compact"];
      setLayout(order[(order.indexOf(state.layout) + 1) % order.length]);
    }
  }

  function init() {
    hydrateIcons();
    applyTheme();
    applyLayout();

    const header = document.querySelector(".top");
    const setTop = () => document.documentElement.style.setProperty("--top-h", header.offsetHeight + "px");
    setTop();
    window.addEventListener("resize", setTop);

    document.querySelector(".filters").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-filter]");
      if (btn) selectFilter(btn.dataset.filter);
    });
    $("health").addEventListener("click", openHealth);
    if ($("rail-health")) $("rail-health").addEventListener("click", openHealth);
    $("drop-open").addEventListener("click", () => openDrop("drop"));
    if ($("rail-compose")) $("rail-compose").addEventListener("click", () => openDrop("drop"));
    if ($("quick-post")) $("quick-post").addEventListener("click", () => openDrop("post"));
    if ($("quick-link")) $("quick-link").addEventListener("click", () => openDrop("drop"));
    if ($("manage-sources-link")) $("manage-sources-link").addEventListener("click", () => openPrefs("sources"));

    $("drop-form").addEventListener("submit", submitDrop);
    $("drop-cancel").addEventListener("click", () => $("drop-dialog").close());
    $("post-form").addEventListener("submit", submitPost);
    $("post-cancel").addEventListener("click", () => $("drop-dialog").close());
    $("tab-drop").addEventListener("click", () => setCreateMode("drop"));
    $("tab-post").addEventListener("click", () => setCreateMode("post"));

    $("edit-form").addEventListener("submit", submitEdit);
    $("edit-cancel").addEventListener("click", () => $("edit-dialog").close());
    $("edit-delete").addEventListener("click", deleteCurrent);

    $("prefs-open").addEventListener("click", () => openPrefs("taste"));
    if ($("rail-prefs")) $("rail-prefs").addEventListener("click", () => openPrefs("taste"));
    $("prefs-form").addEventListener("submit", savePrefs);
    $("prefs-cancel").addEventListener("click", () => $("prefs-dialog").close());
    $("sources-close").addEventListener("click", () => $("prefs-dialog").close());
    $("ptab-taste").addEventListener("click", () => setPrefsTab("taste"));
    $("ptab-sources").addEventListener("click", () => setPrefsTab("sources"));
    $("add-source-form").addEventListener("submit", addSource);
    $("src-type").addEventListener("change", (ev) => {
      const [label, ph] = TARGET_LABELS[ev.target.value] || ["URL", "https://…"];
      const input = $("add-source-form").elements.target;
      $("src-target-label").firstChild.textContent = label + " ";
      input.placeholder = ph;
    });
    $("export-btn").addEventListener("click", exportJson);
    $("reset-key-btn").addEventListener("click", signOut);

    for (const mode of ["stream", "grid", "compact"]) {
      const b = $(`layout-${mode}`);
      if (b) b.addEventListener("click", () => setLayout(mode));
    }
    if ($("theme-toggle")) $("theme-toggle").addEventListener("click", cycleTheme);
    if ($("refresh-btn")) $("refresh-btn").addEventListener("click", refreshLatest);
    if ($("bnav-home")) $("bnav-home").addEventListener("click", () => { selectFilter("all"); window.scrollTo({ top: 0, behavior: "smooth" }); });
    if ($("bnav-unread")) $("bnav-unread").addEventListener("click", () => { selectFilter("unread"); window.scrollTo({ top: 0, behavior: "smooth" }); });
    if ($("bnav-add")) $("bnav-add").addEventListener("click", () => openDrop("post"));
    if ($("bnav-refresh")) $("bnav-refresh").addEventListener("click", refreshLatest);
    if ($("bnav-search")) $("bnav-search").addEventListener("click", () => { toggleSearch(true); window.scrollTo({ top: 0, behavior: "smooth" }); });

    // Mobile pull-to-refresh gesture
    let ptrStartY = null;
    const ptr = $("ptr-indicator");
    window.addEventListener("touchstart", (ev) => {
      if (window.scrollY === 0 && !document.querySelector("dialog[open]") && ev.touches.length === 1) {
        ptrStartY = ev.touches[0].clientY;
      } else ptrStartY = null;
    }, { passive: true });
    window.addEventListener("touchmove", (ev) => {
      if (ptrStartY == null || !ptr || state.refreshing) return;
      const delta = ev.touches[0].clientY - ptrStartY;
      if (delta > 36 && window.scrollY === 0) {
        ptr.hidden = false;
        ptr.textContent = delta > 78 ? "Release to refresh latest…" : "Pull down to refresh";
      } else if (delta <= 10) ptr.hidden = true;
    }, { passive: true });
    window.addEventListener("touchend", (ev) => {
      if (ptrStartY == null) return;
      const endY = (ev.changedTouches && ev.changedTouches[0]) ? ev.changedTouches[0].clientY : ptrStartY;
      const pulled = endY - ptrStartY;
      ptrStartY = null;
      if (pulled > 78 && window.scrollY === 0) refreshLatest();
      else if (ptr) ptr.hidden = true;
    }, { passive: true });

    $("search-toggle").addEventListener("click", () => toggleSearch());
    $("search-input").addEventListener("input", (ev) => { state.query = ev.target.value; render(); });
    $("search-clear").addEventListener("click", () => {
      state.query = "";
      $("search-input").value = "";
      render();
      $("search-input").focus();
    });

    $("key-form").addEventListener("submit", saveKey);
    $("key-cancel").addEventListener("click", () => {
      state.pendingAction = null;
      $("key-dialog").close();
    });
    if ($("lock-form")) $("lock-form").addEventListener("submit", submitLock);

    window.addEventListener("keydown", onKeydown);

    load();
    // Android Web Share Target: auto-open Drop modal when another app shares a link here.
    try {
      const qs = new URLSearchParams(window.location.search);
      const sharedUrl = qs.get("url") || (qs.get("text") && /^https?:\/\//i.test(qs.get("text").trim()) ? qs.get("text").trim() : "");
      if (sharedUrl) {
        window.history.replaceState({}, "", "/");
        setTimeout(() => {
          openDrop("drop");
          const df = $("drop-form");
          if (df && df.elements.url) df.elements.url.value = sharedUrl;
          if (df && df.elements.title && qs.get("title")) df.elements.title.value = qs.get("title");
        }, 120);
      }
    } catch { /* ignore */ }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => { /* offline cache optional */ });
    }
  }

  init();
})();
