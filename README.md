# Quiet Internet

[![CI](https://github.com/zerahlabs/Nointernet/actions/workflows/ci.yml/badge.svg)](https://github.com/zerahlabs/Nointernet/actions/workflows/ci.yml)
[![deploy](https://github.com/zerahlabs/Nointernet/actions/workflows/deploy.yml/badge.svg)](https://github.com/zerahlabs/Nointernet/actions/workflows/deploy.yml)
[![ingest](https://github.com/zerahlabs/Nointernet/actions/workflows/ingest.yml/badge.svg)](https://github.com/zerahlabs/Nointernet/actions/workflows/ingest.yml)

A personal, read-and-share reading feed for a quieter internet. It curates articles, engineering write-ups and videos, strips the clickbait, and installs on Android as a native-feeling app.

It runs for **$0 a month** on free tiers only:

- **Cloudflare Workers** serves the app and the API, with Static Assets and Workers KV.
- **GitHub Actions** fetches and curates the feed every 3 hours, and deploys the Worker.
- **Groq** (free tier) scores each new item against your taste profile.

The UI is plain HTML, CSS and JavaScript with no build step. It is about 23 KB uncompressed, and CI fails if it grows past 25 KB.

## How it fits together

```mermaid
flowchart LR
  SRC["RSS, Reddit, YouTube"] --> ING["Ingest pipeline<br/>GitHub Actions, Python"]
  ING -->|score unseen items| GROQ["Groq API"]
  ING -->|"POST /api/sync"| WK["Cloudflare Worker"]
  WK --> KV[("Workers KV<br/>feed")]
  PHONE["Android PWA"] -->|"GET /api/feed"| WK
  PHONE -->|"POST /api/drop"| WK
  PHONE -->|"app shell"| AS["Static Assets"]
  AS --- WK
```

The Worker never fetches external content, so it stays far within its CPU limit. Every design decision, data flow, the security model and failure handling are documented in **[docs/architecture.md](docs/architecture.md)**. It includes sequence diagrams for a scheduled run, an instant save, offline reading, and the deploy pipeline.

## Features

- **Curated, not ranked for engagement.** Groq scores each item from 1 to 10 against an editable taste profile. Anything under 6 is dropped. Titles are rewritten as plain headlines and summaries are one sentence.
- **Only new items cost tokens.** Items already in the feed are never sent to Groq again.
- **Honest source health.** A source that fails is marked degraded with a reason and a timestamp, and its earlier items stay. An amber dot in the header explains what failed.
- **Instant saves.** Paste a LinkedIn or X link from your phone and it appears in the feed within a second.
- **Native-feeling Android app.** Installs from Chrome, opens full screen, works offline, and uses the system share sheet.
- **Quiet by design.** No tracking, no videos that autoplay, no images stored by us. YouTube plays only after a tap.

## Repository layout

| Path | Purpose |
| --- | --- |
| `worker/index.js` | Worker API: `/api/feed`, `/api/sync`, `/api/drop` |
| `wrangler.toml` | Worker, Static Assets and KV binding |
| `public/` | The PWA: `index.html`, `styles.css`, `app.js`, `sw.js`, manifest, icons, `_headers` |
| `ingest/run.py` | Ingestion orchestrator (the scheduled entry point) |
| `ingest/sources.py` | RSS and Atom, Reddit (OAuth with RSS fallback), YouTube (UULF), og:image lookup |
| `ingest/curate.py` | Groq curation: delta-only, batched, 429 fallback, strict validation |
| `ingest/canonical.py` | Canonical URL and item id, matching `worker/index.js` |
| `ingest/sources.json` | **Editable** source list |
| `ingest/taste_profile.md` | **Editable** taste profile, the curation system prompt |
| `tests/` | Worker API, canonical parity, DOM-level UI, and end-to-end ingestion tests |
| `scripts/check-budget.mjs` | UI size and safety guard |
| `scripts/make_icons.py` | Regenerates the PNG app icons (standard library only) |
| `.github/workflows/` | `ci.yml`, `deploy.yml`, `ingest.yml` |
| `docs/architecture.md` | Diagrams, data model, security model, failure modes, design decisions |

## Local development

Requires Node 22 or later and Python 3.11 or later.

```bash
npm ci
pip install -r ingest/requirements.txt
cp .dev.vars.example .dev.vars   # local secrets, gitignored
npm run dev                      # http://localhost:8787
npm run ingest:local             # pulls live Reddit, News, RSS & YouTube into local dev (no Groq needed)
npm run check                    # budget, all tests, Wrangler validation
```

Pass `--seed` to `python scripts/local_ingest.py --seed` to also populate default editable sources and a pinned welcome note. Locally the Worker uses a local KV store, so you can create, edit, pin, delete, search, filter, and customize sources/keywords without a Cloudflare account. When you are ready to use the full pipeline manually, set `WORKER_SYNC_URL`, `SYNC_SECRET` and (optionally) `GROQ_API_KEY`, then run `python -m ingest.run` (add `INGEST_ALLOW_UNSCORED=1` to skip Groq scoring).

## Personal social & editing features

- **Create posts (`+` → Write post):** Publish text notes, photo galleries (up to 4 HTTPS images with fullscreen lightbox), direct HTTPS videos or YouTube embeds, and social links with no URL required.
- **Instant link saves (`+` → Drop link):** Paste a LinkedIn, Reddit, YouTube, or news link and it lands at the top with automatic platform tagging and YouTube lite-embed detection.
- **Edit, pin & delete anything:** Every card has **Edit** (title, summary, full body, note, category, format, source, tag, URL, images, video, pin) and **Delete** (stays hidden across future syncs). Manual posts, edits, and pins survive automated ingest runs.
- **Manage sources & taste (`⚙`):** Rename your feed, set preferred topic keywords, add mute keywords (instantly hidden in the UI and skipped on ingest), add/pause/remove Reddit, News RSS, blog RSS, YouTube, and LinkedIn RSS sources, and export a JSON backup.
- **Search & filter:** Instant search bar plus filter pills for Unread, Pinned, Saved, Reddit, LinkedIn, News, Video, Photos, Text, and categories.

## Setup and deployment

The project is configured in stages. Until a stage is complete, the workflows that depend on it **skip with a visible notice** rather than failing, so nothing turns red on a schedule.

### 1. Merge to `main`

Deploys and the ingest schedule run from `main` only.

### 2. Create Cloudflare resources

1. In Cloudflare, go to **My Profile → API Tokens → Create Token → Edit Cloudflare Workers** and create a token. Keep it secret.
2. Copy your **Account ID** from the Workers & Pages overview.
3. Create the KV namespace once:
   ```bash
   npx wrangler login
   npx wrangler kv namespace create FEED_KV
   ```
   Copy the printed `id`.

### 3. Configure GitHub

Go to **Settings → Secrets and variables → Actions**.

| Kind | Name | Used by | Value |
| --- | --- | --- | --- |
| Variable | `FEED_KV_NAMESPACE_ID` | deploy | The KV namespace `id` from step 2 |
| Secret | `CLOUDFLARE_API_TOKEN` | deploy | The API token from step 2 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | deploy | Your account ID |
| Secret | `WORKER_SYNC_URL` | ingest | Your Worker URL, for example `https://quiet-internet.<subdomain>.workers.dev` (no path) |
| Secret | `SYNC_SECRET` | ingest | A random value, shared with the Worker in step 4 |
| Secret | `GROQ_API_KEY` | ingest | Your Groq API key |
| Secret | `REDDIT_CLIENT_ID` | ingest, optional | Reddit "script" app client ID |
| Secret | `REDDIT_CLIENT_SECRET` | ingest, optional | Reddit app secret |

Generate random secrets with `openssl rand -hex 32`.

### 4. Set the Worker secrets (once)

Worker secrets persist in Cloudflare across deploys, so set them once from your machine:

```bash
npx wrangler secret put SYNC_SECRET   # the same value as the GitHub secret
npx wrangler secret put DROP_SECRET   # a second, different random value
```

### 5. Deploy

Push to `main`, or run **Actions → deploy → Run workflow**. The job runs the gates, binds the KV namespace, and runs `wrangler deploy`. The live URL is in the job log.

### 6. Run the first ingest

Run **Actions → ingest → Run workflow**. The job summary lists the item count, curation results and any degraded sources. After that the schedule takes over.

### 7. Install on Android

1. Open your Worker URL in **Chrome** for Android.
2. Tap **⋮ → Install app**, or **Add to Home screen**.
3. Open **Quiet** from the home screen. It runs full screen.
4. Tap **+** once and enter your `DROP_SECRET`. It is stored only on that device.

To save a post, share it to Chrome, tap **+**, paste the link and tap **Save**.

## Customising

- **Sources:** edit `ingest/sources.json`. Types are `rss`, `reddit` (with `subreddit`) and `youtube` (with `channel_id`, starting `UC`). YouTube Shorts are excluded automatically.
- **Taste:** edit `ingest/taste_profile.md`. It is read fresh on every run. New rules apply to new items; items already scored keep their score.
- **UI changes:** bump `VERSION` in `public/sw.js` so installed apps pick up the new shell. The service worker itself is served `no-cache`.

## Quality gates

| Check | Runs in | Guards |
| --- | --- | --- |
| `npm run budget` | CI, deploy | UI under 25 KB, no HTML injection sinks, no third-party scripts |
| `npm run test:js` | CI, deploy | Worker routes, auth, sanitising, the 60-item cap, the save lane, canonical parity, and UI behaviour |
| `npm run test:py` | CI | Ingestion: degraded sources, carry-forward, Groq fallback, delta-only scoring, dedupe, manual saves |
| `npm run validate` | CI | Wrangler config and Worker bundle |

Dependabot checks GitHub Actions, npm and pip weekly.

## Cost

Typical usage is far inside every free limit. See the capacity table in [docs/architecture.md](docs/architecture.md#10-limits-and-capacity).

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability. In short: the sync and drop secrets are separate and compared in constant time, the UI sets no HTML from feed text, a strict Content Security Policy applies, and every workflow runs with read-only permissions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are checked against the constraints above, so run `npm run check` before opening a pull request. Release history is in [CHANGELOG.md](CHANGELOG.md).

## Troubleshooting

- **Deploy says "Skipping deploy until configured":** complete step 2 and step 3.
- **Ingest says "Skipping ingest":** set `WORKER_SYNC_URL` and `SYNC_SECRET`.
- **Ingest fails with "cannot read live feed":** check that `WORKER_SYNC_URL` starts with `https://`, has no `/api/sync` suffix, and that the Worker is deployed.
- **Health dot is amber:** tap it to see which source failed and why. Its earlier items stay in the feed.
- **"Drop key rejected":** the key on the device doesn't match `DROP_SECRET`. Tap **+** to re-enter it.

## License

Not yet chosen. Until a license is added, all rights are reserved by the author.
