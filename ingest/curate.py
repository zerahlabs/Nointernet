"""Groq curation: scores unseen items against the taste profile.

Only items that are not already known are sent. Each batch returns, per item:
score (1-10), clean_title, summary (<=22 words), category (fixed list).
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any

import requests

log = logging.getLogger("ingest.curate")

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
PRIMARY_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b").strip() or "openai/gpt-oss-120b"
FALLBACK_MODEL = os.environ.get("GROQ_FALLBACK_MODEL", "qwen/qwen3.8-27b").strip() or "qwen/qwen3.8-27b"
BATCH_SIZE = 8
BATCH_DELAY_S = 6.0
RATE_LIMIT_BACKOFF_S = 15.0
TRANSIENT_BACKOFF_S = 5.0
REQUEST_TIMEOUT = 60
CATEGORIES = ("AI", "Tech", "Business", "World", "Video", "Deep Read")
MIN_SCORE = 6

OUTPUT_CONTRACT = """
Respond ONLY with a JSON object of this exact shape:
{"items": [{"id": "<id from input>", "score": <integer 1-10>,
  "clean_title": "<factual headline, max 120 chars>",
  "summary": "<one crisp sentence, max 22 words>",
  "category": "<one of: AI, Tech, Business, World, Video, Deep Read>"}]}
Return exactly one entry for every input id. No prose outside the JSON.
"""


class GroqUnavailable(Exception):
    """Raised when neither model can serve the request."""


class RateLimited(Exception):
    pass


class Transient(Exception):
    pass


def load_taste_profile(path: Path) -> str:
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        raise ValueError("taste profile is empty")
    return text + "\n\n" + OUTPUT_CONTRACT.strip()


def _chat(api_key: str, model: str, system: str, user: str, *, json_mode: bool = True) -> str:
    payload: dict[str, Any] = {
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    resp = requests.post(
        GROQ_URL,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json=payload,
        timeout=REQUEST_TIMEOUT,
    )
    if resp.status_code == 429 or "rate limit" in resp.text[:400].lower():
        raise RateLimited(model)
    if resp.status_code >= 500:
        raise Transient(f"HTTP {resp.status_code}")
    if resp.status_code == 400 and json_mode and "json_validate_failed" in resp.text:
        log.info("retrying %s without strict json_object mode", model)
        return _chat(api_key, model, system, user, json_mode=False)
    if resp.status_code != 200:
        detail = ""
        try:
            detail = str(resp.json().get("error", {}).get("message", ""))[:120]
        except ValueError:
            detail = resp.text[:120]
        raise GroqUnavailable(f"HTTP {resp.status_code} from {model}" + (f": {detail}" if detail else ""))
    try:
        return resp.json()["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError) as exc:
        raise Transient("malformed completion") from exc


def _complete(api_key: str, system: str, user: str) -> str:
    """Primary model; on 429 back off briefly and use the fallback model."""
    try:
        return _with_transient_retry(api_key, PRIMARY_MODEL, system, user)
    except RateLimited:
        log.warning("primary model rate-limited; backing off %.0fs then using %s",
                    RATE_LIMIT_BACKOFF_S, FALLBACK_MODEL)
        time.sleep(RATE_LIMIT_BACKOFF_S)
    try:
        return _with_transient_retry(api_key, FALLBACK_MODEL, system, user)
    except RateLimited as exc:
        raise GroqUnavailable("both models rate-limited") from exc


def _with_transient_retry(api_key: str, model: str, system: str, user: str) -> str:
    try:
        return _chat(api_key, model, system, user)
    except (Transient, requests.RequestException) as exc:
        log.info("transient Groq error on %s (%s); retrying once", model, exc.__class__.__name__)
        time.sleep(TRANSIENT_BACKOFF_S)
        try:
            return _chat(api_key, model, system, user)
        except requests.RequestException as exc2:
            raise GroqUnavailable(exc2.__class__.__name__) from exc2
        except Transient as exc2:
            raise GroqUnavailable(str(exc2)) from exc2


def _clamp_summary(text: str, max_words: int = 22) -> str:
    words = text.split()
    return " ".join(words[:max_words])


def _validate(entry: dict[str, Any]) -> dict[str, Any] | None:
    try:
        score = int(round(float(entry.get("score"))))
    except (TypeError, ValueError):
        return None
    score = max(1, min(10, score))
    title = re.sub(r"\s+", " ", str(entry.get("clean_title") or "")).strip()[:200]
    summary = _clamp_summary(re.sub(r"\s+", " ", str(entry.get("summary") or "")).strip())
    category = entry.get("category")
    if category not in CATEGORIES:
        category = "Tech"
    if not title:
        return None
    return {"score": score, "clean_title": title, "summary": summary, "category": category}


def score_batch(api_key: str, system: str, batch: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Returns {id: scored_fields}. Raises GroqUnavailable if the batch can't be scored."""
    payload = [{"id": i["id"], "source": i["source"], "title": i["title"],
                "summary": (i.get("summary") or "")[:300]} for i in batch]
    user = "Score these items:\n" + json.dumps(payload, ensure_ascii=False)
    content = _complete(api_key, system, user)
    raw = content.strip()
    if "{" in raw and not raw.startswith("{"):
        raw = raw[raw.index("{"):raw.rindex("}") + 1]
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise GroqUnavailable("model returned invalid JSON") from exc
    entries = data.get("items") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        raise GroqUnavailable("model response missing items[]")
    wanted = {i["id"] for i in batch}
    out: dict[str, dict[str, Any]] = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        eid = entry.get("id")
        if eid in wanted and eid not in out:
            fields = _validate(entry)
            if fields:
                out[eid] = fields
    return out


def curate(items: list[dict[str, Any]], system: str, api_key: str) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    """Scores unseen items.

    Returns (kept_items, scored_ids, failed_ids):
      kept_items  items with score >= MIN_SCORE, fully populated
      scored_ids  every id the model judged (kept or dropped) -> mark as seen
      failed_ids  ids in batches that failed -> NOT marked seen, retried next run
    """
    kept: list[dict[str, Any]] = []
    scored: list[str] = []
    failed: list[str] = []
    batches = [items[i:i + BATCH_SIZE] for i in range(0, len(items), BATCH_SIZE)]
    for n, batch in enumerate(batches):
        if n:
            time.sleep(BATCH_DELAY_S)
        try:
            results = score_batch(api_key, system, batch)
        except GroqUnavailable as exc:
            log.error("batch %d failed: %s", n + 1, exc)
            failed.extend(i["id"] for i in batch)
            continue
        for item in batch:
            fields = results.get(item["id"])
            if fields is None:
                # Model skipped it: treat as unscorable and do not retry forever.
                scored.append(item["id"])
                continue
            scored.append(item["id"])
            if fields["score"] < MIN_SCORE:
                continue
            merged = dict(item)
            merged.update(
                score=fields["score"],
                title=fields["clean_title"],
                summary=fields["summary"],
                category=fields["category"],
            )
            kept.append(merged)
    return kept, scored, failed


def api_key_from_env() -> str | None:
    key = os.environ.get("GROQ_API_KEY", "").strip()
    return key or None
