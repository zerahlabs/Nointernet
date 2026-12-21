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
