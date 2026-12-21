// Worker API tests. Runs the real worker module against an in-memory KV.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import worker from "../worker/index.js";

const fixtures = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/canonical.json", import.meta.url)), "utf8"),
);
const BASE = "https://quiet.test";
const SYNC = "sync-secret-123";
const DROP = "drop-secret-456";

function makeEnv(overrides = {}) {
  const store = new Map();
  return {
    store,
    env: {
      FEED_KV: {
        get: async (k) => (store.has(k) ? store.get(k) : null),
        put: async (k, v) => void store.set(k, v),
      },
      SYNC_SECRET: SYNC,
      DROP_SECRET: DROP,
      ASSETS: { fetch: async () => new Response("asset-body") },
      ...overrides,
    },
  };
}

function req(path, { method = "GET", token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h["content-type"] = "application/json";
  return new Request(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

function syncItems(n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push({
      url: `https://example.org/post-${i}?utm_source=x`,
      title: `Title ${i}`,
      summary: "Summary",
      source: "Test",
      source_id: "t",
      category: i % 2 ? "AI" : "Bogus",
      published_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
      score: 8,
    });
  }
  return items;
}

test("empty KV serves a valid starter feed with cache headers", async () => {
  const { env } = makeEnv();
  const res = await worker.fetch(req("/api/feed"), env);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body.items, []);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.ok(res.headers.get("etag"));
});

test("ETag round-trip returns 304", async () => {
  const { env } = makeEnv();
  const first = await worker.fetch(req("/api/feed"), env);
  const res = await worker.fetch(req("/api/feed", { headers: { "if-none-match": first.headers.get("etag") } }), env);
  assert.equal(res.status, 304);
});

test("sync rejects missing, wrong and unconfigured secrets", async () => {
  const { env } = makeEnv();
  const body = { items: [] };
  assert.equal((await worker.fetch(req("/api/sync", { method: "POST", body }), env)).status, 401);
  assert.equal((await worker.fetch(req("/api/sync", { method: "POST", token: "nope", body }), env)).status, 401);
  const unset = makeEnv({ SYNC_SECRET: undefined }).env;
  assert.equal((await worker.fetch(req("/api/sync", { method: "POST", token: "x", body }), unset)).status, 500);
});

test("sync validates JSON shape", async () => {
  const { env } = makeEnv();
  const bad = await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: "not json" }), env);
  assert.equal(bad.status, 400);
  const noItems = await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: { foo: 1 } }), env);
  assert.equal(noItems.status, 400);
});

test("sync sanitises, canonicalises and caps to 60 newest items", async () => {
  const { env } = makeEnv();
  const items = syncItems(70);
  items.push({ url: "javascript:alert(1)", title: "xss" });
  items.push({ url: "https://ok.org/x", title: "" });
  items.push({
    url: "https://ok.org/y",
    title: "<img src=x onerror=1>",
    thumbnail: "http://insecure/x.png",
    youtube_id: "bad",
  });
  const payload = {
    items,
    metadata: {
      sources: {
        t: { name: "Test", status: "degraded", reason: "HTTP 429", updated_at: new Date().toISOString(), items: 3 },
      },
      seen: ["c82600f732e98fa9", "not-hex"],
    },
  };
  const sync = await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: payload }), env);
  const result = await sync.json();
  assert.equal(sync.status, 200);
  assert.equal(result.items, 60);

  const feed = await (await worker.fetch(req("/api/feed"), env)).json();
  assert.equal(feed.items.length, 60);
  // Items without a publish date sort by added_at (now), so compare among dated items.
  assert.equal(feed.items.filter((i) => i.published_at)[0].title, "Title 69");
  assert.equal(feed.items.find((i) => i.title === "Title 68").category, "Tech");
  assert.ok(!feed.items.some((i) => i.url.startsWith("javascript")));
  assert.ok(!feed.items.some((i) => i.thumbnail), "http thumbnails must be dropped");
  assert.ok(!feed.items.some((i) => i.youtube_id), "invalid youtube ids must be dropped");
  assert.ok(feed.items.every((i) => !i.url.includes("utm_")));
  assert.equal(feed.metadata.sources.t.status, "degraded");
  assert.deepEqual(feed.metadata.seen, ["c82600f732e98fa9"]);
});

test("drop requires the DROP_SECRET and a valid http(s) URL", async () => {
  const { env } = makeEnv();
  const wrong = await worker.fetch(req("/api/drop", { method: "POST", token: "nope", body: { url: "https://a.com" } }), env);
  assert.equal(wrong.status, 401);
  const sync = await worker.fetch(req("/api/drop", { method: "POST", token: SYNC, body: { url: "https://a.com" } }), env);
  assert.equal(sync.status, 401, "the sync secret must not open the drop lane");
  const bad = await worker.fetch(req("/api/drop", { method: "POST", token: DROP, body: { url: "ftp://x" } }), env);
  assert.equal(bad.status, 400);
});

test("drop saves instantly at the top, tags LinkedIn, survives the cap, and is idempotent", async () => {
  const { env } = makeEnv();
  await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: { items: syncItems(65) } }), env);

  const linkedin = fixtures[3];
  const drop = await worker.fetch(
    req("/api/drop", {
      method: "POST",
      token: DROP,
      body: { url: linkedin.input, title: "A post", note: "read later", category: "AI" },
    }),
    env,
  );
  const dropped = await drop.json();
  assert.equal(drop.status, 200);
  assert.equal(dropped.id, linkedin.id, "worker id must match the Python id for the same URL");

  const feed = await (await worker.fetch(req("/api/feed"), env)).json();
  assert.equal(feed.items[0].title, "A post");
  assert.equal(feed.items[0].tag, "LinkedIn");
  assert.equal(feed.items[0].manual, true);
  assert.equal(feed.items[0].url, linkedin.expected);
  assert.equal(feed.items.length, 60, "manual save must not push the feed over the cap");

  const again = await (await worker.fetch(req("/api/drop", { method: "POST", token: DROP, body: { url: linkedin.input } }), env)).json();
  assert.equal(again.duplicate, true);
});

test("routing: unknown api routes, wrong methods, and static assets", async () => {
  const { env } = makeEnv();
  assert.equal((await worker.fetch(req("/api/nope"), env)).status, 404);
  assert.equal((await worker.fetch(req("/api/feed", { method: "POST" }), env)).status, 405);
  assert.equal(await (await worker.fetch(req("/index.html"), env)).text(), "asset-body");
});

test("post creates URL-less text and photo posts, edit updates them, and sync preserves them", async () => {
  const { env } = makeEnv();
  // Create a personal text post with no URL
  const createRes = await worker.fetch(
    req("/api/post", {
      method: "POST",
      token: DROP,
      body: {
        title: "Morning note",
        body: "First line\n\nSecond paragraph",
        kind: "photo",
        images: ["https://images.example.org/a.jpg", "http://insecure.example.org/b.jpg"],
        category: "Deep Read",
        pinned: true,
      },
    }),
    env,
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.item.kind, "photo");
  assert.equal(created.item.images.length, 1, "insecure http image must be stripped");
  assert.equal(created.item.pinned, true);
  assert.equal(created.item.body, "First line\n\nSecond paragraph");

  // Edit the post
  const editRes = await worker.fetch(
    req(`/api/item/${created.id}`, {
      method: "PATCH",
      token: DROP,
      body: { title: "Edited morning note", note: "Keep this forever", pinned: true },
    }),
    env,
  );
  assert.equal(editRes.status, 200);
  const edited = await editRes.json();
  assert.equal(edited.item.edited, true);
  assert.equal(edited.item.title, "Edited morning note");

  // Sync should preserve edited/manual/pinned post and never overwrite it
  const syncItemsList = syncItems(5);
  const syncRes = await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: { items: syncItemsList } }), env);
  assert.equal(syncRes.status, 200);
  const feed = await (await worker.fetch(req("/api/feed"), env)).json();
  assert.equal(feed.items[0].id, created.id, "pinned post stays at top");
  assert.equal(feed.items[0].title, "Edited morning note");

  // Delete an ingested item and verify sync respects deletion
  const target = feed.items.find((i) => !i.manual);
  const delRes = await worker.fetch(req(`/api/item/${target.id}`, { method: "DELETE", token: DROP }), env);
  assert.equal(delRes.status, 200);
  await worker.fetch(req("/api/sync", { method: "POST", token: SYNC, body: { items: syncItemsList } }), env);
  const afterSync = await (await worker.fetch(req("/api/feed"), env)).json();
  assert.ok(!afterSync.items.some((i) => i.id === target.id), "deleted item must stay removed after sync");
});

test("prefs stores editable brand, keywords, and validated sources", async () => {
  const { env } = makeEnv();
  const denied = await worker.fetch(req("/api/prefs", { method: "PUT", body: { brand: "X" } }), env);
  assert.equal(denied.status, 401);

  const put = await worker.fetch(
    req("/api/prefs", {
      method: "PUT",
      token: DROP,
      body: {
        brand: "My Internet",
        include_keywords: ["AI", "design"],
        mute_keywords: "crypto, spam",
        sources: [
          { id: "r-tech", name: "r/technology", type: "reddit", subreddit: "r/technology", category: "Tech" },
          { id: "bad", name: "Bad RSS", type: "rss", url: "javascript:alert(1)", category: "Tech" },
        ],
      },
    }),
    env,
  );
  assert.equal(put.status, 200);
  const data = await put.json();
  assert.equal(data.prefs.brand, "My Internet");
  assert.deepEqual(data.prefs.mute_keywords, ["crypto", "spam"]);
  assert.equal(data.prefs.sources.length, 1);
  assert.equal(data.prefs.sources[0].subreddit, "technology");

  const feed = await (await worker.fetch(req("/api/feed"), env)).json();
  assert.equal(feed.prefs.brand, "My Internet");
});

test("refresh enforces auth, pulls only unseen RSS items with zero tokens, and throttles repeat hits", async () => {
  const { env } = makeEnv();
  assert.equal((await worker.fetch(req("/api/refresh", { method: "POST" }), env)).status, 401);

  await worker.fetch(
    req("/api/prefs", {
      method: "PUT",
      token: DROP,
      body: {
        brand: "My Personal Internet",
        mute_keywords: ["spamword"],
        sources: [{ id: "news1", name: "World News", type: "news", source_type: "news", url: "https://news.test/rss.xml", category: "World" }],
      },
    }),
    env,
  );

  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    assert.equal(url, "https://news.test/rss.xml");
    return new Response(
      `<?xml version="1.0"?><rss version="2.0"><channel>
        <item><title>Fresh breaking science update</title><link>https://news.test/a</link><description>Detailed report.</description></item>
        <item><title>Ignore this spamword item</title><link>https://news.test/b</link><description>Noise.</description></item>
      </channel></rss>`,
      { status: 200, headers: { "content-type": "application/xml" } },
    );
  };
  try {
    const first = await (await worker.fetch(req("/api/refresh", { method: "POST", token: DROP }), env)).json();
    assert.equal(first.ok, true);
    assert.equal(first.added, 1, "muted item must be skipped");
    assert.equal(first.tokens_used, 0);
    assert.equal(calls, 1);

    const second = await (await worker.fetch(req("/api/refresh", { method: "POST", token: DROP }), env)).json();
    assert.equal(second.throttled, true);
    assert.equal(second.added, 0);
    assert.equal(calls, 1, "cooldown must prevent duplicate upstream fetches");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("JWT login issues HS256 token, gates private feed, rejects tampered tokens, and locks out after 5 bad PINs", async () => {
  const { env } = makeEnv({ APP_PIN: "4821", JWT_SECRET: "super-secret-jwt-signing-key-2026" });

  // Private feed requires auth when APP_PIN is configured
  assert.equal((await worker.fetch(req("/api/feed"), env)).status, 401);
  // SYNC_SECRET can still read feed for ingest pipeline
  assert.equal((await worker.fetch(req("/api/feed", { token: SYNC }), env)).status, 200);

  // Wrong PIN decrements attempts
  const bad1 = await worker.fetch(req("/api/login", { method: "POST", body: { pin: "0000" } }), env);
  assert.equal(bad1.status, 401);

  // Valid PIN returns signed 3-part HS256 JWT and clears fail counter
  const login = await worker.fetch(req("/api/login", { method: "POST", body: { pin: "4821" } }), env);
  assert.equal(login.status, 200);
  const { token, expires_at } = await login.json();
  assert.equal(token.split(".").length, 3);
  assert.ok(Date.parse(expires_at) > Date.now());

  // JWT unlocks both reading and writing
  assert.equal((await worker.fetch(req("/api/feed", { token }), env)).status, 200);
  const status = await (await worker.fetch(req("/api/auth/status", { token }), env)).json();
  assert.deepEqual(status, { required: true, authenticated: true });
  const postRes = await worker.fetch(req("/api/post", { method: "POST", token, body: { title: "JWT protected note" } }), env);
  assert.equal(postRes.status, 200);

  // Tampered JWT signature is rejected
  const parts = token.split(".");
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}X`;
  assert.equal((await worker.fetch(req("/api/feed", { token: tampered }), env)).status, 401);

  // 5 consecutive wrong PINs trigger 429 brute-force lockout
  for (let i = 0; i < 4; i++) {
    assert.equal((await worker.fetch(req("/api/login", { method: "POST", body: { pin: "1111" } }), env)).status, 401);
  }
  const locked = await worker.fetch(req("/api/login", { method: "POST", body: { pin: "1111" } }), env);
  assert.equal(locked.status, 429);
  // Even correct PIN is blocked during lockout
  assert.equal((await worker.fetch(req("/api/login", { method: "POST", body: { pin: "4821" } }), env)).status, 429);
});
