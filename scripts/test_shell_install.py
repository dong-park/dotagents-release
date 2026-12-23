#!/usr/bin/env python3
"""tools/shell/install.sh 와 uninstall.sh 의 shell 부분을 임시 HOME 에서 점검한다.

실행: python3 -m unittest scripts/test_shell_install.py
"""
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
MARK = "# dotagents shell"


class ShellInstallTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-shell-test-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.home = base / "home"
        (self.home / ".config").mkdir(parents=True)
        bin_dir = base / "bin"
        bin_dir.mkdir()
        (bin_dir / "starship").write_text("#!/bin/sh\n")
        (bin_dir / "starship").chmod(0o755)
        self.rc = self.home / ".zshrc"
        self.star = self.home / ".config/starship.toml"
        self.env = {**os.environ, "HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home / ".config"),
                    "CC_DIR": str(ROOT), "PATH": f"{bin_dir}:/usr/bin:/bin"}

    def sh(self, *args):
        r = subprocess.run(["bash", *map(str, args)], env=self.env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def install(self, *args):
        self.sh(ROOT / "tools/shell/install.sh", *args)

    def uninstall(self):
        self.sh(ROOT / "uninstall.sh", "--agents", "none", "--components", "shell")

    def test_keeps_personal_lines_below_and_is_idempotent(self):
        self.rc.write_text("alias mine=1\n")
        self.install()
        self.install()
        lines = self.rc.read_text().splitlines()
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].endswith(MARK))
        self.assertEqual(lines[1], "alias mine=1")
        self.assertEqual(self.star.resolve(), ROOT / "tools/shell/starship.toml")
        self.uninstall()
        self.assertEqual(self.rc.read_text(), "alias mine=1\n")
        self.assertFalse(self.star.is_symlink())

    def test_replaces_symlinks_without_touching_their_target_or_old_backups(self):
        target = self.home / "other-zshrc"
        target.write_text("alias other=1\n")
        self.rc.symlink_to(target)
        self.star.symlink_to(self.home / "missing.toml")
        old = self.home / ".zshrc.bak"
        old.write_text("old")
        self.install()
        self.assertFalse(self.rc.is_symlink())
        self.assertEqual(target.read_text(), "alias other=1\n")
        self.assertEqual(old.read_text(), "old")
        self.uninstall()
        self.assertEqual(os.readlink(self.rc), str(target))
        self.assertEqual(os.readlink(self.star), str(self.home / "missing.toml"))

    def test_dry_run_changes_nothing(self):
        self.rc.write_text("alias mine=1\n")
        self.install("--dry-run")
        self.assertEqual(self.rc.read_text(), "alias mine=1\n")
        self.assertFalse(self.star.is_symlink())


if __name__ == "__main__":
    unittest.main()
