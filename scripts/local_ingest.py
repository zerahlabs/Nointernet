"""Run live ingestion against the local Wrangler dev server (http://localhost:8787).

Usage:
    python scripts/local_ingest.py           # fetches real RSS, Reddit, News & YouTube
    python scripts/local_ingest.py --seed    # also seeds sample editable personal/LinkedIn/photo posts
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def load_dev_vars() -> dict[str, str]:
    vars_path = ROOT / ".dev.vars"
    out: dict[str, str] = {}
    if not vars_path.exists():
        return out
    for raw in vars_path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def seed_default_prefs(base: str, drop_secret: str) -> None:
    resp = requests.get(f"{base}/api/prefs", timeout=10)
    if resp.status_code != 200:
        return
    prefs = resp.json()
    if prefs.get("sources"):
        return
    src_data = json.loads((ROOT / "ingest" / "sources.json").read_text(encoding="utf-8"))
    sources = src_data.get("sources", [])
    current_brand = prefs.get("brand") or ""
    requests.put(
        f"{base}/api/prefs",
        headers={"Authorization": f"Bearer {drop_secret}", "Content-Type": "application/json"},
        json={
            "brand": "My Personal Internet" if current_brand in ("", "Quiet Internet") else current_brand,
            "sources": sources,
            "include_keywords": prefs.get("include_keywords") or ["ai", "engineering", "design", "india", "open source"],
            "mute_keywords": prefs.get("mute_keywords") or [],
            "taste_note": "Focus on useful deep dives, real news, thoughtful Reddit/LinkedIn posts, and long-form explainers.",
        },
        timeout=10,
    )


def seed_sample_posts(base: str, drop_secret: str) -> None:
    samples = [
        {
            "title": "Welcome to your personal internet",
            "body": (
                "Everything here is yours to edit, pin, delete, or organize.\n\n"
                "• Hit + to compose a text note, photo post, video, or drop a Reddit / LinkedIn / news link.\n"
                "• Hit Edit on any card to rewrite the headline, add your own notes, change tags, or swap photos.\n"
                "• Hit Sources (⚙) to add your favorite subreddits, news RSS feeds, YouTube channels, and mute keywords."
            ),
            "category": "Deep Read",
            "tag": "Personal",
            "kind": "text",
            "source": "My Space",
            "pinned": True,
        },
    ]
    for post in samples:
        requests.post(
            f"{base}/api/post",
            headers={"Authorization": f"Bearer {drop_secret}", "Content-Type": "application/json"},
            json=post,
            timeout=10,
        )


def main() -> int:
    env_vars = load_dev_vars()
    base = os.environ.get("WORKER_SYNC_URL") or env_vars.get("WORKER_SYNC_URL") or "http://localhost:8787"
    sync_secret = os.environ.get("SYNC_SECRET") or env_vars.get("SYNC_SECRET") or ""
    drop_secret = os.environ.get("DROP_SECRET") or env_vars.get("DROP_SECRET") or ""
    if not sync_secret:
        print("Missing SYNC_SECRET in .dev.vars or environment.", file=sys.stderr)
        return 1

    groq_key = os.environ.get("GROQ_API_KEY") or env_vars.get("GROQ_API_KEY") or ""
    os.environ["WORKER_SYNC_URL"] = base
    os.environ["SYNC_SECRET"] = sync_secret
    if groq_key:
        os.environ["GROQ_API_KEY"] = groq_key
    else:
        os.environ.setdefault("INGEST_ALLOW_UNSCORED", "1")
    os.environ.setdefault("INGEST_MAX_PER_SOURCE", "3")

    if drop_secret:
        seed_default_prefs(base, drop_secret)
        if "--seed" in sys.argv:
            seed_sample_posts(base, drop_secret)

    from ingest import run as ingest_run
    return ingest_run.main()


if __name__ == "__main__":
    raise SystemExit(main())
