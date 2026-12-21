(() => {
  "use strict";

  const READ_KEY = "qi.read";
  const KEY_KEY = "qi.dropKey";
  const MAX_READ = 2000;
  const $ = (id) => document.getElementById(id);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const UNITS = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]];

  const state = { items: [], meta: {}, updated: null, filter: "all", read: loadRead() };

  function loadRead() {
    try {
      return new Set(JSON.parse(localStorage.getItem(READ_KEY) || "[]"));
    } catch {
      return new Set();
    }
  }
  function saveRead() {
    const list = [...state.read].slice(-MAX_READ);
    state.read = new Set(list);
    try { localStorage.setItem(READ_KEY, JSON.stringify(list)); } catch { /* storage full or blocked */ }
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
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
  }

  // ---------- feed ----------

  async function load() {
    try {
      const res = await fetch("/api/feed", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const feed = await res.json();
      state.items = Array.isArray(feed.items) ? feed.items : [];
      state.meta = feed.metadata || {};
      state.updated = feed.updated_at;
      render();
    } catch {
      if (!state.items.length) {
        $("status").textContent = "Couldn’t load the feed. Check your connection and pull to retry.";
        $("status").hidden = false;
      } else {
        toast("Offline — showing saved feed");
      }
    }
    updateHealth();
  }

  function visible() {
    const f = state.filter;
    return state.items.filter((it) => {
      if (f === "all") return true;
      if (f === "unread") return !state.read.has(it.id);
      if (f === "Saved") return !!it.manual;
      return it.category === f;
    });
  }

  function render() {
    const list = $("feed");
    list.replaceChildren();
    const items = visible();
    const status = $("status");
    if (!state.items.length) {
      status.textContent = state.meta.message || "Nothing here yet.";
      status.hidden = false;
    } else if (!items.length) {
      status.textContent = state.filter === "unread" ? "You’re all caught up." : "Nothing in this filter yet.";
      status.hidden = false;
    } else {
      status.hidden = true;
    }
    const frag = document.createDocumentFragment();
    for (const it of items) frag.appendChild(card(it));
    list.appendChild(frag);
  }

  function card(it) {
    const isRead = state.read.has(it.id);
    const li = el("li", "card" + (isRead ? " is-read" : ""));
    li.dataset.id = it.id;

    const h = el("h2");
    const a = el("a", null, it.title);
    a.href = it.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.referrerPolicy = "no-referrer";
    h.appendChild(a);
    li.appendChild(h);

    if (it.summary) li.appendChild(el("p", "summary", it.summary));

    if (it.youtube_id) li.appendChild(liteVideo(it));
    else if (it.thumbnail) {
      const img = el("img", "thumb");
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.alt = "";
      img.src = it.thumbnail;
      img.addEventListener("error", () => img.remove());
      li.appendChild(img);
    }

    const meta = el("div", "meta");
    meta.appendChild(el("span", "pill", it.category || "Tech"));
    if (it.tag) meta.appendChild(el("span", "pill pill-tag", it.tag));
    const when = rel(it.published_at || it.added_at);
    meta.appendChild(el("span", null, [it.source, when].filter(Boolean).join(" · ")));
    li.appendChild(meta);

    const actions = el("div", "actions");
    const share = el("button", "btn small", "Share");
    share.type = "button";
    share.addEventListener("click", () => shareItem(it));
    const read = el("button", "btn small", isRead ? "Mark unread" : "Mark read");
    read.type = "button";
    read.setAttribute("aria-pressed", String(isRead));
    read.addEventListener("click", () => toggleRead(it.id));
    actions.append(share, read);
    li.appendChild(actions);
    return li;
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
    const data = { title: it.title, text: it.summary || it.title, url: it.url };
    if (navigator.share) {
      try {
        await navigator.share(data);
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(it.url);
      toast("Link copied");
    } catch {
      toast(it.url);
    }
  }

  function toggleRead(id) {
    if (state.read.has(id)) state.read.delete(id);
    else state.read.add(id);
    saveRead();
    render();
  }

  // ---------- health ----------

  function updateHealth() {
    const sources = state.meta.sources || {};
    const entries = Object.entries(sources);
    const degraded = entries.filter(([, s]) => s.status === "degraded");
    const dot = $("health-dot");
    dot.className = "dot " + (degraded.length ? "dot-warn" : entries.length ? "dot-ok" : "dot-idle");
    $("health").setAttribute("aria-label", degraded.length ? `${degraded.length} sources degraded` : "All sources healthy");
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
      const detail = s.status === "degraded"
        ? `Degraded: ${s.reason || "unknown reason"}`
        : `OK · ${s.items || 0} items`;
      body.appendChild(el("small", null, detail + (s.updated_at ? ` · ${rel(s.updated_at)}` : "")));
      li.appendChild(body);
      list.appendChild(li);
    }
    $("health-dialog").showModal();
  }

  // ---------- drop ----------

  function dropKey() {
    try { return localStorage.getItem(KEY_KEY) || ""; } catch { return ""; }
  }

  function openDrop() {
    $("drop-msg").textContent = "";
    const dlg = $("drop-dialog");
    if (!dropKey()) {
      $("key-msg").textContent = "";
      $("key-dialog").showModal();
      return;
    }
    $("drop-form").reset();
    dlg.showModal();
    dlg.querySelector("input[name=url]").focus();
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
      const res = await fetch("/api/drop", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + dropKey() },
        body: JSON.stringify({
          url,
          title: String(data.get("title") || "").trim() || undefined,
          note: String(data.get("note") || "").trim() || undefined,
          category: String(data.get("category") || "Tech"),
        }),
      });
      if (res.status === 401) {
        try { localStorage.removeItem(KEY_KEY); } catch { /* ignore */ }
        msg.textContent = "Drop key rejected. Re-enter it and try again.";
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        msg.textContent = body.error || "Couldn’t save the link.";
        return;
      }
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

  function saveKey(ev) {
    ev.preventDefault();
    const key = String(new FormData($("key-form")).get("key") || "").trim();
    if (!key) return;
    try { localStorage.setItem(KEY_KEY, key); } catch {
      $("key-msg").textContent = "This browser blocked local storage.";
      return;
    }
    $("key-dialog").close();
    openDrop();
  }

  // ---------- wiring ----------

  function setFilter(btn) {
    state.filter = btn.dataset.filter;
    for (const b of document.querySelectorAll(".filters button")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    render();
  }

  function init() {
    const header = document.querySelector(".top");
    const setTop = () => document.documentElement.style.setProperty("--top-h", header.offsetHeight + "px");
    setTop();
    window.addEventListener("resize", setTop);

    document.querySelector(".filters").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-filter]");
      if (btn) setFilter(btn);
    });
    $("health").addEventListener("click", openHealth);
    $("drop-open").addEventListener("click", openDrop);
    $("drop-form").addEventListener("submit", submitDrop);
    $("drop-cancel").addEventListener("click", () => $("drop-dialog").close());
    $("key-form").addEventListener("submit", saveKey);
    $("key-cancel").addEventListener("click", () => $("key-dialog").close());

    load();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => { /* offline cache optional */ });
    }
  }

  init();
})();
