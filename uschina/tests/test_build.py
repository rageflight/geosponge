import json
import tempfile
import unittest
from pathlib import Path

from uschina import build as b

SRC = b.HERE / "data_2026-12-22.json"


class BuildTest(unittest.TestCase):
    def test_score_scale(self):
        self.assertEqual(b.score([5, 5, 5]), 100)
        self.assertEqual(b.score([5, 0, 5]), 0)

    def test_page_contains_data(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "x.html"
            data = b.build(SRC, out)
            self.assertNotIn("/*DATA*/null", out.read_text(encoding="utf-8"))
        self.assertTrue(all(d["lo"] <= d["net"] <= d["hi"] for d in data["domains"]))

    def test_bad_scenarios_rejected(self):
        data = json.loads(SRC.read_text(encoding="utf-8"))
        data["scenarios"][0]["p"] += 1
        with self.assertRaises(ValueError):
            b.validate(data, [])


if __name__ == "__main__":
    unittest.main()
