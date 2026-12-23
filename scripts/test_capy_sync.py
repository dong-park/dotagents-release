#!/usr/bin/env python3
"""capy-sync.py 점검. 실행: python3 -m unittest scripts/test_capy_sync.py

임시 드라이브에서 돈다. 이 기기의 ~/.capy 는 건드리지 않는다.
"""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class CapySyncTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-capy-test-")
        self.addCleanup(self.temp.cleanup)
        self.drive = Path(self.temp.name) / "drive with spaces"
        self.drive.mkdir()
        self.env = {**os.environ, "HOME": self.temp.name, "CAPY_DRIVE": str(self.drive),
                    "TARGET": str(Path(self.temp.name) / ".claude"), "CC_DIR": str(ROOT)}

    def run_script(self, script, *args):
        return subprocess.run(["bash", str(ROOT / script), *args], env=self.env, capture_output=True, text=True)

    def sync(self, *args):
        return subprocess.run(["python3", str(ROOT / "scripts" / "capy-sync.py"), *args],
                              env=self.env, capture_output=True, text=True)

    def test_sync_copies_real_files_and_check_passes(self):
        self.assertEqual(self.sync("check").returncode, 1)
        r = self.sync("sync")
        self.assertEqual(r.returncode, 0, r.stderr)
        skill = self.drive / "skills" / "queue" / "SKILL.md"
        self.assertTrue(skill.is_file() and not skill.is_symlink())
        self.assertIn("## Capy에서", (self.drive / "AGENTS.md").read_text())
        self.assertTrue((self.drive / "rules" / "planning.md").is_file())
        self.assertFalse(list(self.drive.rglob("__pycache__")))
        self.assertEqual(self.sync("check").returncode, 0)

    def test_keeps_own_and_edited_files(self):
        agents = self.drive / "AGENTS.md"
        agents.write_text("mine\n")
        self.sync("sync")
        self.assertEqual(agents.read_text(), "mine\n")
        self.sync("remove")
        self.assertEqual(agents.read_text(), "mine\n")
        self.assertFalse((self.drive / "skills").exists())

    def test_force_backs_up(self):
        (self.drive / "AGENTS.md").write_text("mine\n")
        self.sync("sync", "--force")
        backups = list((self.drive / "dotagents-backup").rglob("AGENTS.md"))
        self.assertEqual([b.read_text() for b in backups], ["mine\n"])

    def test_dry_run_writes_nothing(self):
        self.sync("sync", "--dry-run")
        self.assertEqual(list(self.drive.iterdir()), [])

    def test_install_and_uninstall(self):
        args = ["--agents", "capy", "--components", "skills,instructions"]
        r = self.run_script("install.sh", *args)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue((self.drive / "AGENTS.md").is_file())
        self.assertEqual(self.run_script("install.sh", "--doctor", *args).returncode, 0)
        r = self.run_script("uninstall.sh", *args)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(list(self.drive.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
