"""End-to-end ingestion tests. The network is faked at the requests layer; the real
sources.json, taste_profile.md and run.main() are used unchanged."""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import requests  # noqa: E402

from ingest import curate, run  # noqa: E402
from ingest.canonical import canonicalize, item_id  # noqa: E402

BASE = "https://quiet.example.workers.dev"
RAFT_URL = "https://www.raft-site.dev/raft?utm_source=hn"
RSS_TMPL = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>{items}</channel></rss>'
ITEM_TMPL = (
    "<item><title>{t}</title><link>{l}</link><description>{d}</description>"
    "<pubDate>Mon, 21 Dec 2026 10:{m:02d}:00 GMT</pubDate></item>"
)


class Resp:
    def __init__(self, status=200, content=b"", payload=None):
        self.status_code = status
        self.content = content
        self.headers = {}
        self.url = ""
        self._payload = payload
        self.text = content.decode("utf-8", "ignore") if content else (json.dumps(payload) if payload is not None else "")

    def json(self):
        if self._payload is None:
            raise ValueError("no json body")
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(str(self.status_code))


def rss(items):
    body = "".join(ITEM_TMPL.format(t=t, l=l, d=d, m=i) for i, (t, l, d) in enumerate(items))
    return Resp(200, RSS_TMPL.format(items=body).encode())


class FakeInternet:
    """Routes every outbound request the pipeline makes."""

    def __init__(self, live_items, live_seen):
        self.live = {
            "schema": 1,
            "updated_at": "2026-12-20T00:00:00.000Z",
            "metadata": {"sources": {}, "seen": live_seen},
            "items": live_items,
        }
        self.sync_auth = None
        self.sync_payload = None
        self.models = []
        self.scored_ids = []
        self.rate_limit_once = True

    def get(self, url, **kwargs):
        if url == f"{BASE}/api/feed":
            return Resp(200, payload=self.live)
        if url.startswith("https://oauth.reddit.com/"):
            return Resp(403)
        if url == "https://www.reddit.com/r/programming/.rss":
            return Resp(403)
        if url == "https://www.reddit.com/r/MachineLearning/.rss":
            return rss([("Benchmarks for small models", "https://example-ml.org/bench", "primary data")])
        if "youtube.com/feeds" in url:
            return Resp(404)
        if "hnrss.org" in url:
            return rss([
                ("Engineering deep dive on RAFT", RAFT_URL, "Detailed walkthrough with measurements"),
                ("Shocking!!! You won't believe this low-effort list", "https://lists.example.org/top10/", "fluff"),
                ("Chip prices!!! Analysis of 2026 wafer data", "https://dup.example.net/a/", "primary data"),
            ])
        if "feeds.bbci.co.uk" in url:
            return rss([])
        if "feeds.arstechnica.com" in url:
            return rss([("Shared story across feeds", "https://shared.example.net/story", "same story")])
        if "blog.cloudflare.com" in url:
            return rss([("Shared story across feeds", "https://shared.example.net/story/?utm_medium=rss", "same story")])
        host = url.split("/")[2]
        return rss([(f"Story one from {host}", f"https://{host}/post-1", "body"),
                    (f"Story two from {host}", f"https://{host}/post-2", "body")])

    def post(self, url, **kwargs):
        if url == "https://www.reddit.com/api/v1/access_token":
            return Resp(200, payload={"access_token": "tok", "expires_in": 3600})
        if url == curate.GROQ_URL:
            body = kwargs["json"]
            user = body["messages"][1]["content"]
            sent = json.loads(user[user.index("["):])
            self.models.append(body["model"])
            self.scored_ids.extend(i["id"] for i in sent)
            if body["model"] == curate.PRIMARY_MODEL and self.rate_limit_once:
                self.rate_limit_once = False
                return Resp(429, payload={"error": {"message": "rate limit reached"}})
            out = []
            for i in sent:
                low = "low" in i["title"].lower() or "fluff" in i["summary"].lower()
                out.append({
                    "id": i["id"],
                    "score": 3 if low else 8,
                    "clean_title": i["title"].replace("!!!", ""),
                    "summary": "A short factual summary of the item.",
                    "category": "Tech",
                })
            return Resp(200, payload={"choices": [{"message": {"content": json.dumps({"items": out})}}]})
        if url == f"{BASE}/api/sync":
            self.sync_auth = kwargs["headers"]["Authorization"]
            self.sync_payload = json.loads(kwargs["data"].decode("utf-8"))
            return Resp(200, payload={"ok": True})
        raise AssertionError(f"unexpected POST {url}")


ENV = {
    "WORKER_SYNC_URL": BASE + "/",
    "SYNC_SECRET": "s3cret",
    "GROQ_API_KEY": "gk",
    "REDDIT_CLIENT_ID": "id",
    "REDDIT_CLIENT_SECRET": "sec",
}


def old_item(item_id_, url, title, source_id, published="2026-12-10T00:00:00.000Z"):
    return {"id": item_id_, "url": url, "title": title, "source": source_id, "source_id": source_id,
            "category": "Tech", "published_at": published, "added_at": published, "score": 7, "summary": "old"}


class PipelineTests(unittest.TestCase):
    def run_pipeline(self, live_items=(), live_seen=(), env=None):
        net = FakeInternet(list(live_items), list(live_seen))
        patches = [
            mock.patch.dict(os.environ, {**ENV, **(env or {})}),
            mock.patch("requests.get", side_effect=net.get),
            mock.patch("requests.post", side_effect=net.post),
            mock.patch("time.sleep", lambda s: None),
            mock.patch.object(run, "find_og_image", lambda url: None),
        ]
        for p in patches:
            p.start()
        try:
            rc = run.main()
        finally:
            for p in patches:
                p.stop()
        return rc, net

    def payload(self, net):
        self.assertIsNotNone(net.sync_payload, "pipeline did not sync")
        return net.sync_payload

    def test_sync_is_authenticated_with_the_sync_secret(self):
        rc, net = self.run_pipeline()
        self.assertEqual(rc, 0)
        self.assertEqual(net.sync_auth, "Bearer s3cret")

    def test_refuses_to_run_without_sync_secret(self):
        rc, net = self.run_pipeline(env={"SYNC_SECRET": ""})
        self.assertEqual(rc, 1)
        self.assertIsNone(net.sync_payload)

    def test_failing_sources_are_degraded_with_reason_and_timestamp(self):
        _, net = self.run_pipeline()
        health = self.payload(net)["metadata"]["sources"]
        self.assertEqual(health["hn"]["status"], "ok")
        self.assertEqual(health["reddit-programming"]["status"], "degraded")
        self.assertIn("HTTP 403", health["reddit-programming"]["reason"])
        self.assertEqual(health["yt-3blue1brown"]["status"], "degraded")
        self.assertIn("HTTP 404", health["yt-3blue1brown"]["reason"])
        self.assertTrue(health["yt-3blue1brown"]["updated_at"].endswith("Z"))

    def test_reddit_falls_back_to_rss_when_oauth_is_blocked(self):
        _, net = self.run_pipeline()
        health = self.payload(net)["metadata"]["sources"]
        self.assertEqual(health["reddit-machinelearning"]["status"], "ok")

    def test_zero_items_is_degraded_and_keeps_earlier_items(self):
        carried = old_item("a" * 16, "https://bbc.example/old", "Earlier BBC story", "bbc-world")
        _, net = self.run_pipeline(live_items=[carried])
        payload = self.payload(net)
        self.assertEqual(payload["metadata"]["sources"]["bbc-world"]["status"], "degraded")
        self.assertIn("no items", payload["metadata"]["sources"]["bbc-world"]["reason"])
        self.assertIn("a" * 16, {i["id"] for i in payload["items"]}, "earlier items must never be wiped")

    def test_low_signal_is_dropped_and_clickbait_stripped(self):
        _, net = self.run_pipeline()
        titles = [i["title"] for i in self.payload(net)["items"]]
        self.assertFalse(any("low-effort" in t or "Shocking" in t for t in titles))
        self.assertIn("Chip prices Analysis of 2026 wafer data", titles)
        self.assertTrue(all("!!!" not in t for t in titles))

    def test_model_falls_back_to_small_model_after_rate_limit(self):
        _, net = self.run_pipeline()
        self.assertEqual(net.models[:2], [curate.PRIMARY_MODEL, curate.FALLBACK_MODEL])

    def test_items_already_in_the_feed_are_never_rescored(self):
        raft_id = item_id(canonicalize(RAFT_URL))
        raft = old_item(raft_id, canonicalize(RAFT_URL), "Engineering deep dive on RAFT", "hn", "2026-12-20T00:00:00.000Z")
        _, net = self.run_pipeline(live_items=[raft], live_seen=["abcdef0123456789"])
        self.assertNotIn(raft_id, net.scored_ids, "known items must not spend Groq tokens again")
        payload = self.payload(net)
        self.assertEqual([i["id"] for i in payload["items"]].count(raft_id), 1)
        self.assertIn("abcdef0123456789", payload["metadata"]["seen"])

    def test_manual_saves_survive_a_run(self):
        manual = {"id": "f" * 16, "url": "https://linkedin.com/posts/x", "title": "My saved post",
                  "source": "linkedin.com", "source_id": "manual", "category": "Tech", "tag": "LinkedIn",
                  "manual": True, "published_at": "2026-12-21T01:00:00.000Z",
                  "added_at": "2026-12-21T01:00:00.000Z", "score": None}
        _, net = self.run_pipeline(live_items=[manual])
        self.assertIn("f" * 16, {i["id"] for i in self.payload(net)["items"]})

    def test_cross_feed_duplicates_collapse_to_one_item(self):
        _, net = self.run_pipeline()
        ids = [i["id"] for i in self.payload(net)["items"]]
        self.assertEqual(len(ids), len(set(ids)))
        shared = item_id(canonicalize("https://shared.example.net/story"))
        self.assertLessEqual(ids.count(shared), 1)

    def test_output_meets_the_feed_contract(self):
        _, net = self.run_pipeline()
        items = self.payload(net)["items"]
        self.assertLessEqual(len(items), 60)
        for i in items:
            self.assertTrue(i.get("manual") or (i.get("score") or 0) >= 6, i["title"])
            self.assertIn(i["category"], curate.CATEGORIES)
            self.assertLessEqual(len(i["summary"].split()), 22)
            self.assertTrue(i["url"].startswith("https://"))

    def test_youtube_uses_the_long_form_uploads_playlist(self):
        from ingest.sources import FetchError, youtube_playlist_url

        self.assertEqual(
            youtube_playlist_url("UCYO_jab_esuFRV4b17AJtAw"),
            "https://www.youtube.com/feeds/videos.xml?playlist_id=UULFYO_jab_esuFRV4b17AJtAw",
        )
        with self.assertRaises(FetchError):
            youtube_playlist_url("not-a-channel")

    def test_cap_keeps_every_manual_save(self):
        items = [{"id": f"{i:016x}", "published_at": f"2026-12-{(i % 28) + 1:02d}T00:00:00.000Z"} for i in range(70)]
        manual = {"id": "f" * 16, "manual": True, "published_at": "2020-01-01T00:00:00.000Z"}
        out = run.cap(items + [manual])
        self.assertEqual(len(out), 60)
        self.assertIn(manual, out)


if __name__ == "__main__":
    unittest.main()
