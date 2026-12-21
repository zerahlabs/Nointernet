# Quiet Internet

A personal, read-and-share reading feed that runs for **$0/month** on:

- **Cloudflare Workers** (Static Assets + Workers KV) — serves the app and the API
- **GitHub Actions** — fetches, parses and curates every 3 hours (Python)
- **Groq** (free tier) — scores items against your taste profile
- Installs on Android as a standalone **PWA**

No frontend build step. The UI is plain HTML, CSS and ES6 JavaScript (about 23 KB including the service worker).

## How it works

```
 GitHub Actions (cron 23 */3 * * *)              Android / desktop browser
 ┌─────────────────────────────────┐            ┌───────────────────────────┐
 │ ingest/run.py                   │ GET feed   │ public/  (PWA shell)      │
 │  • RSS / Reddit / YouTube       │◄──────────┐│  • feed, filters, share   │
 │  • canonical URL dedupe         │           ││  • + Drop Link modal      │
 │  • Groq: unseen items only      │ POST sync ││  • service worker         │
 │  • keep score ≥ 6, top 60       ├──────────►│└──────────────┬────────────┘
 └─────────────────────────────────┘           │               │ POST drop / GET feed
                                    ┌──────────┴───────────────┴──────────┐
                                    │ Cloudflare Worker (worker/index.js) │
                                    │  /api/feed  /api/sync  /api/drop    │
                                    │  Workers KV: key "feed"             │
                                    └─────────────────────────────────────┘
```

- **Decoupled compute.** RSS parsing, retries and LLM calls run in Python on GitHub Actions. The Worker only reads and writes one KV key, so it stays far under the 10 ms CPU limit.
- **Fail-safe.** A source that returns 403, 429, a timeout, a network error or zero items is marked `degraded` with a reason and timestamp. Its earlier items are kept. Nothing is wiped on failure.
- **Instant saves.** `POST /api/drop` writes a LinkedIn or any other link straight into the live feed, so it appears in the app within a second without waiting for the next run.
- **Atomic writes.** The feed is a single KV key, so readers always see a complete old or new feed.

## Repository layout

| Path | Purpose |
| --- | --- |
| `worker/index.js` | Cloudflare Worker: `/api/feed`, `/api/sync`, `/api/drop` |
| `wrangler.toml` | Worker, Static Assets and KV binding config |
| `public/` | Installable PWA: `index.html`, `styles.css`, `app.js`, `sw.js`, manifest, icons |
| `ingest/run.py` | Ingestion orchestrator (entry point) |
| `ingest/sources.py` | RSS/Atom, Reddit (OAuth + RSS fallback), YouTube (UULF) fetchers, og:image lookup |
| `ingest/curate.py` | Groq curation: delta-only, batched, 429 → fallback model, strict validation |
| `ingest/canonical.py` | Canonical URL + item id (mirrors `canonicalize()` in the Worker) |
| `ingest/sources.json` | **Editable** list of sources |
| `ingest/taste_profile.md` | **Editable** taste profile (the curation system prompt) |
| `.github/workflows/ingest.yml` | Scheduled and manual ingestion workflow |
| `scripts/make_icons.py` | Regenerates the PNG app icons (stdlib only) |

## Deployment guide

### 1. Prerequisites

- A Cloudflare account (free plan) and Node.js 18+ on your machine.
- A Groq API key from the Groq console (free tier).
- This repository on GitHub.
- Optional: a Reddit "script" app for OAuth (see step 4).

### 2. Create the KV namespace

```bash
npx wrangler login
npx wrangler kv namespace create FEED_KV
```

Copy the `id` that is printed and replace `REPLACE_WITH_KV_NAMESPACE_ID` in `wrangler.toml`. Commit the change.

### 3. Create secrets and deploy

Generate two independent random secrets. Keep them somewhere safe. You will need them again in steps 4 and 5.

```bash
openssl rand -hex 32     # use the output as SYNC_SECRET
openssl rand -hex 32     # use the output as DROP_SECRET

npx wrangler secret put SYNC_SECRET     # paste the first value
npx wrangler secret put DROP_SECRET     # paste the second value

npx wrangler deploy
```

Wrangler prints your live URL, for example `https://quiet-internet.<your-subdomain>.workers.dev`. Open it in a browser. The app should load with a "warming up" message until the first ingestion run.

### 4. Add GitHub repository secrets

Go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret | Required | Value |
| --- | --- | --- |
| `WORKER_SYNC_URL` | yes | Your Worker URL from step 3, for example `https://quiet-internet.<subdomain>.workers.dev` (no trailing path) |
| `SYNC_SECRET` | yes | The same value you set in step 3 |
| `GROQ_API_KEY` | yes | Your Groq API key |
| `REDDIT_CLIENT_ID` | optional | Reddit app client ID |
| `REDDIT_CLIENT_SECRET` | optional | Reddit app secret |

Without the Reddit keys, Reddit sources use public `.rss` feeds. Those still work, but they are more likely to be blocked from GitHub's runners.

To create the Reddit app, go to <https://www.reddit.com/prefs/apps>, choose **script**, and set the redirect URI to `http://localhost`. Use the 14-character string under the app name as the client ID and the "secret" as the client secret.

### 5. Run the first ingestion

Go to **Actions → ingest → Run workflow**. When it finishes, reload your Worker URL. Items should appear, and the header dot shows the source health (green = all healthy, amber = something degraded, tap to see why).

The schedule runs at minute 23 every 3 hours (UTC). Manual runs are always available.

### 6. Install on Android (Chrome)

1. Open your Worker URL in **Chrome** on Android.
2. Tap the **⋮** menu → **Install app** (or **Add to Home screen**). Confirm.
3. Launch "Quiet" from the home screen. It opens full-screen in standalone mode.
4. Tap **+** in the header once. Enter your `DROP_SECRET` when asked. It is stored only on that device and is used for saving links.

From then on, when you see a LinkedIn or X post in another app, share it to Chrome, open the **+** button, paste the link, and tap **Save**.

## Day-to-day customization

- **Sources:** edit `ingest/sources.json`. Types are `rss`, `reddit` (`subreddit`) and `youtube` (`channel_id`, which starts with `UC`). Shorts are excluded automatically.
- **Taste:** edit `ingest/taste_profile.md`. It is loaded fresh on every run.
- **UI changes:** bump `VERSION` in `public/sw.js` (for example `qi-v4`). That forces installed apps to refresh the cached shell.

### Verifying YouTube channel IDs

Channel IDs are not secret, but they can change. To find one, open a channel, view its page source, and search for `channelId`. Or use `https://www.youtube.com/@handle` and copy the `UC…` value. Each run marks any failing channel `degraded` in the app, so a typo is visible immediately.

## Free-tier budget

| Resource | Usage at default settings | Free limit |
| --- | --- | --- |
| Worker requests | a few hundred per day | 100k/day |
| KV reads | one per feed request | 100k/day |
| KV writes | ~8 syncs/day plus manual saves | 1k/day |
| Groq calls | ~5 batches per run at most, usually fewer | free tier RPM/TPM |
| GitHub Actions | ~3 min × 8 runs/day | free for public repos, and within free minutes for private repos |

## Security notes

- `SYNC_SECRET` and `DROP_SECRET` are compared in constant time. They are never logged.
- Anyone with `DROP_SECRET` can add links to your feed. Treat it like a password. It is stored only in the browser's `localStorage` on the device where you set it.
- Feed text is rendered with `textContent`, never `innerHTML`. Only `https` URLs are accepted, and tracking parameters are removed.
- Thumbnails are hotlinked with `referrerpolicy="no-referrer"` and `loading="lazy"`. Images and videos are never downloaded or re-hosted. YouTube plays only after a tap, through `youtube-nocookie.com`.

## Troubleshooting

- **Health dot stays grey:** the first run has not finished. Run the workflow manually.
- **A source is amber:** tap the dot to see the reason. Most often it is a `403`/`429` from a blocked host. Its items stay in the feed until the cap pushes them out.
- **"Drop key rejected":** the `DROP_SECRET` on the device does not match the Worker. Tap **+** and enter the right one.
- **Workflow fails at "cannot read live feed":** check `WORKER_SYNC_URL` (it must be `https://` and have no `/api/sync` suffix) and that the Worker is deployed.
