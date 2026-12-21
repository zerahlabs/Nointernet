# Contributing

Thanks for looking at Quiet Internet. It is a small, opinionated project, so changes are welcome when they keep it small, fast and free to run.

## Ground rules

These constraints are enforced by CI. A change that breaks one won't merge.

1. **Zero cost.** Everything must run on free tiers: Cloudflare Workers and KV, GitHub Actions, and Groq's free tier. No paid services and no expiring trials.
2. **No build step for the UI.** `public/` is plain HTML, CSS and ES2020+ JavaScript. No framework and no bundler.
3. **UI payload under 25 KB** (HTML, CSS and JS, uncompressed). `npm run budget` enforces it.
4. **No HTML injection sinks.** Feed text goes through `textContent` only.
5. **No media hosting.** Images are hotlinked and lazy-loaded. Videos are click-to-load lite embeds.
6. **Heavy work stays out of the Worker.** Parsing, retries and LLM calls belong in `ingest/`.

## Setting up

```bash
npm ci
pip install -r ingest/requirements.txt
npm run check    # budget, all tests, Wrangler validation
npm run dev      # local Worker and PWA on http://localhost:8787
```

## Before opening a pull request

- Run `npm run check` and make sure it passes.
- Add or update tests. Worker behaviour goes in `tests/worker.test.mjs`, UI behaviour in `tests/ui.test.mjs`, and pipeline behaviour in `tests/test_pipeline.py`.
- If you change URL canonicalisation or item ids, change both `worker/index.js` and `ingest/canonical.py`, and check `tests/fixtures/canonical.json`.
- If you change the shipped shell (HTML, CSS, JS or icons), bump `VERSION` in `public/sw.js`.
- Update the docs if you change behaviour: `README.md` for setup, `docs/architecture.md` for design, and `CHANGELOG.md`.

## Commit and PR style

- Keep pull requests focused. One concern per PR.
- Write the title in the imperative mood, for example "Carry forward items from degraded sources".
- Explain why in the description, not only what changed.
