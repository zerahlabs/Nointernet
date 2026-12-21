// DOM-level smoke tests for the PWA shell. Loads the real public/index.html and public/app.js
// into jsdom with a stubbed /api/feed, then drives the UI like a user would.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const pub = (f) => readFileSync(fileURLToPath(new URL(`../public/${f}`, import.meta.url)), "utf8");

const NOW = Date.now();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const FEED = {
  schema: 1,
  updated_at: iso(0),
  metadata: {
    sources: {
      hn: { name: "Hacker News", status: "ok", reason: "", updated_at: iso(0), items: 2 },
      "reddit-programming": {
        name: "r/programming", status: "degraded", reason: "HTTP 403; kept 1 earlier items", updated_at: iso(3600e3), items: 1,
      },
    },
    seen: [],
  },
  items: [
    {
      id: "1111111111111111", url: "https://example.com/raft", title: "Engineering deep dive on RAFT",
      summary: "A walkthrough with measured latency.", source: "Hacker News", source_id: "hn", category: "Deep Read",
      published_at: iso(2 * 3600e3), added_at: iso(2 * 3600e3), score: 8,
    },
    {
      id: "2222222222222222", url: "https://youtube.com/watch?v=dQw4w9WgXcQ", title: "A careful explainer video",
      summary: "", source: "3Blue1Brown", source_id: "yt", category: "Video", youtube_id: "dQw4w9WgXcQ",
      thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", published_at: iso(86400e3), added_at: iso(86400e3), score: 9,
    },
    {
      id: "3333333333333333", url: "https://linkedin.com/posts/abc", title: "A saved post", summary: "", source: "linkedin.com",
      source_id: "manual", category: "Tech", tag: "LinkedIn", manual: true, note: "",
      published_at: iso(60e3), added_at: iso(60e3), score: null,
    },
  ],
};

let dom;
let win;

before(async () => {
  const html = pub("index.html").replace(/<script[^>]*><\/script>/, "");
  dom = new JSDOM(html, { url: "https://quiet.test/", pretendToBeVisual: true, runScripts: "outside-only" });
  win = dom.window;
  // jsdom lacks <dialog> methods and the Share/Clipboard APIs; stub just enough.
  win.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  win.HTMLDialogElement.prototype.close = function () { this.open = false; };
  win.HTMLDialogElement.prototype.show = win.HTMLDialogElement.prototype.showModal;
  win.scrollTo = () => {};
  win.fetch = async (url) => {
    if (url === "/api/feed") return { ok: true, status: 200, json: async () => structuredClone(FEED) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  win.IntersectionObserver = undefined;
  win.eval(pub("app.js"));
  // Let load() resolve and render.
  await new Promise((r) => setTimeout(r, 30));
});

after(() => {
  dom?.window.close();
});

const $ = (sel) => win.document.querySelector(sel);
const $$ = (sel) => [...win.document.querySelectorAll(sel)];
const tick = () => new Promise((r) => setTimeout(r, 10));

test("renders every item as a card, in the order the Worker sends (already newest first)", () => {
  assert.equal($$("#feed > li.card").length, 3);
  const first = $("#feed > li.card");
  assert.equal(first.querySelector("h2 a").textContent, "Engineering deep dive on RAFT");
  assert.equal(first.querySelector("a").target, "_blank");
  assert.equal(first.querySelector("a").rel, "noopener noreferrer");
});

test("untrusted feed text is rendered as text, never as markup", async () => {
  const hostile = structuredClone(FEED);
  hostile.items.push({
    id: "9999999999999999", url: "https://evil.example/x", title: "<img src=x onerror=alert(1)>",
    summary: "<b>bold</b>", source: "<i>x</i>", source_id: "x", category: "Tech",
    published_at: iso(0), added_at: iso(0), score: 7,
  });
  win.fetch = async () => ({ ok: true, status: 200, json: async () => hostile });
  $("[data-filter=all]").click();
  // re-trigger load via the drop flow is heavy; instead reuse the public render path by reloading the script
  const w2 = new JSDOM(pub("index.html").replace(/<script[^>]*><\/script>/, ""), { url: "https://quiet.test/", runScripts: "outside-only" }).window;
  w2.HTMLDialogElement.prototype.showModal = function () {};
  w2.fetch = win.fetch;
  w2.eval(pub("app.js"));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(w2.document.querySelectorAll("img[src='x'], b, i").length, 0, "no injected elements");
  const bad = [...w2.document.querySelectorAll("h2 a")].find((a) => a.href.includes("evil.example"));
  assert.equal(bad.textContent, "<img src=x onerror=alert(1)>");
  w2.close();
});

test("category filters show only matching items", () => {
  $("[data-filter=Video]").click();
  const titles = $$("#feed h2 a").map((a) => a.textContent);
  assert.deepEqual(titles, ["A careful explainer video"]);
  assert.equal($("[data-filter=Video]").getAttribute("aria-pressed"), "true");
  assert.equal($("[data-filter=all]").getAttribute("aria-pressed"), "false");
  $("[data-filter=all]").click();
  assert.equal($$("#feed > li.card").length, 3);
});

test("Saved filter shows only manual saves", () => {
  $("[data-filter=Saved]").click();
  assert.deepEqual($$("#feed h2 a").map((a) => a.textContent), ["A saved post"]);
  $("[data-filter=all]").click();
});

test("mark read dims the card, persists to localStorage, and Unread hides it", async () => {
  const card = $("#feed > li.card[data-id='1111111111111111']");
  const readBtn = [...card.querySelectorAll("button")].find((b) => b.textContent === "Mark read");
  readBtn.click();
  await tick();
  const stored = JSON.parse(win.localStorage.getItem("qi.read"));
  assert.deepEqual(stored, ["1111111111111111"]);
  assert.ok($("#feed > li.card[data-id='1111111111111111']").classList.contains("is-read"));

  $("[data-filter=unread]").click();
  assert.ok(!$$("#feed > li.card").some((c) => c.dataset.id === "1111111111111111"), "read items hidden under Unread");
  $("[data-filter=all]").click();
});

test("YouTube video is a lite embed: no iframe until tapped", async () => {
  const card = $("#feed > li.card[data-id='2222222222222222']");
  assert.equal(card.querySelectorAll("iframe").length, 0, "no iframe before the user taps");
  const lite = card.querySelector("button.lite");
  assert.ok(lite, "lite-embed button present");
  assert.equal(lite.querySelector("img").loading, "lazy");
  lite.click();
  await tick();
  const frame = card.querySelector("iframe");
  assert.ok(frame, "iframe mounted after tap");
  assert.equal(frame.src, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0");
});

test("health dot is amber when a source is degraded and lists the reason on tap", () => {
  assert.ok($("#health-dot").classList.contains("dot-warn"));
  $("#health").click();
  const items = $$("#health-list li").map((li) => li.textContent);
  assert.ok(items.some((t) => t.includes("r/programming") && t.includes("HTTP 403")));
  assert.ok(items.some((t) => t.includes("Hacker News") && t.includes("OK")));
});

test("share falls back to clipboard when the Web Share API is absent", async () => {
  let copied = null;
  Object.defineProperty(win.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t) => { copied = t; } },
  });
  Object.defineProperty(win.navigator, "share", { configurable: true, value: undefined });
  const card = $("#feed > li.card[data-id='1111111111111111']");
  [...card.querySelectorAll("button")].find((b) => b.textContent === "Share").click();
  await tick();
  assert.equal(copied, "https://example.com/raft");
  assert.equal(win.document.getElementById("toast").textContent, "Link copied");
});

test("drop modal asks for the drop key once, then posts with a Bearer token", async () => {
  win.localStorage.removeItem("qi.dropKey");
  let posted = null;
  win.fetch = async (url, init) => {
    if (url === "/api/drop") {
      posted = { auth: init.headers.authorization, body: JSON.parse(init.body) };
      return { ok: true, status: 200, json: async () => ({ ok: true, id: "4444444444444444" }) };
    }
    return { ok: true, status: 200, json: async () => structuredClone(FEED) };
  };
  $("#drop-open").click();
  assert.ok($("#key-dialog").open, "asks for the key first");
  const keyForm = $("#key-form");
  keyForm.querySelector("input[name=key]").value = "drop-key-xyz";
  keyForm.dispatchEvent(new win.Event("submit", { cancelable: true, bubbles: true }));
  await tick();
  assert.equal(win.localStorage.getItem("qi.dropKey"), "drop-key-xyz");
  assert.ok($("#drop-dialog").open, "drop dialog opens after the key is saved");

  const form = $("#drop-form");
  form.querySelector("input[name=url]").value = "https://www.linkedin.com/posts/zzz";
  form.querySelector("input[name=note]").value = "later";
  form.dispatchEvent(new win.Event("submit", { cancelable: true, bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(posted.auth, "Bearer drop-key-xyz");
  assert.equal(posted.body.url, "https://www.linkedin.com/posts/zzz");
  assert.equal(posted.body.note, "later");
  assert.equal(posted.body.title, undefined, "empty optional fields are omitted");
});

test("drop surfaces a rejected key and clears it so the user can re-enter", async () => {
  win.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) });
  const form = $("#drop-form");
  form.querySelector("input[name=url]").value = "https://a.example/x";
  form.dispatchEvent(new win.Event("submit", { cancelable: true, bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert.match($("#drop-msg").textContent, /Drop key rejected/);
  assert.equal(win.localStorage.getItem("qi.dropKey"), null);
});

test("search filters items live and clear restores the feed", () => {
  $("#search-toggle").click();
  assert.equal($("#search-bar").hidden, false);
  const input = $("#search-input");
  input.value = "RAFT";
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  assert.deepEqual($$("#feed h2 a").map((a) => a.textContent), ["Engineering deep dive on RAFT"]);
  $("#search-clear").click();
  assert.equal($$("#feed > li.card").length, 3);
  $("#search-toggle").click();
  assert.equal($("#search-bar").hidden, true);
});

test("edit dialog sends PATCH and compose tab switches to Write post", async () => {
  win.localStorage.setItem("qi.dropKey", "drop-key-xyz");
  let patched = null;
  win.fetch = async (url, init) => {
    if (url.startsWith("/api/item/") && init.method === "PATCH") {
      patched = { url, body: JSON.parse(init.body) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => structuredClone(FEED) };
  };
  const card = $("#feed > li.card[data-id='1111111111111111']");
  [...card.querySelectorAll("button")].find((b) => b.textContent === "Edit").click();
  await tick();
  assert.ok($("#edit-dialog").open);
  const ef = $("#edit-form");
  ef.elements.title.value = "Updated RAFT guide";
  ef.dispatchEvent(new win.Event("submit", { cancelable: true, bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(patched.url, "/api/item/1111111111111111");
  assert.equal(patched.body.title, "Updated RAFT guide");

  $("#drop-open").click();
  $("#tab-post").click();
  assert.equal($("#post-form").hidden, false);
  assert.equal($("#drop-form").hidden, true);
  assert.equal($("#drop-title").textContent, "Create a post");
});
