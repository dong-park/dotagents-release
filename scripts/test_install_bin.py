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

@unittest.skipUnless(os.uname().sysname == "Darwin", "launchd 넘겨받기는 macOS 만")
class Q2HandoverTest(unittest.TestCase):
    """q2d 데몬을 설치하면 예전 q2d 데몬과 q·q2·q2d 링크를 넘겨받는다. 데몬은 하나만 남는다."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-q2-test-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home"
        self.agents = self.home / "Library" / "LaunchAgents"
        self.agents.mkdir(parents=True)
        self.bin = self.home / ".local" / "bin"
        self.bin.mkdir(parents=True)
        self.old_code = Path(self.temp.name) / "old-agent"
        for rel in ("tools/q/q", "tools/q2/q2", "tools/q2/q2d"):
            (self.old_code / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.old_code / rel).write_text("#!/bin/sh\n")
        for name, rel in (("q", "tools/q/q"), ("q2", "tools/q2/q2"), ("q2d", "tools/q2/q2d")):
            os.symlink(self.old_code / rel, self.bin / name)
        self.old_plist = self.agents / "com.agent-env.q2d.plist"
        self.old_plist.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
            '<key>Label</key><string>com.agent-env.q2d</string><key>ProgramArguments</key>'
            f'<array><string>node</string><string>{self.old_code}/tools/q2/q2d.mjs</string></array>'
            '</dict></plist>\n')
        self.other = self.agents / "com.example.other.plist"
        self.other.write_text('<plist version="1.0"><dict><key>Label</key><string>com.example.other</string></dict></plist>\n')
        self.log = Path(self.temp.name) / "launchctl.log"
        fake = Path(self.temp.name) / "launchctl"
        fake.write_text(f'#!/bin/sh\necho "$*" >> "{self.log}"\nexit 0\n')
        fake.chmod(0o755)
        self.env = {**os.environ, "HOME": str(self.home), "TARGET": str(self.home / ".claude"),
                    "CURSOR_DIR": str(self.home / ".cursor"), "CC_DIR": str(ROOT), "LAUNCHCTL": str(fake)}

    def install(self):
        return subprocess.run(["bash", str(ROOT / "install.sh"), "--components", "bin,q2", "--agents", "claude"],
                              env=self.env, capture_output=True, text=True)

    def test_takes_over_old_daemon_and_links(self):
        r = self.install()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        calls = self.log.read_text()
        self.assertIn("bootout gui/", calls)
        self.assertIn("/com.agent-env.q2d", calls)
        self.assertFalse(self.old_plist.exists())
        self.assertTrue(Path(str(self.old_plist) + ".off").exists())
        self.assertTrue(self.other.exists(), "q2d 가 아닌 에이전트는 건드리지 않는다")
        self.assertTrue((self.agents / "com.dotagents.q2d.plist").exists())
        self.assertIn("bootstrap gui/", calls)
        for name, rel in (("q", "tools/q/q"), ("q2", "tools/q2/q2"), ("q2d", "tools/q2/q2d")):
            self.assertEqual(os.readlink(self.bin / name), str(ROOT / rel), name)
            backups = [p for p in self.bin.iterdir() if p.name.startswith(name + ".pre-agent-skills-")]
            self.assertEqual(len(backups), 1, f"{name} 예전 링크를 남긴다")
            self.assertEqual(os.readlink(backups[0]), str(self.old_code / rel))

    def test_repeat_keeps_one_daemon(self):
        self.install()
        r = self.install()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        plists = sorted(p.name for p in self.agents.iterdir() if p.suffix == ".plist")
        self.assertEqual(plists, ["com.dotagents.q2d.plist", "com.example.other.plist"])
        self.assertEqual(len([p for p in self.bin.iterdir() if ".pre-agent-skills-" in p.name]), 3, "다시 돌려도 백업을 더 만들지 않는다")


if __name__ == "__main__":
    unittest.main()
