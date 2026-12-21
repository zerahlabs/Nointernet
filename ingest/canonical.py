"""Canonical URL + stable item id.

MUST stay identical to canonicalize() in worker/index.js. The Worker
re-canonicalizes every synced URL, so any drift would create duplicates.
"""
import hashlib
import re
from urllib.parse import unquote_plus, urlsplit

TRACKING_PARAM = re.compile(r"^(utm_.*|ref|fbclid|amp|gclid)$", re.IGNORECASE)


def canonicalize(raw: str) -> str:
    parts = urlsplit(raw.strip())
    host = (parts.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    path = parts.path.rstrip("/")
    query = []
    for seg in parts.query.split("&"):
        if not seg:
            continue
        key = unquote_plus(seg.split("=", 1)[0])
        if not TRACKING_PARAM.match(key):
            query.append(seg)
    return f"https://{host}{path}" + (f"?{'&'.join(query)}" if query else "")


def item_id(canonical_url: str) -> str:
    return hashlib.sha256(canonical_url.encode("utf-8")).hexdigest()[:16]
