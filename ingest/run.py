"""Quiet Internet ingestion orchestrator. Runs on GitHub Actions.

Flow:
  1. GET live feed from the Worker (abort if unreachable: never push blind).
  2. Fetch every configured source. Failures never remove items; the source is
     marked "degraded" and its earlier items stay in the feed.
  3. Delta-only: only canonical URLs unseen in the live feed go to Groq.
  4. Keep score >= 6, hotlink og:image metadata, merge with live items.
  5. Re-read the live feed (to keep saves made during this run), cap to 60,
     and POST to /api/sync with the SYNC_SECRET bearer token.

Env: WORKER_SYNC_URL, SYNC_SECRET, GROQ_API_KEY (optional), REDDIT_CLIENT_ID /
REDDIT_CLIENT_SECRET (optional).
"""
from __future__ import annotations

import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from . import curate as curation
from .sources import FetchError, find_og_image, fetch_source

ROOT = Path(__file__).resolve().parent
MAX_ITEMS = 60
MAX_SEEN = 1500
MAX_NEW_PER_RUN = 60
MAX_OG_LOOKUPS = 20
TIMEOUT = 20

log = logging.getLogger("ingest.run")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def normalize_base(url: str) -> str:
    base = url.strip().rstrip("/")
    if base.endswith("/api/sync"):
        base = base[: -len("/api/sync")]
    if not base.startswith("https://"):
        raise SystemExit("WORKER_SYNC_URL must be an https:// URL")
    return base


def fetch_live(base: str) -> dict[str, Any]:
    resp = requests.get(f"{base}/api/feed", headers={"Accept": "application/json"}, timeout=TIMEOUT)
    resp.raise_for_status()
    data = resp.json()
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise RuntimeError("live feed has an unexpected shape")
    return data


def sort_key(item: dict[str, Any]) -> str:
    return item.get("published_at") or item.get("added_at") or ""


def cap(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Mirrors capItems() in the Worker: keep all manual saves, fill the rest to MAX_ITEMS."""
    ordered = sorted(items, key=sort_key, reverse=True)
    manual = [i for i in ordered if i.get("manual")]
    rest = [i for i in ordered if not i.get("manual")]
    room = max(MAX_ITEMS - len(manual), 0)
    return sorted(manual + rest[:room], key=sort_key, reverse=True)


def merge_seen(old: list[str], new: list[str]) -> list[str]:
    out: list[str] = []
    seen_set: set[str] = set()
    for sid in old + new:
        if sid not in seen_set:
            seen_set.add(sid)
            out.append(sid)
    return out[-MAX_SEEN:]


def load_sources() -> list[dict[str, Any]]:
    data = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
    sources = data.get("sources", [])
    if not sources:
        raise SystemExit("sources.json has no sources")
    return sources


def write_step_summary(health: dict[str, dict[str, Any]], final_items: list[dict[str, Any]],
                       last_run: dict[str, Any]) -> None:
    """Writes a short run report to the Actions job summary page (no-op outside Actions)."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    degraded = [(sid, h) for sid, h in health.items() if h["status"] == "degraded"]
    lines = [
        "## Quiet Internet ingest",
        "",
        f"- Items in feed: **{len(final_items)}** / {MAX_ITEMS}",
        f"- Fetched: {last_run['fetched']} unique, {last_run['unseen']} unseen, "
        f"{last_run['scored']} scored, {last_run['kept']} kept, {last_run['failed']} failed",
        f"- Sources: {len(health) - len(degraded)} ok, {len(degraded)} degraded",
    ]
    if last_run.get("note"):
        lines.append(f"- Note: {last_run['note']}")
    if degraded:
        lines += ["", "| Source | Reason |", "| --- | --- |"]
        lines += [f"| {h['name']} | {h['reason']} |" for _, h in degraded]
    with open(path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    base = normalize_base(os.environ.get("WORKER_SYNC_URL", ""))
    secret = os.environ.get("SYNC_SECRET", "").strip()
    if not secret:
        log.error("SYNC_SECRET is not set; refusing to run")
        return 1
    api_key = curation.api_key_from_env()
    system_prompt = curation.load_taste_profile(ROOT / "taste_profile.md")
    started = now_iso()

    try:
        live = fetch_live(base)
    except (requests.RequestException, ValueError, RuntimeError) as exc:
        log.error("cannot read live feed (%s); aborting so nothing is overwritten", exc.__class__.__name__)
        return 1

    live_items = [i for i in live["items"] if isinstance(i, dict) and i.get("id")]
    live_ids = {i["id"] for i in live_items}
    prev_meta = live.get("metadata") if isinstance(live.get("metadata"), dict) else {}
    prev_sources = prev_meta.get("sources") if isinstance(prev_meta.get("sources"), dict) else {}
    seen = [s for s in prev_meta.get("seen", []) if isinstance(s, str)]
    known = set(seen) | live_ids

    # 1-2. Fetch sources with per-source health tracking.
    health: dict[str, dict[str, Any]] = {}
    candidates: dict[str, dict[str, Any]] = {}
    for src in load_sources():
        sid = src["id"]
        try:
            raw = fetch_source(src)
            if not raw:
                raise FetchError("returned 0 items")
            for item in raw:
                candidates.setdefault(item["id"], item)
            health[sid] = {"name": src["name"], "status": "ok", "reason": "", "updated_at": now_iso(), "items": len(raw)}
            log.info("ok        %-26s %3d items", sid, len(raw))
        except FetchError as exc:
            reason = str(exc)
        except Exception as exc:  # any unexpected parser/network bug must not kill the run
            reason = f"unexpected {exc.__class__.__name__}"
        else:
            continue
        carried = sum(1 for i in live_items if i.get("source_id") == sid)
        health[sid] = {
            "name": src["name"],
            "status": "degraded",
            "reason": f"{reason}; kept {carried} earlier items",
            "updated_at": now_iso(),
            "items": carried,
        }
        log.warning("degraded  %-26s %s", sid, reason)

    # 3. Delta-only: score only what the live feed has never seen.
    unseen = [i for i in candidates.values() if i["id"] not in known]
    unseen.sort(key=sort_key, reverse=True)
    to_score = unseen[:MAX_NEW_PER_RUN]
    log.info("fetched %d unique, %d unseen, scoring %d", len(candidates), len(unseen), len(to_score))

    kept: list[dict[str, Any]] = []
    scored: list[str] = []
    failed: list[str] = []
    curation_note = ""
    if to_score and api_key:
        kept, scored, failed = curation.curate(to_score, system_prompt, api_key)
        log.info("curated: %d kept, %d dropped, %d failed", len(kept), len(scored) - len(kept), len(failed))
    elif to_score:
        curation_note = "GROQ_API_KEY missing; new items were not scored"
        log.warning(curation_note)

    # 4. Hotlink og:image metadata for kept items that lack a thumbnail.
    added = now_iso()
    lookups = 0
    for item in kept:
        item.setdefault("added_at", added)
        if item.get("youtube_id") or item.get("thumbnail") or lookups >= MAX_OG_LOOKUPS:
            continue
        lookups += 1
        og = find_og_image(item["url"])
        if og:
            item["thumbnail"] = og

    # 5. Merge: live items (incl. carried-forward ones) + newly kept items.
    merged: dict[str, dict[str, Any]] = {i["id"]: i for i in live_items}
    for item in kept:
        merged.setdefault(item["id"], item)

    # Re-read right before writing so manual drops made during this run survive.
    try:
        fresh = fetch_live(base)
        for item in fresh["items"]:
            if isinstance(item, dict) and item.get("manual") and item.get("id") and item["id"] not in merged:
                merged[item["id"]] = item
    except (requests.RequestException, ValueError, RuntimeError) as exc:
        log.error("cannot re-read live feed before sync (%s); aborting", exc.__class__.__name__)
        return 1

    final_items = cap(list(merged.values()))
    payload = {
        "items": final_items,
        "metadata": {
            "sources": health,
            "seen": merge_seen(seen, scored),
            "last_run": {
                "started_at": started,
                "finished_at": now_iso(),
                "fetched": len(candidates),
                "unseen": len(unseen),
                "scored": len(scored),
                "kept": len(kept),
                "failed": len(failed),
                "note": curation_note,
            },
        },
    }

    resp = requests.post(
        f"{base}/api/sync",
        headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"},
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        timeout=TIMEOUT,
    )
    if resp.status_code != 200:
        log.error("sync failed: HTTP %s", resp.status_code)
        return 1
    log.info("synced %d items (%d degraded sources)", len(final_items),
             sum(1 for h in health.values() if h["status"] == "degraded"))
    write_step_summary(health, final_items, payload["metadata"]["last_run"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
