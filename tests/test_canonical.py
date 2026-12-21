"""Canonical URL + id must match worker/index.js (see tests/canonical.test.mjs)."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ingest.canonical import canonicalize, item_id  # noqa: E402

FIXTURES = json.loads((Path(__file__).parent / "fixtures" / "canonical.json").read_text(encoding="utf-8"))


class CanonicalTests(unittest.TestCase):
    def test_matches_shared_fixtures(self):
        for case in FIXTURES:
            with self.subTest(url=case["input"]):
                self.assertEqual(canonicalize(case["input"]), case["expected"])

    def test_id_is_stable_sixteen_hex(self):
        for case in FIXTURES:
            with self.subTest(url=case["input"]):
                ident = item_id(case["expected"])
                self.assertRegex(ident, r"^[a-f0-9]{16}$")
                self.assertEqual(ident, item_id(canonicalize(case["input"])))

    def test_tracking_variants_collapse_to_one_item(self):
        a = canonicalize("https://www.site.com/story/?utm_source=a")
        b = canonicalize("https://site.com/story?fbclid=zz#top")
        self.assertEqual(item_id(a), item_id(b))


if __name__ == "__main__":
    unittest.main()
