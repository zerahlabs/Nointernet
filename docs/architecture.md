# Architecture

Quiet Internet is a personal reading feed built from three parts: a curated feed produced by a scheduled pipeline, a small edge API that stores and serves it, and an installable web app. Everything runs on free tiers.

- [1. System context](#1-system-context)
- [2. Deployment pipeline](#2-deployment-pipeline)
- [3. Ingestion run (scheduled)](#3-ingestion-run-scheduled)
- [4. Instant save (drop lane)](#4-instant-save-drop-lane)
- [5. Reading experience and offline](#5-reading-experience-and-offline)
- [6. Data model](#6-data-model)
- [7. Security model](#7-security-model)
- [8. Failure modes](#8-failure-modes)
- [9. Design decisions](#9-design-decisions)
- [10. Limits and capacity](#10-limits-and-capacity)

---

## 1. System context

Components and the data they exchange. The Worker never fetches external content; all heavy work happens in GitHub Actions.

```mermaid
flowchart LR
  subgraph Sources["Public sources"]
    RSS["RSS and Atom blogs, news"]
    RED["Reddit: OAuth JSON, RSS fallback"]
    YT["YouTube channel feeds (UULF, no Shorts)"]
    OG["Article pages (og:image URL only)"]
  end

  subgraph GH["GitHub Actions (compute)"]
    ING["ingest.yml: Python pipeline"]
    CI["ci.yml: tests and guards"]
    DEP["deploy.yml: wrangler deploy"]
  end

  GROQ["Groq API: llama-3.3-70b, fallback llama-3.1-8b"]

  subgraph CF["Cloudflare (edge)"]
    WK["Worker: /api/feed, /api/sync, /api/drop"]
    AS["Static Assets: installable PWA"]
    KV[("Workers KV: key feed")]
  end

  PHONE["Android Chrome PWA or desktop browser"]

  RSS --> ING
  RED --> ING
  YT --> ING
  OG --> ING
  ING -->|"GET /api/feed"| WK
  ING -->|"score unseen items"| GROQ
  ING -->|"POST /api/sync, Bearer SYNC_SECRET"| WK
  WK --> KV
  PHONE -->|"GET /api/feed"| WK
  PHONE -->|"POST /api/drop, Bearer DROP_SECRET"| WK
  PHONE -->|"app shell"| AS
  CI -. gates .-> DEP
  DEP -->|"wrangler deploy"| CF
```

| Component | Runs on | Responsibility |
| --- | --- | --- |
| Ingestion pipeline (`ingest/`) | GitHub Actions, Python 3.11 | Fetch, parse, dedupe, score, merge, sync |
| Curation (`ingest/curate.py`) | GitHub Actions | Groq scoring against `taste_profile.md` |
| Worker API (`worker/index.js`) | Cloudflare Workers | Read feed, authenticated writes, input sanitising |
| Static Assets (`public/`) | Cloudflare edge | HTML, CSS, JS, manifest, service worker, icons |
| Feed store | Workers KV | One key, `feed`, written atomically |
| PWA (`public/app.js`) | Browser | Render, filter, share, mark read, drop links |
| Service worker (`public/sw.js`) | Browser | Offline feed, cached shell |

---

## 2. Deployment pipeline

```mermaid
flowchart LR
  PR["Pull request"] --> CI["ci.yml on every push and PR"]
  CI --> GREEN{"All checks pass?"}
  GREEN -->|"merge to main"| DEP["deploy.yml"]
  DEP --> GATE["budget and test:js"]
  GATE --> BIND["bind FEED_KV_NAMESPACE_ID into wrangler.toml"]
  BIND --> WR["wrangler deploy"]
  WR --> LIVE["Worker and PWA are live"]
  CRON["cron 23 */3 * * *"] --> ING["ingest.yml"]
  ING --> LIVE
  DEP -. "skips with notice if unconfigured" .-> NOTE["Deploy summary"]
```

Secrets are split by owner. Cloudflare secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) live in GitHub for deploys only. Worker secrets (`SYNC_SECRET`, `DROP_SECRET`) live inside Cloudflare, set once with `wrangler secret put`, and survive every deploy. The GitHub copy of `SYNC_SECRET` is what the pipeline presents.

---

## 3. Ingestion run (scheduled)

```mermaid
sequenceDiagram
  autonumber
  participant Cron as cron or manual dispatch
  participant Run as ingest.run
  participant W as Worker /api/feed
  participant S as Sources
  participant G as Groq API

  Cron->>Run: start, secrets checked
  Run->>W: GET /api/feed (live state)
  alt live feed unreachable
    Run-->>Cron: abort, nothing overwritten
  end

  loop each source in sources.json
    Run->>S: fetch with 10 s timeout
    alt items returned
      S-->>Run: items
    else 403, 429, timeout, network error, zero items
      Run->>Run: mark degraded with reason, keep earlier items
    end
  end

  Run->>Run: canonicalise URLs, drop ids already seen
  loop batches of 12 unseen items
    Run->>G: score with llama-3.3-70b, JSON mode, temperature 0.2
    alt HTTP 429
      Run->>G: retry with llama-3.1-8b after 15 s
    end
    G-->>Run: score, clean title, summary, category
  end

  Run->>Run: keep score of at least 6, look up og:image for thumbnails
  Run->>W: GET /api/feed again (keep manual saves made during the run)
  Run->>W: POST /api/sync with Bearer SYNC_SECRET
  W->>W: validate, sanitise, cap at 60, one KV put
  W-->>Run: 200 with item count
  Run->>Cron: job summary (items, curation, degraded sources)
```

Key properties:

- **Delta-only.** Only URLs the feed has never seen reach Groq, so a steady-state run costs a handful of requests.
- **Failure is contained per source.** One broken feed can't take the others down, and its previous items are carried forward.
- **Re-read before write.** A manual save made while the run was in progress is preserved.
- **Failed batches retry next run.** Items in a failed batch are not marked seen.

---

## 4. Instant save (drop lane)

```mermaid
sequenceDiagram
  autonumber
  participant U as User on Android
  participant App as PWA (app.js)
  participant W as Worker /api/drop
  participant KV as Workers KV

  U->>App: tap plus, paste link, tap Save
  App->>W: POST /api/drop, Bearer DROP_SECRET
  W->>W: constant-time secret check
  W->>W: validate http or https, strip credentials, canonicalise
  W->>W: id = first 16 hex of SHA-256(canonical URL)
  W->>KV: read feed
  alt id already in feed
    W-->>App: 200 with duplicate true
  else new link
    W->>KV: write feed, saved item at top, cap kept
    W-->>App: 200 with id
  end
  App->>W: GET /api/feed
  W-->>App: feed including the saved item
```

A save is visible within about a second because it never waits for the scheduled run. The Worker and Python pipeline share one canonicalisation, checked by a shared fixture (`tests/fixtures/canonical.json`), so the same URL always gets the same id.

---

## 5. Reading experience and offline

```mermaid
flowchart TD
  OPEN["Open the app"] --> ONLINE{"Online?"}
  ONLINE -->|yes| NF["Network first: GET /api/feed"]
  NF --> SAVE["Render, and update the cached feed"]
  ONLINE -->|no| CACHED["Serve the cached feed from the service worker"]
  CACHED --> OFF["Render offline, read and share still work"]

  SHELL["index.html, styles.css, app.js, icons"] --> CF["Cache first, versioned cache qi-v4"]
  CF --> FAST["Instant load, under 300 ms"]

  READ["Mark read"] --> LS["localStorage: last 2000 ids"]
  LS --> FILTER["Unread filter hides them"]
```

- **Feed** is network-first, so you see fresh posts when online, and the last good copy offline.
- **Shell** is cache-first and versioned. `sw.js` is served `no-cache`, so a version bump reaches installed apps on the next launch.
- **Share** uses the Web Share API (the Android share sheet). Desktop falls back to copying the link.
- **YouTube** is a click-to-load lite embed. The iframe is created only after a tap, on `youtube-nocookie.com`.

---

## 6. Data model

The feed is one JSON document stored under KV key `feed`.

```mermaid
classDiagram
  class Feed {
    schema: 1
    updated_at: ISO timestamp
    items: up to 60 Item
    metadata: Metadata
  }
  class Item {
    id: 16 hex chars from SHA-256 of canonical URL
    url: canonical https URL
    title: clean factual headline
    summary: one sentence, 22 words max
    source: display name
    source_id: key in sources.json, or manual
    category: AI, Tech, Business, World, Video, Deep Read
    score: integer 1 to 10, null for manual saves
    published_at: ISO timestamp
    added_at: ISO timestamp
    thumbnail: https URL, hotlinked
    youtube_id: 11 chars, optional
    tag: Saved or LinkedIn, optional
    manual: true for drop-lane saves
    note: optional text
  }
  class Metadata {
    sources: map from source id to SourceHealth
    seen: up to 1500 ids already judged by Groq
    last_run: counts for the last run
  }
  class SourceHealth {
    name: display name
    status: ok or degraded
    reason: short text, when degraded
    updated_at: ISO timestamp
    items: count carried or fetched
  }
  Feed --> Item
  Feed --> Metadata
  Metadata --> SourceHealth
```

Invariants the Worker enforces on every write, whichever path it came from:

- Every URL is `https`, has no credentials, and is canonicalised.
- Every id is 16 lowercase hex characters.
- Categories are one of the six allowed values, otherwise `Tech`.
- Thumbnails must be `https`. Invalid YouTube ids are dropped.
- Text is capped and stripped of control characters.
- Manual saves are never evicted by the cap.
- Duplicate ids are removed on sync.

---

## 7. Security model

| Asset | Threat | Control |
| --- | --- | --- |
| Feed integrity | Unauthenticated writes | `/api/sync` requires `SYNC_SECRET`, compared in constant time |
| Drop lane | Abuse of the save endpoint | Separate `DROP_SECRET`. The sync secret cannot drop, and the drop secret cannot sync |
| Secrets in transit | Eavesdropping | HTTPS only, enforced by Cloudflare. Pipeline refuses non-`https` URLs |
| Secrets at rest | Repository leak | Never committed. GitHub secrets, or Cloudflare secrets set with `wrangler secret put` |
| Feed content | Stored XSS from a hostile title or summary | Text set only through `textContent`. CI fails the build if `innerHTML` or similar appears |
| Page injection | Third-party script or style | Strict CSP in `public/_headers`: `script-src 'self'` and no inline scripts |
| Clickjacking | Framing the app | `X-Frame-Options: DENY` and `frame-ancestors 'none'` |
| MIME sniffing | Content-type confusion | `X-Content-Type-Options: nosniff` |
| Tracking | Leaking the referring page | `Referrer-Policy: strict-origin-when-cross-origin`. Thumbnails hotlinked with `no-referrer` |
| Video tracking | YouTube cookies and fingerprinting | Lite embed, opened only on tap, on `youtube-nocookie.com` |
| Indexing | Search engines finding a personal feed | `noindex, nofollow` meta tag |
| Dependencies | Vulnerable or hijacked packages | Locked `package-lock.json` and `requirements.txt` versions. Dependabot weekly |
| Workflow tokens | Over-privileged CI | `permissions: contents: read` on every workflow |
| Brute force | Guessing secrets | Random 256-bit secrets (`openssl rand -hex 32`) |
| Stale or leaked drop key | Unwanted saves | Rotate with `wrangler secret put DROP_SECRET`, then re-enter it in the app |

Trust boundary: the Worker treats every synced item as untrusted input, even though only the pipeline sends it. Sanitising happens in the Worker, so a compromised pipeline still cannot inject markup or non-`https` links.

---

## 8. Failure modes

| Failure | What the user sees | What the system does |
| --- | --- | --- |
| One source returns 403, 429, timeout or zero items | Amber dot, reason in the health panel | Source marked degraded with timestamp. Its earlier items stay |
| Reddit OAuth blocked | Reddit items still arrive | Falls back to public `.rss`. Degrades only if that also fails |
| YouTube 404 or 500 from a datacenter IP | Channel shows as degraded after retries | Exponential backoff (3 s, 6 s, 12 s) before degrading |
| Groq rate-limited | None | Waits 15 s, then retries with the 8B model |
| Groq batch fails twice | None | Items in that batch are not marked seen, so they retry next run |
| Groq key missing | Feed updates without new scoring | New items are not scored. Earlier items stay |
| Live feed unreadable at start | Feed unchanged | Run aborts before any write |
| Live feed unreadable before sync | Feed unchanged | Run aborts before any write |
| Worker down during sync | Feed unchanged | Sync fails, and the next scheduled run retries |
| Phone offline | Last good feed, read-only | Service worker serves the cached feed |
| Phone offline while saving | "Offline. Try again" | Nothing is queued. The save is retried by hand |
| KV write fails | Save or sync returns 500 | The previous feed is untouched, because KV writes are whole-value |
| Secrets not configured | Ingest and deploy skip with a notice | No failed-run noise. The README step is referenced |

---

## 9. Design decisions

| Decision | Why | Trade-off |
| --- | --- | --- |
| Heavy work in GitHub Actions, not the Worker | The Worker has a 10 ms CPU budget per request. Parsing and LLM calls don't fit | Freshness is limited to the schedule. Manual saves cover urgent links |
| Single KV key for the feed | One read serves the whole app. Writes are atomic | Whole-document writes. At 60 items this is a few KB, which is fine |
| Pipeline pushes, Worker never pulls | No outbound calls from the edge, no Worker quota spent on fetching | The pipeline must be able to reach the Worker |
| Delta-only scoring | Groq free-tier limits are tight. Re-scoring old items is waste | Items judged once keep their score. Taste edits apply to new items only |
| Carry-forward on failure | A flaky source should never empty the feed | Stale items can linger until the cap evicts them |
| Hotlink images, never store them | Zero storage cost, no copyright hosting | Some hotlinks break over time. The UI hides broken images |
| Lite YouTube embed | Avoids loading the YouTube player on every card | One extra tap to play |
| Vanilla JS, no build step | No toolchain to maintain. Tiny payload | Less structure for growth. Budget guard keeps it honest |
| Two separate secrets | Limits the blast radius of a leaked drop key | One more secret to manage |
| Strict CSP, no inline scripts | Blocks injected script, even if sanitising is missed | Requires keeping all JS in files |

---

## 10. Limits and capacity

Measured against free-tier limits. The design has headroom at the default cadence.

| Resource | Usage at default settings | Free limit | Headroom |
| --- | --- | --- | --- |
| Worker requests | A few hundred a day | 100,000 a day | Very large |
| Worker CPU | Under 1 ms per request (KV read plus JSON) | 10 ms per request | Large |
| KV reads | One per feed load | 100,000 a day | Large |
| KV writes | About 8 syncs a day plus manual saves | 1,000 a day | Large |
| KV storage | Under 100 KB | 1 GB | Very large |
| Groq | Only unseen items, up to 60 a run | Free-tier RPM and TPM | Adequate. Batches are polite |
| Actions minutes | About 3 minutes times 8 runs a day | Free for public repos. Free minutes for private | Adequate |
| Static UI payload | About 23 KB | Set by this project's budget (25 KB) | Enforced in CI |

Feed size is capped at 60 items, and `seen` at 1,500 ids, so the stored document stays small and predictable.
