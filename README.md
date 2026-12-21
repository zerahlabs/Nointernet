# Quiet Internet

A personal, read-and-share reading feed. It runs for **$0/month** on:

- **Cloudflare Workers**: serves the installable web app and the API (Static Assets + Workers KV)
- **GitHub Actions**: fetches, parses and curates the feed every 3 hours (Python), and deploys the Worker
- **Groq** (free tier): scores each new item against your taste profile
- **Android**: installs as a standalone PWA from Chrome

The UI is plain HTML, CSS and ES6 JavaScript with no build step. It is about 23 KB uncompressed, and CI fails if it grows past 25 KB.

## Architecture

```
GitHub Actions                                       Browser (Android PWA)
┌────────────────────────────────┐                  ┌────────────────────────────┐
│ ingest.yml  (cron 23 */3 * * *)│  POST /api/sync  │ public/                    │
│  ingest/run.py                 ├─────────────────►│  index.html, app.js        │
│  RSS · Reddit · YouTube (UULF) │                  │  styles.css, sw.js         │
│  canonical dedupe              │   GET /api/feed  │  feed · filters · share    │
│  Groq: unseen items only       │◄─────────────────┤  + Drop Link (one tap)     │
└────────────────────────────────┘                  └─────────────┬──────────────┘
                                                                  │ POST /api/drop
┌─────────────────────────────────────────────────────────────────┴──────────────┐
│ Cloudflare Worker (worker/index.js)  +  Static Assets (public/)                 │
│   GET  /api/feed   public, ETag, max-age=60                                     │
│   POST /api/sync   Bearer SYNC_SECRET   (written by GitHub Actions)             │
│   POST /api/drop   Bearer DROP_SECRET   (instant manual saves)                  │
│   KV namespace FEED_KV, one key "feed" (single atomic write per update)         │
└─────────────────────────────────────────────────────────────────────────────────┘
```

Design points:

- **Decoupled compute.** Parsing, retries and LLM calls run in Python on Actions. The Worker only reads and writes one KV key, which keeps it far under the 10 ms CPU limit.
- **Fail-safe ingestion.** A source that returns 403, 429, times out, errors or yields zero items is marked `degraded` with a reason and timestamp. Its earlier items are kept. A run never wipes the feed. If the live feed can't be read, the run aborts instead of overwriting it.
- **Delta-only AI.** Only URLs the feed has never seen go to Groq. Batches are small and polite. A 429 falls back from `llama-3.3-70b-versatile` to `llama-3.1-8b-instant`.
- **Instant saves.** `POST /api/drop` puts a LinkedIn or other link at the top of the feed within a second.
- **Hardened UI.** Feed text is set with `textContent` only (CI blocks `innerHTML`). Strict CSP, `nosniff` and `frame-ancestors 'none'` ship in `public/_headers`. YouTube is a click-to-load lite embed that uses `youtube-nocookie.com`. Images are hotlinked and lazy-loaded, never stored.

## Repository layout

| Path | Purpose |
| --- | --- |
| `worker/index.js` | Worker API: `/api/feed`, `/api/sync`, `/api/drop` |
| `wrangler.toml` | Worker, Static Assets and KV binding |
| `public/` | The PWA: `index.html`, `styles.css`, `app.js`, `sw.js`, manifest, icons, `_headers` |
| `ingest/run.py` | Ingestion orchestrator (entry point) |
| `ingest/sources.py` | RSS/Atom, Reddit (OAuth with RSS fallback), YouTube (UULF), og:image lookup |
| `ingest/curate.py` | Groq curation: delta-only, batched, 429 fallback, strict validation |
| `ingest/canonical.py` | Canonical URL and item id (mirrors `worker/index.js`) |
| `ingest/sources.json` | **Editable** source list |
| `ingest/taste_profile.md` | **Editable** taste profile (the curation system prompt) |
| `tests/` | Worker API, canonicalization, DOM-level UI, and end-to-end ingestion tests |
| `scripts/check-budget.mjs` | UI size and safety guard |
| `.github/workflows/` | `ci.yml`, `deploy.yml`, `ingest.yml` |

## Local development

Requires Node 22+ and Python 3.11+.

```bash
npm ci
pip install -r ingest/requirements.txt
cp .dev.vars.example .dev.vars   # local secrets, gitignored
npm run dev                      # http://localhost:8787
npm run check                    # budget + all tests + Wrangler validation
```

The Worker runs locally with an in-memory KV, so you can test the feed and drop flow without a Cloudflare account. Run the ingestion locally with `WORKER_SYNC_URL=... SYNC_SECRET=... GROQ_API_KEY=... python -m ingest.run`.

## Setup and deployment

### 1. Push the repository to GitHub and merge to `main`

Deployment runs from `main`. The ingest schedule also runs from the default branch, so merge the pull request first.

### 2. Create a Cloudflare API token and the KV namespace

1. In Cloudflare, create an API token from **My Profile → API Tokens → Create Token → Edit Cloudflare Workers** (template). Keep the token secret.
2. Note your **Account ID** (shown on the Workers & Pages overview page).
3. Create the KV namespace once:
   ```bash
   npx wrangler kv namespace create FEED_KV
   ```
   Copy the printed `id`.

### 3. Add GitHub repository configuration

Go to **Settings → Secrets and variables → Actions**.

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `FEED_KV_NAMESPACE_ID` | The KV namespace `id` from step 2 |
| Secret | `CLOUDFLARE_API_TOKEN` | The API token from step 2 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Your account ID |
| Secret | `WORKER_SYNC_URL` | Your Worker URL, for example `https://quiet-internet.<subdomain>.workers.dev` (no trailing path) |
| Secret | `SYNC_SECRET` | A random value (see step 4) |
| Secret | `GROQ_API_KEY` | Your Groq API key |
| Secret | `REDDIT_CLIENT_ID` | Optional. Reddit "script" app client ID |
| Secret | `REDDIT_CLIENT_SECRET` | Optional. Reddit app secret |

Generate `SYNC_SECRET` and `DROP_SECRET` with `openssl rand -hex 32`.

### 4. Set the Worker secrets (one time)

Worker secrets stay in Cloudflare across deploys, so set them once from your machine:

```bash
npx wrangler login
npx wrangler secret put SYNC_SECRET   # paste the same value you put in GitHub
npx wrangler secret put DROP_SECRET   # a second, different random value
```

### 5. Deploy

Push to `main`, or run **Actions → deploy → Run workflow**. The `deploy` workflow runs the budget and Worker tests, binds the KV namespace, and runs `wrangler deploy`. The live URL appears in the job log.

### 6. Run the first ingestion

Run **Actions → ingest → Run workflow**. The job summary lists items, curation counts and any degraded sources. Then open your Worker URL.

### 7. Install on Android

1. Open your Worker URL in **Chrome** for Android.
2. Tap **⋮ → Install app** (or **Add to Home screen**).
3. Open **Quiet** from the home screen. It runs full screen.
4. Tap **+** once and enter your `DROP_SECRET`. It is stored only on that device.

To save a LinkedIn or X post, share it to Chrome, tap **+**, paste the link and tap **Save**.

## Everyday customization

- **Sources:** edit `ingest/sources.json`. Types are `rss`, `reddit` (`subreddit`) and `youtube` (`channel_id`, starting with `UC`). Shorts are excluded automatically.
- **Taste:** edit `ingest/taste_profile.md`. It is loaded on every run.
- **UI changes:** `public/sw.js` has a `VERSION` constant. Bump it so installed apps refresh the cached shell. `sw.js` itself is served `no-cache`.

## Quality gates

| Check | Where | What it guards |
| --- | --- | --- |
| `npm run budget` | CI and deploy | UI under 25 KB, no `innerHTML`, no third-party scripts |
| `npm run test:js` | CI and deploy | Worker routes, auth, sanitising, 60-item cap, drop, canonical parity, DOM behaviour |
| `npm run test:py` | CI | Ingestion: degraded sources, carry-forward, Groq fallback, delta-only, dedupe, manual saves |
| `npm run validate` | CI | Wrangler config and Worker bundle |

## Free-tier budget

| Resource | Typical usage | Free limit |
| --- | --- | --- |
| Worker requests | a few hundred a day | 100k/day |
| KV reads | one per feed load | 100k/day |
| KV writes | about 8 syncs a day plus manual saves | 1k/day |
| Groq | up to a few batches per run, only for unseen items | free-tier RPM/TPM |
| GitHub Actions | about 3 minutes per run, 8 runs a day | free for public repos; within free minutes for private repos |

## Security

- `SYNC_SECRET` and `DROP_SECRET` are compared in constant time and never logged. They are separate, so a leaked drop key cannot write a full feed.
- Anyone with `DROP_SECRET` can add links. Treat it like a password.
- The app is marked `noindex`. Only `https` links are accepted, and tracking parameters are removed.
- CI and deploy use least-privilege `contents: read` permissions. Dependabot keeps actions, npm and pip current.

## Troubleshooting

- **Deploy fails with "Set the repository variable FEED_KV_NAMESPACE_ID":** add the variable from step 3.
- **Ingest fails with "cannot read live feed":** check that `WORKER_SYNC_URL` is `https://` with no `/api/sync` suffix, and that the Worker is deployed.
- **Health dot is amber:** open it to see which source failed and why. Its earlier items stay in the feed.
- **"Drop key rejected":** the key on the device doesn't match `DROP_SECRET`. Tap **+** to re-enter it.
