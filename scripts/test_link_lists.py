#!/usr/bin/env python3
"""install.sh 와 uninstall.sh 가 같은 링크 목록을 쓰는지 본다. 어긋나면 되돌리기가 링크를 남긴다."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]


def links(script, name):
    m = re.search(rf'^{name}="([^"]*)"', (ROOT / script).read_text(), re.M)
    return sorted(m.group(1).split()) if m else None


class LinkListsTest(unittest.TestCase):
    def test_lists_match(self):
        for name in ("PI_LINKS", "BIN_LINKS"):
            with self.subTest(name=name):
                self.assertIsNotNone(links("install.sh", name))
                self.assertEqual(links("install.sh", name), links("uninstall.sh", name))

    def test_every_pi_link_exists_in_repo(self):
        for p in links("install.sh", "PI_LINKS"):
            self.assertTrue((ROOT / "pi" / p).exists(), p)


if __name__ == "__main__":
    unittest.main()
