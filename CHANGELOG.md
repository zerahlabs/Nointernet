# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [semantic versioning](https://semver.org/).

## [1.0.0]

### Added

- Cloudflare Worker API: `GET /api/feed` (ETag, 60 s cache), `POST /api/sync` (`SYNC_SECRET`), `POST /api/drop` (`DROP_SECRET`).
- Ingestion pipeline in Python: RSS and Atom, Reddit (OAuth with RSS fallback), YouTube long-form feeds (UULF), og:image thumbnail lookup.
- Groq curation: delta-only scoring, batches of 12, fallback model on HTTP 429, score threshold 6, feed cap of 60.
- Per-source health with `degraded` status, reason and timestamp. Earlier items carry forward on failure.
- Installable Android PWA: manifest, service worker (network-first feed, cache-first shell), offline reading.
- Share via the Web Share API with a clipboard fallback. Mark read and unread. Source health panel. Drop-link modal.
- YouTube click-to-load lite embeds on `youtube-nocookie.com`.
- Security headers via `public/_headers`: strict CSP, `nosniff`, `frame-ancestors 'none'`.
- GitHub Actions: `ci.yml` (budget, tests, Wrangler validation), `deploy.yml` (gated on `main`), `ingest.yml` (scheduled, with a job summary). Both deploy and ingest skip with a notice until configured.
- Test suites: Worker API, canonicalisation parity, DOM-level UI, and end-to-end ingestion.
- Documentation: setup guide in `README.md`, architecture and diagrams in `docs/architecture.md`, `SECURITY.md`, `CONTRIBUTING.md`.
