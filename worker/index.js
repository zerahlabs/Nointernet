/**
 * Quiet Internet — Cloudflare Worker edge layer.
 *
 * Static PWA files are served by Workers Static Assets (env.ASSETS).
 * This Worker only handles /api/* routes:
 *   GET    /api/auth/status  reports whether PIN/JWT auth is enabled and session valid
 *   POST   /api/login        { pin } -> HS256 JWT (30d, 5-attempt/15m brute-force lockout)
 *   GET    /api/feed         ETag-aware curated feed (requires JWT/secret when APP_PIN is set)
 *   POST   /api/sync         Bearer SYNC_SECRET — ingest pipeline pushes validated feed
 *   POST   /api/drop         Bearer JWT/DROP_SECRET — instant 1-tap manual link save
 *   POST   /api/post         Bearer JWT/DROP_SECRET — create a text, photo, video or link post
 *   POST   /api/refresh      Bearer JWT/DROP_SECRET — delta-only zero-token RSS/News/YouTube refresh
 *   PATCH  /api/item/:id     Bearer JWT/DROP_SECRET — edit any item in the feed
 *   DELETE /api/item/:id     Bearer JWT/DROP_SECRET — delete an item (stays hidden on sync)
 *   GET    /api/prefs        read personal brand, sources, keywords (JWT/secret when APP_PIN set)
 *   PUT    /api/prefs        Bearer JWT/DROP_SECRET — update personal brand, sources, keywords
 *
 * All heavy work (RSS parsing, Groq calls) happens in Python (GitHub Actions or local).
 */

const FEED_KEY = "feed";
const PREFS_KEY = "prefs";
const AUTH_LOCK_KEY = "auth_lock";
const SCHEMA = 2;
const JWT_TTL_S = 30 * 24 * 60 * 60; // 30 days
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ITEMS = 60;
const MAX_SEEN = 1500;
const MAX_DELETED = 500;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_SOURCES = 60;
const MAX_KEYWORDS = 50;
const REFRESH_COOLDOWN_MS = 3 * 60 * 1000;
const MAX_REFRESH_SOURCES = 10;
const MAX_REFRESH_ADD = 12;
const MAX_REFRESH_PER_SOURCE = 2;
const REFRESH_UA = "Mozilla/5.0 (compatible; QuietInternetBot/1.0; +https://github.com/zerahlabs/Nointernet)";
const CATEGORIES = ["AI", "Tech", "Business", "World", "Video", "Deep Read"];
const KINDS = ["article", "post", "photo", "video", "text"];
const SOURCE_TYPES = ["rss", "reddit", "youtube", "linkedin", "news", "manual"];
const TAGS = ["Saved", "LinkedIn", "Reddit", "News", "Personal", "Video", "Photo"];
const JSON_TYPE = "application/json; charset=utf-8";
const TRACKING_PARAM = /^(utm_.*|ref|fbclid|amp|gclid)$/i;
const ID_RE = /^[a-f0-9]{16}$/;
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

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
      deleted: [],
      message: "Your personal feed is warming up. Compose a post, drop a link, or run ingest to fill it.",
    },
    items: [],
  };
}

function defaultPrefs() {
  return {
    brand: "Quiet Internet",
    include_keywords: [],
    mute_keywords: [],
    taste_note: "",
    sources: [],
    updated_at: new Date(0).toISOString(),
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

function safeHttpsUrl(value, maxLen = 500) {
  if (typeof value !== "string" || value.length > maxLen) return null;
  const u = safeUrl(value);
  return u && u.protocol === "https:" ? u.href : null;
}

function extractYouTubeId(rawUrl) {
  const u = safeUrl(rawUrl);
  if (!u) return undefined;
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
  let id = "";
  if (host === "youtu.be") {
    id = u.pathname.split("/").filter(Boolean)[0] || "";
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v") || "";
    else {
      const m = /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/.exec(u.pathname);
      if (m) id = m[1];
    }
  }
  return YT_ID_RE.test(id) ? id : undefined;
}

function text(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function multilineText(value, max) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

function isoOrNull(value) {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function cleanImages(rawImages, rawThumb) {
  const out = [];
  const push = (val) => {
    const ok = safeHttpsUrl(val, 500);
    if (ok && !out.includes(ok) && out.length < 4) out.push(ok);
  };
  if (Array.isArray(rawImages)) rawImages.forEach(push);
  else if (typeof rawImages === "string") rawImages.split(/\s+/).forEach(push);
  if (rawThumb) push(rawThumb);
  return out;
}

function inferSourceType(rawType, urlStr, sourceId, tag) {
  if (SOURCE_TYPES.includes(rawType)) return rawType;
  if (tag === "LinkedIn") return "linkedin";
  if (tag === "Reddit") return "reddit";
  if (tag === "News") return "news";
  if (urlStr) {
    try {
      const h = new URL(urlStr).hostname.toLowerCase();
      if (/(^|\.)linkedin\.com$/.test(h)) return "linkedin";
      if (/(^|\.)reddit\.com$|^redd\.it$/.test(h)) return "reddit";
      if (/(^|\.)youtube\.com$|^youtu\.be$/.test(h)) return "youtube";
    } catch {
      /* ignore */
    }
  }
  if (tag === "Personal" || sourceId === "manual") return "manual";
  return "rss";
}

function inferKind(rawKind, { url, youtubeId, videoUrl, images, sourceType, body, manual }) {
  if (KINDS.includes(rawKind)) return rawKind;
  if (youtubeId || videoUrl || sourceType === "youtube") return "video";
  if (images.length && !url && !body) return "photo";
  if (!url && images.length) return "photo";
  if (!url && manual) return "text";
  if (sourceType === "linkedin" || sourceType === "reddit") return "post";
  return "article";
}

function defaultTag(sourceType, manual, kind) {
  if (sourceType === "linkedin") return "LinkedIn";
  if (sourceType === "reddit") return "Reddit";
  if (sourceType === "news") return "News";
  if (kind === "photo" && manual) return "Photo";
  if (kind === "video" && manual) return "Video";
  if (manual) return "Saved";
  return undefined;
}

function sortFeed(items) {
  return items.sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const ta = a.published_at || a.added_at || "";
    const tb = b.published_at || b.added_at || "";
    return ta < tb ? 1 : ta > tb ? -1 : 0;
  });
}

/** Keeps every pinned, manual, and edited item, fills the rest up to MAX_ITEMS. */
function capItems(items) {
  const sorted = sortFeed([...items]);
  const keep = sorted.filter((i) => i.manual || i.pinned || i.edited);
  const rest = sorted.filter((i) => !i.manual && !i.pinned && !i.edited);
  const room = Math.max(MAX_ITEMS - keep.length, 0);
  return sortFeed([...keep, ...rest.slice(0, room)]);
}

async function cleanItem(raw, { allowEmptyUrl = false } = {}) {
  if (!raw || typeof raw !== "object") return null;

  const hasRawUrl = typeof raw.url === "string" && raw.url.trim().length > 0;
  let canon = "";
  if (hasRawUrl) {
    const parsed = safeUrl(raw.url);
    if (!parsed) return null;
    canon = canonicalize(parsed.href);
  } else if (!allowEmptyUrl) {
    return null;
  }

  const body = multilineText(raw.body, 2000);
  const summary = text(raw.summary, 300);
  const title = text(raw.title, 300) || (allowEmptyUrl && body ? text(body, 90) : "");
  if (!title) return null;

  let id = "";
  if (canon) {
    id = (await sha256Hex(canon)).slice(0, 16);
  } else if (typeof raw.id === "string" && ID_RE.test(raw.id)) {
    id = raw.id;
  } else {
    id = (await sha256Hex(`local:${crypto.randomUUID()}:${Date.now()}`)).slice(0, 16);
  }

  const images = cleanImages(raw.images, raw.thumbnail);
  const thumbnail = images[0];

  let youtubeId;
  if (typeof raw.youtube_id === "string") {
    if (YT_ID_RE.test(raw.youtube_id)) youtubeId = raw.youtube_id;
  } else if (canon) {
    youtubeId = extractYouTubeId(canon);
  }

  const videoUrl = safeHttpsUrl(raw.video_url, 1000) || undefined;
  const score = Number.isFinite(raw.score) ? Math.min(10, Math.max(0, Math.round(raw.score))) : null;
  const sourceType = inferSourceType(raw.source_type, canon, text(raw.source_id, 40), raw.tag);
  const manual = raw.manual === true;
  const kind = inferKind(raw.kind, { url: canon, youtubeId, videoUrl, images, sourceType, body, manual });
  const tag = TAGS.includes(raw.tag) ? raw.tag : undefined;

  const item = {
    id,
    url: canon,
    title,
    summary,
    source: text(raw.source, 80) || (canon ? new URL(canon).hostname : "Personal"),
    source_id: text(raw.source_id, 40) || (manual ? "manual" : "unknown"),
    source_type: sourceType,
    kind,
    category: CATEGORIES.includes(raw.category) ? raw.category : kind === "video" ? "Video" : "Tech",
    published_at: isoOrNull(raw.published_at),
    added_at: isoOrNull(raw.added_at) || new Date().toISOString(),
    score,
  };
  if (body) item.body = body;
  if (tag) item.tag = tag;
  if (thumbnail) item.thumbnail = thumbnail;
  if (images.length > 1 || (kind === "photo" && images.length)) item.images = images;
  if (youtubeId) item.youtube_id = youtubeId;
  if (videoUrl) item.video_url = videoUrl;
  if (manual) {
    item.manual = true;
    item.note = text(raw.note, 300);
  } else if (raw.note) {
    item.note = text(raw.note, 300);
  }
  if (raw.pinned === true) item.pinned = true;
  if (raw.edited === true) item.edited = true;
  return item;
}

function cleanMetadata(raw, extraDeleted = []) {
  const meta = raw && typeof raw === "object" ? raw : {};
  const sources = {};
  if (meta.sources && typeof meta.sources === "object") {
    for (const [id, s] of Object.entries(meta.sources).slice(0, MAX_SOURCES)) {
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
    ? meta.seen.filter((x) => typeof x === "string" && ID_RE.test(x)).slice(-MAX_SEEN)
    : [];
  const delSet = new Set(
    [
      ...(Array.isArray(meta.deleted) ? meta.deleted : []),
      ...extraDeleted,
    ].filter((x) => typeof x === "string" && ID_RE.test(x)),
  );
  const deleted = [...delSet].slice(-MAX_DELETED);
  return {
    sources,
    seen,
    deleted,
    last_run: meta.last_run && typeof meta.last_run === "object" ? meta.last_run : null,
  };
}

function cleanKeywordList(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  const out = [];
  for (const entry of list) {
    const k = text(String(entry || ""), 40).toLowerCase();
    if (k && !out.includes(k) && out.length < MAX_KEYWORDS) out.push(k);
  }
  return out;
}

function cleanSource(raw, idx) {
  if (!raw || typeof raw !== "object") return null;
  const type = ["rss", "reddit", "youtube", "news", "linkedin"].includes(raw.type) ? raw.type : "";
  const name = text(raw.name, 80);
  if (!type || !name) return null;
  const rawId = text(raw.id, 40).toLowerCase().replace(/[^a-z0-9_-]/g, "-") || `${type}-${idx + 1}`;
  const category = CATEGORIES.includes(raw.category) ? raw.category : type === "youtube" ? "Video" : "Tech";
  const src = { id: rawId, name, type, category, enabled: raw.enabled !== false };
  if (SOURCE_TYPES.includes(raw.source_type)) src.source_type = raw.source_type;
  if (type === "reddit") {
    const sub = text(raw.subreddit, 40).replace(/^r\//i, "").replace(/[^A-Za-z0-9_]/g, "");
    if (!sub) return null;
    src.subreddit = sub;
  } else if (type === "youtube") {
    const cid = text(raw.channel_id, 30);
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(cid)) return null;
    src.channel_id = cid;
  } else {
    const u = safeHttpsUrl(raw.url, 500);
    if (!u) return null;
    src.url = u;
  }
  return src;
}

function cleanPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const sources = [];
  const seenIds = new Set();
  if (Array.isArray(src.sources)) {
    src.sources.slice(0, MAX_SOURCES).forEach((s, idx) => {
      const clean = cleanSource(s, idx);
      if (clean && !seenIds.has(clean.id)) {
        seenIds.add(clean.id);
        sources.push(clean);
      }
    });
  }
  return {
    brand: text(src.brand, 40) || "Quiet Internet",
    include_keywords: cleanKeywordList(src.include_keywords),
    mute_keywords: cleanKeywordList(src.mute_keywords),
    taste_note: multilineText(src.taste_note, 1000),
    sources,
    updated_at: new Date().toISOString(),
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

// ---------- HS256 JWT auth (Web Crypto, zero dependencies) ----------

function b64urlEncode(bytes) {
  let bin = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
  const norm = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function signJwt(env) {
  const secret = env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not configured");
  const nowS = Math.floor(Date.now() / 1000);
  const exp = nowS + JWT_TTL_S;
  const header = b64urlEncode(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64urlEncode(encoder.encode(JSON.stringify({
    sub: "owner",
    iat: nowS,
    exp,
    jti: crypto.randomUUID(),
  })));
  const data = `${header}.${payload}`;
  const key = await hmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
  return { token: `${data}.${b64urlEncode(sig)}`, expires_at: new Date(exp * 1000).toISOString() };
}

async function verifyJwtToken(token, env) {
  if (!env.JWT_SECRET || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const [h, p, s] = parts;
    const key = await hmacKey(env.JWT_SECRET);
    const expected = b64urlEncode(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${h}.${p}`))));
    if (!safeEqual(s, expected)) return false;
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    if (header.alg !== "HS256") return false;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
    const nowS = Math.floor(Date.now() / 1000);
    if (payload.sub !== "owner" || typeof payload.exp !== "number" || payload.exp <= nowS) return false;
    return true;
  } catch {
    return false;
  }
}

async function checkWriteAuth(request, env) {
  const token = bearerToken(request);
  if (!token) {
    if (!env.DROP_SECRET && !env.JWT_SECRET) return json({ error: "Auth is not configured" }, 500);
    return json({ error: "Unauthorized" }, 401);
  }
  if (env.DROP_SECRET && safeEqual(token, env.DROP_SECRET)) return null;
  if (await verifyJwtToken(token, env)) return null;
  return json({ error: "Unauthorized" }, 401);
}

async function checkReadAuth(request, env) {
  if (!env.APP_PIN) return null; // Open read mode when APP_PIN is not configured.
  const token = bearerToken(request);
  if (!token) return json({ error: "Authentication required", auth_required: true }, 401);
  if (env.SYNC_SECRET && safeEqual(token, env.SYNC_SECRET)) return null;
  if (env.DROP_SECRET && safeEqual(token, env.DROP_SECRET)) return null;
  if (await verifyJwtToken(token, env)) return null;
  return json({ error: "Session expired or invalid", auth_required: true }, 401);
}

async function loadAuthLock(env) {
  const raw = await env.FEED_KV.get(AUTH_LOCK_KEY);
  if (!raw) return { fails: 0, locked_until: 0 };
  try {
    const p = JSON.parse(raw);
    return { fails: Number(p.fails) || 0, locked_until: Number(p.locked_until) || 0 };
  } catch {
    return { fails: 0, locked_until: 0 };
  }
}

async function handleAuthStatus(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405, { allow: "GET" });
  const required = Boolean(env.APP_PIN);
  if (!required) return json({ required: false, authenticated: true });
  const denied = await checkReadAuth(request, env);
  return json({ required: true, authenticated: denied === null });
}

async function handleLogin(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  if (!env.APP_PIN || !env.JWT_SECRET) return json({ error: "PIN/JWT auth is not configured" }, 500);

  const now = Date.now();
  const lock = await loadAuthLock(env);
  if (lock.locked_until > now) {
    const retryAfter = Math.ceil((lock.locked_until - now) / 1000);
    return json(
      { error: `Too many wrong attempts. Try again in ${Math.ceil(retryAfter / 60)} min.`, retry_after_s: retryAfter },
      429,
      { "retry-after": String(retryAfter) },
    );
  }

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const pin = String((parsed.value && parsed.value.pin) || "").trim();
  if (!pin || !safeEqual(pin, String(env.APP_PIN).trim())) {
    const nextFails = lock.fails + 1;
    if (nextFails >= MAX_LOGIN_FAILS) {
      await env.FEED_KV.put(AUTH_LOCK_KEY, JSON.stringify({ fails: 0, locked_until: now + LOGIN_LOCK_MS }));
      return json(
        { error: "Too many wrong attempts. Locked for 15 minutes.", retry_after_s: Math.ceil(LOGIN_LOCK_MS / 1000) },
        429,
        { "retry-after": String(Math.ceil(LOGIN_LOCK_MS / 1000)) },
      );
    }
    await env.FEED_KV.put(AUTH_LOCK_KEY, JSON.stringify({ fails: nextFails, locked_until: 0 }));
    return json({ error: `Wrong PIN. ${MAX_LOGIN_FAILS - nextFails} attempts left.` }, 401);
  }

  if (lock.fails > 0 || lock.locked_until > 0) {
    await env.FEED_KV.put(AUTH_LOCK_KEY, JSON.stringify({ fails: 0, locked_until: 0 }));
  }
  const { token, expires_at } = await signJwt(env);
  return json({ ok: true, token, expires_at });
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

async function loadPrefs(env) {
  const stored = await env.FEED_KV.get(PREFS_KEY);
  if (!stored) return defaultPrefs();
  try {
    const parsed = JSON.parse(stored);
    if (parsed && typeof parsed === "object") return { ...defaultPrefs(), ...parsed };
  } catch {
    /* fall through */
  }
  return defaultPrefs();
}

// ---------- route handlers ----------

async function handleFeed(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405, { allow: "GET, HEAD" });
  }
  const denied = await checkReadAuth(request, env);
  if (denied) return denied;
  const [loaded, prefs] = await Promise.all([loadFeedText(env), loadPrefs(env)]);
  const feed = loaded ? loaded.feed : starterFeed();
  const payload = { ...feed, prefs };
  const etag = `"${feed.updated_at}-${feed.items.length}-${prefs.updated_at}"`;
  const headers = {
    "content-type": JSON_TYPE,
    "cache-control": env.APP_PIN ? "private, max-age=0, must-revalidate" : "public, max-age=60",
    etag,
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : JSON.stringify(payload), { status: 200, headers });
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

  // Preserve user-owned state (manual posts, edited items, pins, deletions) across syncs.
  const loaded = await loadFeedText(env);
  const live = loaded ? loaded.feed : starterFeed();
  const liveDeleted = Array.isArray(live.metadata?.deleted) ? live.metadata.deleted : [];
  const deletedSet = new Set(liveDeleted);
  const protectedItems = new Map();
  for (const existing of live.items) {
    if (existing && existing.id && (existing.manual || existing.edited || existing.pinned)) {
      protectedItems.set(existing.id, existing);
    }
  }

  const seenIds = new Set();
  const items = [];
  for (const protectedItem of protectedItems.values()) {
    seenIds.add(protectedItem.id);
    items.push(protectedItem);
  }
  for (const raw of body.items.slice(0, 300)) {
    const allowEmpty = Boolean(raw && raw.manual === true);
    const item = await cleanItem(raw, { allowEmptyUrl: allowEmpty });
    if (item && !seenIds.has(item.id) && !deletedSet.has(item.id)) {
      seenIds.add(item.id);
      items.push(item);
    }
  }

  const feed = {
    schema: SCHEMA,
    updated_at: new Date().toISOString(),
    metadata: cleanMetadata(body.metadata, liveDeleted),
    items: capItems(items),
  };
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, items: feed.items.length, updated_at: feed.updated_at });
}

async function handleDrop(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  const denied = await checkWriteAuth(request, env);
  if (denied) return denied;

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

  const sourceType = inferSourceType(body.source_type, canon, "manual", body.tag);
  const youtubeId = extractYouTubeId(canon);
  const images = cleanImages(body.images, body.thumbnail);
  const videoUrl = safeHttpsUrl(body.video_url, 1000) || undefined;
  const category = CATEGORIES.includes(body.category) ? body.category : youtubeId ? "Video" : "Tech";
  const note = text(body.note, 300);
  const bodyText = multilineText(body.body, 2000);
  const kind = inferKind(body.kind, {
    url: canon,
    youtubeId,
    videoUrl,
    images,
    sourceType,
    body: bodyText,
    manual: true,
  });

  const item = {
    id,
    url: canon,
    title: text(body.title, 300) || `Saved from ${host}`,
    summary: note || (bodyText ? text(bodyText, 220) : ""),
    source: text(body.source, 80) || host,
    source_id: "manual",
    source_type: sourceType,
    kind,
    category,
    tag: TAGS.includes(body.tag) ? body.tag : defaultTag(sourceType, true, kind),
    published_at: now,
    added_at: now,
    score: null,
    manual: true,
    note,
  };
  if (bodyText) item.body = bodyText;
  if (images.length) item.thumbnail = images[0];
  if (images.length > 1 || (kind === "photo" && images.length)) item.images = images;
  if (youtubeId) item.youtube_id = youtubeId;
  if (videoUrl) item.video_url = videoUrl;
  if (body.pinned === true) item.pinned = true;

  // Un-delete if user explicitly re-saves a previously deleted link.
  if (Array.isArray(feed.metadata?.deleted)) {
    feed.metadata.deleted = feed.metadata.deleted.filter((x) => x !== id);
  }
  feed.items = capItems([item, ...feed.items]);
  feed.updated_at = now;
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, id, item });
}

async function handlePost(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  const denied = await checkWriteAuth(request, env);
  if (denied) return denied;

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const raw = parsed.value || {};
  const hasUrl = typeof raw.url === "string" && raw.url.trim().length > 0;
  if (hasUrl && !safeUrl(raw.url)) {
    return json({ error: "Enter a valid http(s) link or leave URL blank" }, 400);
  }

  const now = new Date().toISOString();
  const bodyText = multilineText(raw.body, 2000);
  const images = cleanImages(raw.images, raw.thumbnail);
  const videoUrl = safeHttpsUrl(raw.video_url, 1000) || undefined;
  const title = text(raw.title, 300) || (bodyText ? text(bodyText, 90) : images.length ? "Photo post" : videoUrl ? "Video post" : "");
  if (!title && !hasUrl) {
    return json({ error: "Add a title, post text, photo, video, or link" }, 400);
  }

  const candidate = {
    ...raw,
    title: title || undefined,
    body: bodyText || undefined,
    summary: text(raw.summary, 300) || text(raw.note, 300) || (bodyText ? text(bodyText, 220) : ""),
    images,
    video_url: videoUrl,
    source: text(raw.source, 80) || (hasUrl ? undefined : "Personal"),
    source_id: "manual",
    source_type: raw.source_type || (hasUrl ? undefined : "manual"),
    tag: TAGS.includes(raw.tag) ? raw.tag : hasUrl ? undefined : "Personal",
    published_at: now,
    added_at: now,
    manual: true,
    note: text(raw.note, 300),
    pinned: raw.pinned === true,
  };
  const item = await cleanItem(candidate, { allowEmptyUrl: true });
  if (!item) return json({ error: "Could not create post" }, 400);
  if (!item.tag) item.tag = defaultTag(item.source_type, true, item.kind) || "Personal";

  const loaded = await loadFeedText(env);
  const feed = loaded ? loaded.feed : starterFeed();
  if (feed.items.some((i) => i.id === item.id)) {
    return json({ ok: true, duplicate: true, id: item.id });
  }
  if (Array.isArray(feed.metadata?.deleted)) {
    feed.metadata.deleted = feed.metadata.deleted.filter((x) => x !== item.id);
  }
  feed.items = capItems([item, ...feed.items]);
  feed.updated_at = now;
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, id: item.id, item });
}

async function handleItem(request, env, id) {
  if (!ID_RE.test(id)) return json({ error: "Invalid item id" }, 400);
  if (!["PATCH", "POST", "DELETE"].includes(request.method)) {
    return json({ error: "Method not allowed" }, 405, { allow: "PATCH, POST, DELETE" });
  }
  const denied = await checkWriteAuth(request, env);
  if (denied) return denied;

  const loaded = await loadFeedText(env);
  if (!loaded) return json({ error: "Item not found" }, 404);
  const feed = loaded.feed;
  const idx = feed.items.findIndex((i) => i.id === id);
  if (idx === -1) return json({ error: "Item not found" }, 404);

  const now = new Date().toISOString();

  if (request.method === "DELETE") {
    feed.items.splice(idx, 1);
    feed.metadata = cleanMetadata(feed.metadata, [id]);
    feed.updated_at = now;
    await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
    return json({ ok: true, deleted: id });
  }

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const patch = parsed.value || {};
  const current = feed.items[idx];

  // Validate optional updated URL (empty string clears URL only for manual/text posts).
  let nextUrl = current.url || "";
  if (Object.prototype.hasOwnProperty.call(patch, "url")) {
    const rawUrl = typeof patch.url === "string" ? patch.url.trim() : "";
    if (!rawUrl) nextUrl = "";
    else {
      const parsedUrl = safeUrl(rawUrl);
      if (!parsedUrl) return json({ error: "Enter a valid http(s) link" }, 400);
      nextUrl = canonicalize(parsedUrl.href);
    }
  }

  const nextTitle = Object.prototype.hasOwnProperty.call(patch, "title")
    ? text(patch.title, 300)
    : current.title;
  if (!nextTitle) return json({ error: "Title cannot be empty" }, 400);

  const nextBody = Object.prototype.hasOwnProperty.call(patch, "body")
    ? multilineText(patch.body, 2000)
    : current.body || "";
  const nextSummary = Object.prototype.hasOwnProperty.call(patch, "summary")
    ? text(patch.summary, 300)
    : current.summary || "";
  const nextNote = Object.prototype.hasOwnProperty.call(patch, "note")
    ? text(patch.note, 300)
    : current.note || "";
  const nextImages =
    Object.prototype.hasOwnProperty.call(patch, "images") || Object.prototype.hasOwnProperty.call(patch, "thumbnail")
      ? cleanImages(patch.images, patch.thumbnail)
      : cleanImages(current.images, current.thumbnail);
  const nextVideoUrl = Object.prototype.hasOwnProperty.call(patch, "video_url")
    ? safeHttpsUrl(patch.video_url, 1000) || undefined
    : current.video_url;
  const nextYt = Object.prototype.hasOwnProperty.call(patch, "video_url") && patch.video_url
    ? extractYouTubeId(patch.video_url) || (nextUrl ? extractYouTubeId(nextUrl) : undefined)
    : Object.prototype.hasOwnProperty.call(patch, "url") && nextUrl
      ? extractYouTubeId(nextUrl)
      : current.youtube_id;

  const updated = {
    ...current,
    id: current.id, // keep stable id across edits so read/pin references remain valid
    url: nextUrl,
    title: nextTitle,
    summary: nextSummary,
    source: Object.prototype.hasOwnProperty.call(patch, "source") ? text(patch.source, 80) || current.source : current.source,
    source_type: Object.prototype.hasOwnProperty.call(patch, "source_type") && SOURCE_TYPES.includes(patch.source_type)
      ? patch.source_type
      : inferSourceType(current.source_type, nextUrl, current.source_id, patch.tag || current.tag),
    category: Object.prototype.hasOwnProperty.call(patch, "category") && CATEGORIES.includes(patch.category)
      ? patch.category
      : current.category,
    note: nextNote,
    edited: true,
    pinned: Object.prototype.hasOwnProperty.call(patch, "pinned") ? Boolean(patch.pinned) : Boolean(current.pinned),
  };

  if (nextBody) updated.body = nextBody;
  else delete updated.body;

  if (Object.prototype.hasOwnProperty.call(patch, "tag")) {
    if (TAGS.includes(patch.tag)) updated.tag = patch.tag;
    else if (!patch.tag) delete updated.tag;
  }

  if (nextImages.length) {
    updated.thumbnail = nextImages[0];
    if (nextImages.length > 1 || patch.kind === "photo" || current.kind === "photo") updated.images = nextImages;
    else delete updated.images;
  } else {
    delete updated.thumbnail;
    delete updated.images;
  }

  if (nextYt && YT_ID_RE.test(nextYt)) updated.youtube_id = nextYt;
  else delete updated.youtube_id;

  if (nextVideoUrl && !extractYouTubeId(nextVideoUrl)) updated.video_url = nextVideoUrl;
  else if (!Object.prototype.hasOwnProperty.call(patch, "video_url") && nextVideoUrl) updated.video_url = nextVideoUrl;
  else delete updated.video_url;

  updated.kind = Object.prototype.hasOwnProperty.call(patch, "kind") && KINDS.includes(patch.kind)
    ? patch.kind
    : inferKind(undefined, {
        url: nextUrl,
        youtubeId: updated.youtube_id,
        videoUrl: updated.video_url,
        images: nextImages,
        sourceType: updated.source_type,
        body: nextBody,
        manual: Boolean(updated.manual),
      });

  feed.items[idx] = updated;
  feed.items = capItems(feed.items);
  feed.updated_at = now;
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, id: updated.id, item: updated });
}

async function handlePrefs(request, env) {
  if (request.method === "GET" || request.method === "HEAD") {
    const readDenied = await checkReadAuth(request, env);
    if (readDenied) return readDenied;
    const prefs = await loadPrefs(env);
    return new Response(request.method === "HEAD" ? null : JSON.stringify(prefs), {
      status: 200,
      headers: { "content-type": JSON_TYPE, "cache-control": env.APP_PIN ? "private, max-age=0" : "public, max-age=30" },
    });
  }
  if (request.method !== "PUT" && request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, { allow: "GET, HEAD, PUT, POST" });
  }
  const denied = await checkWriteAuth(request, env);
  if (denied) return denied;

  const parsed = await readJson(request);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const current = await loadPrefs(env);
  const merged = cleanPrefs({ ...current, ...(parsed.value || {}) });
  await env.FEED_KV.put(PREFS_KEY, JSON.stringify(merged));
  return json({ ok: true, prefs: merged });
}

// ---------- lightweight zero-token RSS/Atom/YouTube delta refresh ----------

function decodeEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    });
}

function stripTags(raw, max = 260) {
  return text(decodeEntities(raw).replace(/<[^>]+>/g, " "), max);
}

function xmlTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = re.exec(block);
  return m ? m[1] : "";
}

function xmlAttr(block, tag, attr) {
  const re = new RegExp(`<${tag}[^>]*\\b${attr}=["']([^"']+)["'][^>]*>`, "i");
  const m = re.exec(block);
  return m ? decodeEntities(m[1]) : "";
}

function parseFeedXml(xml, source) {
  const items = [];
  const blocks = xml.match(/<(?:item|entry)(?:\s[^>]*)?>[\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const blk of blocks.slice(0, 8)) {
    const rawTitle = stripTags(xmlTag(blk, "title"), 220);
    let link = stripTags(xmlTag(blk, "link"), 1000);
    if (!link) link = xmlAttr(blk, "link", "href");
    const vid = text(xmlTag(blk, "yt:videoId"), 20);
    if (!link && vid && YT_ID_RE.test(vid)) link = `https://www.youtube.com/watch?v=${vid}`;
    if (!rawTitle || !link) continue;
    const rawDate = stripTags(xmlTag(blk, "pubDate") || xmlTag(blk, "published") || xmlTag(blk, "updated"), 80);
    const rawDesc = xmlTag(blk, "description") || xmlTag(blk, "summary") || xmlTag(blk, "media:description");
    const summary = stripTags(rawDesc, 220);
    const thumb = xmlAttr(blk, "media:thumbnail", "url") || xmlAttr(blk, "media:content", "url") || (vid && YT_ID_RE.test(vid) ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : "");
    const stype = source.source_type || source.type || "rss";
    items.push({
      url: link,
      title: rawTitle,
      summary,
      source: source.name,
      source_id: source.id,
      source_type: SOURCE_TYPES.includes(stype) ? stype : "rss",
      category: CATEGORIES.includes(source.category) ? source.category : stype === "youtube" ? "Video" : "Tech",
      published_at: isoOrNull(rawDate),
      added_at: new Date().toISOString(),
      thumbnail: safeHttpsUrl(thumb, 500) || undefined,
      youtube_id: vid && YT_ID_RE.test(vid) ? vid : undefined,
      tag: stype === "news" ? "News" : stype === "reddit" ? "Reddit" : stype === "linkedin" ? "LinkedIn" : undefined,
      score: null,
    });
  }
  return items;
}

function sourceFeedUrl(src) {
  if (!src || src.enabled === false) return null;
  if (src.type === "youtube" && /^UC[A-Za-z0-9_-]{22}$/.test(src.channel_id || "")) {
    return `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${src.channel_id.slice(2)}`;
  }
  if (src.type === "reddit" && src.subreddit) {
    const sub = String(src.subreddit).replace(/^r\//i, "").replace(/[^A-Za-z0-9_]/g, "");
    return sub ? `https://www.reddit.com/r/${sub}/.rss` : null;
  }
  return safeHttpsUrl(src.url, 500);
}

function matchesMute(item, mutes) {
  if (!mutes.length) return false;
  const hay = `${item.title || ""} ${item.summary || ""} ${item.source || ""}`.toLowerCase();
  return mutes.some((w) => w && hay.includes(w));
}

async function handleRefresh(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
  const denied = await checkWriteAuth(request, env);
  if (denied) return denied;

  const [loaded, prefs] = await Promise.all([loadFeedText(env), loadPrefs(env)]);
  const feed = loaded ? loaded.feed : starterFeed();
  const meta = feed.metadata && typeof feed.metadata === "object" ? feed.metadata : {};
  const lastMs = meta.last_refresh_at ? Date.parse(meta.last_refresh_at) : 0;
  const nowMs = Date.now();
  const elapsed = nowMs - (Number.isNaN(lastMs) ? 0 : lastMs);
  if (elapsed >= 0 && elapsed < REFRESH_COOLDOWN_MS) {
    return json({
      ok: true,
      throttled: true,
      added: 0,
      tokens_used: 0,
      retry_after_s: Math.ceil((REFRESH_COOLDOWN_MS - elapsed) / 1000),
      updated_at: feed.updated_at,
    });
  }

  const enabled = (Array.isArray(prefs.sources) ? prefs.sources : [])
    .filter((s) => s && s.enabled !== false && sourceFeedUrl(s))
    .slice(0, MAX_REFRESH_SOURCES);
  if (!enabled.length) {
    return json({ ok: true, added: 0, tokens_used: 0, message: "No sources configured yet. Add sources in Settings." });
  }

  const existingIds = new Set(feed.items.map((i) => i.id));
  const seenSet = new Set(Array.isArray(meta.seen) ? meta.seen : []);
  const deletedSet = new Set(Array.isArray(meta.deleted) ? meta.deleted : []);
  const mutes = Array.isArray(prefs.mute_keywords) ? prefs.mute_keywords.map((k) => String(k).toLowerCase()) : [];

  const nowIso = new Date(nowMs).toISOString();
  const health = { ...(meta.sources && typeof meta.sources === "object" ? meta.sources : {}) };

  const results = await Promise.allSettled(
    enabled.map(async (src) => {
      const target = sourceFeedUrl(src);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      try {
        const res = await fetch(target, {
          headers: { "user-agent": REFRESH_UA, accept: "application/rss+xml, application/atom+xml, text/xml, */*" },
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        if (xml.length > 600 * 1024) throw new Error("Feed too large");
        const parsed = parseFeedXml(xml, src);
        if (!parsed.length) throw new Error("no items");
        return { src, parsed };
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  const newlyAdded = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const src = enabled[i];
    if (r.status === "rejected") {
      const carried = feed.items.filter((x) => x.source_id === src.id).length;
      health[src.id] = {
        name: src.name,
        status: "degraded",
        reason: `${String(r.reason?.message || r.reason || "fetch failed").slice(0, 80)}; kept ${carried} earlier items`,
        updated_at: nowIso,
        items: carried,
      };
      continue;
    }
    const { parsed } = r.value;
    health[src.id] = { name: src.name, status: "ok", reason: "", updated_at: nowIso, items: parsed.length };
    let perSrc = 0;
    for (const raw of parsed) {
      if (newlyAdded.length >= MAX_REFRESH_ADD || perSrc >= MAX_REFRESH_PER_SOURCE) break;
      if (matchesMute(raw, mutes)) continue;
      const clean = await cleanItem(raw);
      if (!clean) continue;
      if (existingIds.has(clean.id) || seenSet.has(clean.id) || deletedSet.has(clean.id)) continue;
      existingIds.add(clean.id);
      seenSet.add(clean.id);
      newlyAdded.push(clean);
      perSrc += 1;
    }
  }

  // Save KV write when nothing new arrived (keeps zero wasted writes).
  if (!newlyAdded.length) {
    return json({ ok: true, added: 0, checked: enabled.length, tokens_used: 0, updated_at: feed.updated_at });
  }

  feed.items = capItems([...newlyAdded, ...feed.items]);
  feed.metadata = {
    ...cleanMetadata({ ...meta, sources: health, seen: [...seenSet] }, [...deletedSet]),
    last_refresh_at: nowIso,
  };
  feed.updated_at = nowIso;
  await env.FEED_KV.put(FEED_KEY, JSON.stringify(feed));
  return json({ ok: true, added: newlyAdded.length, checked: enabled.length, tokens_used: 0, updated_at: nowIso });
}

// ---------- entry point ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    try {
      if (url.pathname === "/api/auth/status") return await handleAuthStatus(request, env);
      if (url.pathname === "/api/login") return await handleLogin(request, env);
      if (url.pathname === "/api/feed") return await handleFeed(request, env);
      if (url.pathname === "/api/sync") return await handleSync(request, env);
      if (url.pathname === "/api/drop") return await handleDrop(request, env);
      if (url.pathname === "/api/post") return await handlePost(request, env);
      if (url.pathname === "/api/refresh") return await handleRefresh(request, env);
      if (url.pathname === "/api/prefs") return await handlePrefs(request, env);
      const itemMatch = /^\/api\/item\/([^/]+)$/.exec(url.pathname);
      if (itemMatch) return await handleItem(request, env, itemMatch[1]);
      return json({ error: "Not found" }, 404);
    } catch (err) {
      console.error("worker error", err && err.message);
      return json({ error: "Internal error" }, 500);
    }
  },
};
