"""Source fetchers: RSS/Atom, Reddit (OAuth with RSS fallback), YouTube (UULF).

Every fetcher returns a list of raw item dicts or raises FetchError with a
short, human-readable reason that is surfaced in the app's health panel.
"""
from __future__ import annotations

import html
import logging
import os
import re
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urljoin, urlsplit

import feedparser
import requests

from .canonical import canonicalize, item_id

log = logging.getLogger("ingest.sources")

USER_AGENT = os.environ.get(
    "REDDIT_USER_AGENT",
    "python:quiet-internet:v1.0 (personal reader; github-actions)",
)
BROWSER_UA = "Mozilla/5.0 (compatible; QuietInternetBot/1.0; +https://github.com/zerahlabs/Nointernet)"
TIMEOUT = 10
RETRY_STATUSES = (404, 429, 500, 502, 503, 504)
MAX_ENTRIES = 30


class FetchError(Exception):
    """A source failed in a way that should be shown as 'degraded'."""


# ---------- HTTP ----------

def http_get(url: str, *, headers: dict[str, str] | None = None, retries: int = 0,
             backoff: float = 3.0, retry_statuses: tuple[int, ...] = RETRY_STATUSES,
             timeout: float = TIMEOUT) -> requests.Response:
    hdrs = {"User-Agent": BROWSER_UA, "Accept": "*/*"}
    hdrs.update(headers or {})
    last_reason = "unknown error"
    for attempt in range(retries + 1):
        try:
            resp = requests.get(url, headers=hdrs, timeout=timeout, allow_redirects=True)
        except requests.Timeout:
            last_reason = "timeout"
        except requests.RequestException as exc:
            last_reason = f"network error ({exc.__class__.__name__})"
        else:
            if resp.status_code == 200:
                return resp
            last_reason = f"HTTP {resp.status_code}"
            if resp.status_code not in retry_statuses:
                raise FetchError(last_reason)
        if attempt < retries:
            sleep_for = backoff * (2 ** attempt)
            log.info("retrying %s in %.0fs (%s)", urlsplit(url).netloc, sleep_for, last_reason)
            time.sleep(sleep_for)
    raise FetchError(last_reason)


# ---------- helpers ----------

_TAG = re.compile(r"<[^>]+>")
_WS = re.compile(r"\s+")


def html_to_text(raw: str | None, limit: int = 600) -> str:
    if not raw:
        return ""
    text = html.unescape(_TAG.sub(" ", raw))
    return _WS.sub(" ", text).strip()[:limit]


def _iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _struct_iso(st: Any) -> str | None:
    if not st:
        return None
    try:
        return datetime(*st[:6], tzinfo=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    except (TypeError, ValueError):
        return None


def _raw_item(url: str, title: str, source: dict[str, Any], *, summary: str = "",
              published: str | None = None, thumbnail: str | None = None,
              images: list[str] | None = None, youtube_id: str | None = None,
              body: str = "", kind: str | None = None,
              source_type: str | None = None) -> dict[str, Any] | None:
    if not url or not title:
        return None
    canon = canonicalize(url)
    stype = source_type or source.get("source_type") or source.get("type") or "rss"
    if stype not in ("rss", "reddit", "youtube", "linkedin", "news", "manual"):
        stype = "rss"
    safe_imgs: list[str] = []
    for candidate in ([thumbnail] if thumbnail else []) + (images or []):
        if isinstance(candidate, str) and candidate.startswith("https://") and len(candidate) <= 500:
            if candidate not in safe_imgs and len(safe_imgs) < 4:
                safe_imgs.append(candidate)
    if not kind:
        if youtube_id:
            kind = "video"
        elif stype == "reddit" and safe_imgs and _is_direct_image(url):
            kind = "photo"
        elif stype in ("reddit", "linkedin"):
            kind = "post"
        else:
            kind = "article"
    item: dict[str, Any] = {
        "id": item_id(canon),
        "url": canon,
        "title": html_to_text(title, 300),
        "summary": html_to_text(summary, 600),
        "source": source["name"],
        "source_id": source["id"],
        "source_type": stype,
        "kind": kind,
        "category": source.get("category", "Tech"),
        "published_at": published,
    }
    if body:
        item["body"] = html_to_text(body, 2000)
    if stype == "reddit":
        item["tag"] = "Reddit"
    elif stype == "linkedin":
        item["tag"] = "LinkedIn"
    elif stype == "news":
        item["tag"] = "News"
    if safe_imgs:
        item["thumbnail"] = safe_imgs[0]
        if len(safe_imgs) > 1 or kind == "photo":
            item["images"] = safe_imgs
    if youtube_id:
        item["youtube_id"] = youtube_id
    return item


_IMG_EXT = re.compile(r"\.(?:jpg|jpeg|png|webp|gif)(?:\?|$)", re.IGNORECASE)


def _is_direct_image(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    if host in ("i.redd.it", "i.imgur.com"):
        return True
    return bool(_IMG_EXT.search(url))


def _entry_images(entry: Any) -> list[str]:
    imgs: list[str] = []
    for media in entry.get("media_thumbnail", []) or []:
        u = media.get("url")
        if u and u.startswith("https://"):
            imgs.append(u)
    for media in entry.get("media_content", []) or []:
        u = media.get("url")
        mtype = str(media.get("type") or "")
        medium = str(media.get("medium") or "")
        if u and u.startswith("https://") and (medium == "image" or mtype.startswith("image/") or _is_direct_image(u)):
            imgs.append(u)
    for enc in entry.get("enclosures", []) or []:
        u = enc.get("href") or enc.get("url")
        etype = str(enc.get("type") or "")
        if u and u.startswith("https://") and etype.startswith("image/"):
            imgs.append(u)
    return imgs[:4]


def _entries_to_items(entries: list[Any], source: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for e in entries[:MAX_ENTRIES]:
        link = e.get("link") or ""
        published = _struct_iso(e.get("published_parsed") or e.get("updated_parsed"))
        imgs = _entry_images(e)
        item = _raw_item(link, e.get("title", ""), source,
                         summary=e.get("summary") or e.get("description") or "",
                         published=published, thumbnail=imgs[0] if imgs else None,
                         images=imgs)
        if item:
            out.append(item)
    return out


# ---------- RSS / Atom ----------

def fetch_rss(source: dict[str, Any]) -> list[dict[str, Any]]:
    resp = http_get(source["url"], retries=1, backoff=2.0)
    parsed = feedparser.parse(resp.content)
    if not parsed.entries:
        reason = "no items" + (" (malformed XML)" if parsed.bozo else "")
        raise FetchError(reason)
    return _entries_to_items(parsed.entries, source)


# ---------- Reddit ----------

_reddit_token: dict[str, Any] = {}


def _reddit_access_token() -> str | None:
    client_id = os.environ.get("REDDIT_CLIENT_ID", "").strip()
    secret = os.environ.get("REDDIT_CLIENT_SECRET", "").strip()
    if not client_id or not secret:
        return None
    cached = _reddit_token
    if cached.get("token") and cached.get("expires", 0) > time.time() + 60:
        return cached["token"]
    try:
        resp = requests.post(
            "https://www.reddit.com/api/v1/access_token",
            auth=(client_id, secret),
            data={"grant_type": "client_credentials"},
            headers={"User-Agent": USER_AGENT},
            timeout=TIMEOUT,
        )
        resp.raise_for_status()
        body = resp.json()
        token = body["access_token"]
    except (requests.RequestException, KeyError, ValueError) as exc:
        log.warning("reddit oauth unavailable: %s", exc.__class__.__name__)
        return None
    _reddit_token.update({"token": token, "expires": time.time() + float(body.get("expires_in", 3600))})
    return token


def _reddit_json(source: dict[str, Any], token: str) -> list[dict[str, Any]]:
    url = f"https://oauth.reddit.com/r/{source['subreddit']}/hot?limit=25&raw_json=1"
    resp = http_get(url, headers={"Authorization": f"bearer {token}", "User-Agent": USER_AGENT},
                    retries=1, backoff=3.0, retry_statuses=(429, 500, 502, 503, 504))
    try:
        children = resp.json()["data"]["children"]
    except (ValueError, KeyError, TypeError) as exc:
        raise FetchError("unexpected Reddit JSON") from exc
    out: list[dict[str, Any]] = []
    for child in children[:MAX_ENTRIES]:
        d = child.get("data", {})
        if d.get("stickied") or d.get("over_18"):
            continue
        link = d.get("url_overridden_by_dest") or d.get("url") or ""
        if d.get("is_self") or not link.startswith("http"):
            link = "https://www.reddit.com" + d.get("permalink", "")
        published = _iso(d.get("created_utc"))
        imgs: list[str] = []
        if _is_direct_image(link) and link.startswith("https://"):
            imgs.append(link)
        else:
            thumb = d.get("thumbnail") or ""
            if isinstance(thumb, str) and thumb.startswith("https://"):
                imgs.append(thumb)
        selftext = d.get("selftext", "") or ""
        item = _raw_item(link, d.get("title", ""), source, summary=selftext[:600],
                         body=selftext[:2000], published=published,
                         thumbnail=imgs[0] if imgs else None, images=imgs,
                         kind="photo" if _is_direct_image(link) else "post",
                         source_type="reddit")
        if item:
            out.append(item)
    return out


def fetch_reddit(source: dict[str, Any]) -> list[dict[str, Any]]:
    """OAuth JSON first; falls back to the public .rss feed on 403/429/any failure."""
    token = _reddit_access_token()
    if token:
        try:
            items = _reddit_json(source, token)
            if items:
                return items
            log.info("reddit json empty for r/%s; trying rss", source["subreddit"])
        except FetchError as exc:
            log.info("reddit json failed for r/%s (%s); falling back to rss", source["subreddit"], exc)
    rss_url = f"https://www.reddit.com/r/{source['subreddit']}/.rss"
    resp = http_get(rss_url, headers={"User-Agent": USER_AGENT}, retries=1, backoff=3.0)
    parsed = feedparser.parse(resp.content)
    if not parsed.entries:
        raise FetchError("no items in rss")
    return _entries_to_items(parsed.entries, source)


# ---------- YouTube ----------

def youtube_playlist_url(channel_id: str) -> str:
    """UULF… = uploads playlist filtered to long-form videos (no Shorts)."""
    if not re.fullmatch(r"UC[A-Za-z0-9_-]{22}", channel_id):
        raise FetchError("invalid channel_id (expected UC…)")
    return ("https://www.youtube.com/feeds/videos.xml?playlist_id="
            f"UULF{channel_id[2:]}")


def fetch_youtube(source: dict[str, Any]) -> list[dict[str, Any]]:
    url = youtube_playlist_url(source["channel_id"])
    resp = http_get(url, retries=3, backoff=3.0)
    parsed = feedparser.parse(resp.content)
    if not parsed.entries:
        raise FetchError("no videos in feed")
    out: list[dict[str, Any]] = []
    for e in parsed.entries[:MAX_ENTRIES]:
        vid = e.get("yt_videoid") or ""
        link = e.get("link") or (f"https://www.youtube.com/watch?v={vid}" if vid else "")
        if not vid:
            m = re.search(r"[?&]v=([A-Za-z0-9_-]{11})", link)
            vid = m.group(1) if m else ""
        if not vid:
            continue
        thumb = None
        for media in e.get("media_thumbnail", []) or []:
            thumb = media.get("url")
            break
        item = _raw_item(link, e.get("title", ""), source,
                         summary=e.get("summary", "") or "",
                         published=_struct_iso(e.get("published_parsed")),
                         thumbnail=thumb or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                         youtube_id=vid)
        if item:
            item["category"] = "Video"
            out.append(item)
    if not out:
        raise FetchError("no usable videos")
    return out


FETCHERS = {"rss": fetch_rss, "news": fetch_rss, "linkedin": fetch_rss, "reddit": fetch_reddit, "youtube": fetch_youtube}


def fetch_source(source: dict[str, Any]) -> list[dict[str, Any]]:
    fetcher = FETCHERS.get(source.get("type", ""))
    if fetcher is None:
        raise FetchError(f"unknown source type {source.get('type')!r}")
    return fetcher(source)


# ---------- og:image hotlinking (metadata only, never downloaded) ----------

_OG = re.compile(
    r"""<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)["']"""
    r"""|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:image|twitter:image)["']""",
    re.IGNORECASE,
)


def find_og_image(page_url: str) -> str | None:
    """Reads only the first ~96 KB of an article's HTML to find its og:image URL."""
    try:
        with requests.get(page_url, headers={"User-Agent": BROWSER_UA, "Accept": "text/html"},
                          timeout=6, stream=True, allow_redirects=True) as resp:
            if resp.status_code != 200 or "html" not in resp.headers.get("content-type", ""):
                return None
            buf = b""
            for chunk in resp.iter_content(chunk_size=8192):
                buf += chunk
                if b"</head>" in buf.lower() or len(buf) > 96 * 1024:
                    break
    except requests.RequestException:
        return None
    m = _OG.search(buf.decode("utf-8", "ignore"))
    if not m:
        return None
    candidate = html.unescape(m.group(1) or m.group(2) or "").strip()
    absolute = urljoin(resp.url, candidate)
    return absolute if absolute.startswith("https://") and len(absolute) <= 500 else None
