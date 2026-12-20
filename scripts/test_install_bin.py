#!/usr/bin/env python3
"""install.sh·uninstall.sh 의 bin 구성 요소 점검: ~/.local/bin/term 링크.

실행: python3 -m unittest scripts/test_install_bin.py
임시 HOME 에서 돈다. 이 기기의 ~/.local/bin 은 건드리지 않는다.
"""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
ONLY = ["--components", "bin", "--agents", "claude"]


class InstallBinTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-bin-test-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home with spaces"
        self.home.mkdir()
        self.term = self.home / ".local" / "bin" / "term"
        self.env = {**os.environ, "HOME": str(self.home), "TARGET": str(self.home / ".claude"),
                    "CURSOR_DIR": str(self.home / ".cursor"), "CC_DIR": str(ROOT)}

    def sh(self, script, *flags):
        return subprocess.run(["bash", str(ROOT / script), *ONLY, *flags],
                              env=self.env, capture_output=True, text=True)

    def test_sync_links_term_and_it_runs(self):
        r = self.sh("install.sh", "sync")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(os.readlink(self.term), str(ROOT / "tools" / "term" / "term"))
        # 링크로 불러도 term.mjs 를 찾는다
        h = subprocess.run([str(self.term), "help"], env=self.env, capture_output=True, text=True)
        self.assertEqual(h.returncode, 0, h.stderr)

    def test_repeat_is_idempotent(self):
        self.sh("install.sh")
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(p.name for p in self.term.parent.iterdir()), ["dotagents", "q2", "q2d", "term"])

    def test_doctor_fails_before_and_passes_after(self):
        self.assertNotEqual(self.sh("install.sh", "--doctor").returncode, 0)
        self.sh("install.sh")
        after = self.sh("install.sh", "--doctor")
        self.assertEqual(after.returncode, 0, after.stdout + after.stderr)

    def test_uninstall_removes_link(self):
        self.sh("install.sh")
        r = self.sh("uninstall.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(os.path.lexists(self.term))
        self.assertTrue((ROOT / "tools" / "term" / "term").is_file())

    def test_sync_links_q2_commands(self):
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        for name in ("q2", "q2d"):
            self.assertEqual(os.readlink(self.term.parent / name), str(ROOT / "tools" / "q2" / name))

    def test_q2_is_a_default_component(self):
        for script in ("install.sh", "uninstall.sh"):
            default = re.search(r'^COMPONENTS="([^"]*)"', (ROOT / script).read_text(), re.M).group(1)
            self.assertIn("q2", default.split(","), script)

    def test_bin_is_a_default_component(self):
        default = re.search(r'^COMPONENTS="([^"]*)"', (ROOT / "install.sh").read_text(), re.M).group(1)
        self.assertIn("bin", default.split(","))
        default = re.search(r'^COMPONENTS="([^"]*)"', (ROOT / "uninstall.sh").read_text(), re.M).group(1)
        self.assertIn("bin", default.split(","))


if __name__ == "__main__":
    unittest.main()
