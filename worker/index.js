/**
 * Quiet Internet — Cloudflare Worker edge layer.
 *
 * Static PWA files are served by Workers Static Assets (env.ASSETS).
 * This Worker only handles /api/* routes:
 *   GET  /api/feed   public, cached, ETag-aware curated feed read from KV
 *   POST /api/sync   Bearer SYNC_SECRET — GitHub Actions pushes validated feed
 *   POST /api/drop   Bearer DROP_SECRET — instant 1-tap manual link save
 *
 * All heavy work (RSS parsing, Groq calls) happens in Python on GitHub Actions.
 */

const FEED_KEY = "feed";
const SCHEMA = 1;
const MAX_ITEMS = 60;
const MAX_SEEN = 1500;
const MAX_BODY_BYTES = 256 * 1024;
const CATEGORIES = ["AI", "Tech", "Business", "World", "Video", "Deep Read"];
const TAGS = ["Saved", "LinkedIn"];
const JSON_TYPE = "application/json; charset=utf-8";
const TRACKING_PARAM = /^(utm_.*|ref|fbclid|amp|gclid)$/i;

const encoder = new TextEncoder();

// ---------- helpers ----------

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": JSON_TYPE, "cache-control": "no-store", ...headers },
  });
}

function starterFeed() {
  return {
    schema: SCHEMA,
    updated_at: new Date(0).toISOString(),
    metadata: {
      sources: {},
      seen: [],
      message: "The feed is warming up. The next ingestion run will fill it.",
    },
    items: [],
  };
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Canonical URL. MUST stay byte-for-byte identical with ingest/canonical.py.
 * https forced, host lowercased, www. removed, fragment dropped, trailing
 * slashes removed from path, tracking params (utm_*, ref, fbclid, amp, gclid)
 * removed. Query order is preserved so both implementations agree.
 */
export function canonicalize(raw) {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  const query = u.search
    .replace(/^\?/, "")
    .split("&")
    .filter((seg) => {
      if (!seg) return false;
      let key = seg.split("=")[0];
      try {
        key = decodeURIComponent(key.replace(/\+/g, " "));
      } catch {
        /* keep raw key */
      }
      return !TRACKING_PARAM.test(key);
    });
  return `https://${host}${path}${query.length ? "?" + query.join("&") : ""}`;
}

function safeUrl(value) {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

function text(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function isoOrNull(value) {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function sortNewestFirst(items) {
  return items.sort((a, b) => {
    const ta = a.published_at || a.added_at || "";
    const tb = b.published_at || b.added_at || "";
    return ta < tb ? 1 : ta > tb ? -1 : 0;
  });
}

/** Keeps every manual (saved) item, fills the rest up to MAX_ITEMS. */
function capItems(items) {
  const sorted = sortNewestFirst([...items]);
  const manual = sorted.filter((i) => i.manual);
  const rest = sorted.filter((i) => !i.manual);
  const room = Math.max(MAX_ITEMS - manual.length, 0);
  return sortNewestFirst([...manual, ...rest.slice(0, room)]);
}

async function cleanItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const url = safeUrl(raw.url);
  if (!url) return null;
  const title = text(raw.title, 300);
  if (!title) return null;
  const canon = canonicalize(url.href);
  const id = (await sha256Hex(canon)).slice(0, 16);

  let thumbnail;
  if (typeof raw.thumbnail === "string" && raw.thumbnail.length <= 500) {
    const t = safeUrl(raw.thumbnail);
    if (t && t.protocol === "https:") thumbnail = t.href;
  }
  const youtubeId = typeof raw.youtube_id === "string" && /^[A-Za-z0-9_-]{11}$/.test(raw.youtube_id) ? raw.youtube_id : undefined;
  const score = Number.isFinite(raw.score) ? Math.min(10, Math.max(0, Math.round(raw.score))) : null;

  const item = {
    id,
    url: canon,
    title,
    summary: text(raw.summary, 300),
    source: text(raw.source, 80) || new URL(canon).hostname,
    source_id: text(raw.source_id, 40) || "unknown",
    category: CATEGORIES.includes(raw.category) ? raw.category : "Tech",
    published_at: isoOrNull(raw.published_at),
    added_at: isoOrNull(raw.added_at) || new Date().toISOString(),
    score,
  };
  if (TAGS.includes(raw.tag)) item.tag = raw.tag;
  if (thumbnail) item.thumbnail = thumbnail;
  if (youtubeId) item.youtube_id = youtubeId;
  if (raw.manual === true) {
    item.manual = true;
    item.note = text(raw.note, 300);
  }
  return item;
}

function cleanMetadata(raw) {
  const meta = raw && typeof raw === "object" ? raw : {};
  const sources = {};
  if (meta.sources && typeof meta.sources === "object") {
    for (const [id, s] of Object.entries(meta.sources).slice(0, 60)) {
      if (!s || typeof s !== "object") continue;
      sources[text(id, 40)] = {
        name: text(s.name, 80),
        status: s.status === "degraded" ? "degraded" : "ok",
        reason: text(s.reason, 200),
        updated_at: isoOrNull(s.updated_at),
        items: Number.isFinite(s.items) ? Math.max(0, Math.round(s.items)) : 0,
      };
    }
  }
  const seen = Array.isArray(meta.seen)
    ? meta.seen.filter((x) => typeof x === "string" && /^[a-f0-9]{16}$/.test(x)).slice(-MAX_SEEN)
    : [];
  return {
    sources,
    seen,
    last_run: meta.last_run && typeof meta.last_run === "object" ? meta.last_run : null,
  };
}

function bearerToken(request) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "");
  return m ? m[1].trim() : "";
}

/** Constant-time comparison to avoid timing leaks on the secrets. */
function safeEqual(a, b) {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function authorized(request, secret) {
  if (!secret) return "missing";
  const token = bearerToken(request);
  return token && safeEqual(token, secret) ? "ok" : "denied";
}

async function readJson(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) return { error: "Payload too large" };
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return { error: "Payload too large" };
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return { error: "Body must be valid JSON" };
  }
}

async function loadFeedText(env) {
  const stored = await env.FEED_KV.get(FEED_KEY);
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored);
    if (parsed && Array.isArray(parsed.items)) return { text: stored, feed: parsed };
  } catch {
    /* fall through to starter */
  }
  return null;
}

// ---------- route handlers ----------

async function handleFeed(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405, { allow: "GET, HEAD" });
  }
  const loaded = await loadFeedText(env);
  const feed = loaded ? loaded.feed : starterFeed();
  const body = loaded ? loaded.text : JSON.stringify(feed);
  const etag = `"${feed.updated_at}-${feed.items.length}"`;
  const headers = {
    "content-type": JSON_TYPE,
    "cache-control": "public, max-age=60",
    etag,
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

async function handleSync(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  const auth = authorized(request, env.SYNC_SECRET);
  if (auth === "missing") return json({ error: "SYNC_SECRET is not configured" }, 500);
  if (auth !== "ok") return json({ error: "Unauthorized" }, 401);

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const body = parsed.value;
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) {
    return json({ error: "Expected { items: [...] }" }, 400);
  }

  const seenIds = new Set();
  const items = [];
  for (const raw of body.items.slice(0, 300)) {
    const item = await cleanItem(raw);
    if (item && !seenIds.has(item.id)) {
      seenIds.add(item.id);
      items.push(item);
    }
  }

  const feed = {
    schema: SCHEMA,
    updated_at: new Date().toISOString(),
    metadata: cleanMetadata(body.metadata),
    items: capItems(items),
  };
  // Single KV key write: readers see either the old or the new feed, never a mix.
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, items: feed.items.length, updated_at: feed.updated_at });
}

async function handleDrop(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  const auth = authorized(request, env.DROP_SECRET);
  if (auth === "missing") return json({ error: "DROP_SECRET is not configured" }, 500);
  if (auth !== "ok") return json({ error: "Unauthorized" }, 401);

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const body = parsed.value || {};
  const url = safeUrl(body.url);
  if (!url) return json({ error: "Enter a valid http(s) link" }, 400);

  const canon = canonicalize(url.href);
  const id = (await sha256Hex(canon)).slice(0, 16);
  const host = new URL(canon).hostname;
  const now = new Date().toISOString();

  const loaded = await loadFeedText(env);
  const feed = loaded ? loaded.feed : starterFeed();
  if (feed.items.some((i) => i.id === id)) {
    return json({ ok: true, duplicate: true, id });
  }

  const category = CATEGORIES.includes(body.category) ? body.category : "Tech";
  const item = {
    id,
    url: canon,
    title: text(body.title, 300) || `Saved from ${host}`,
    summary: text(body.note, 300),
    source: host,
    source_id: "manual",
    category,
    tag: /(^|\.)linkedin\.com$/.test(host) ? "LinkedIn" : "Saved",
    published_at: now,
    added_at: now,
    score: null,
    manual: true,
    note: text(body.note, 300),
  };

  feed.items = capItems([item, ...feed.items]);
  feed.updated_at = now;
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, id });
}

// ---------- entry point ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    try {
      switch (url.pathname) {
        case "/api/feed":
          return await handleFeed(request, env);
        case "/api/sync":
          return await handleSync(request, env);
        case "/api/drop":
          return await handleDrop(request, env);
        default:
          return json({ error: "Not found" }, 404);
      }
    } catch (err) {
      console.error("worker error", err && err.message);
      return json({ error: "Internal error" }, 500);
    }
  },
};
