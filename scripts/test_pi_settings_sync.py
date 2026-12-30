#!/usr/bin/env python3
# python3 scripts/test_pi_settings_sync.py
# pi 설정을 레포 공통값과 기기별 값으로 나눠 합치는지 본다.
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("pi-settings-sync.py")


class PiSettingsSync(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.source = self.tmp / "repo-settings.json"
        self.target = self.tmp / "agent" / "settings.json"
        self.source.write_text(json.dumps({"packages": ["npm:a", "npm:b"], "theme": "dark-quiet", "hideThinkingBlock": True}))

    def run_sync(self, *extra):
        return subprocess.run([sys.executable, str(SCRIPT), "--source", str(self.source), "--target", str(self.target), *extra],
                              capture_output=True, text=True)

    def read(self):
        return json.loads(self.target.read_text())

    def test_new_machine_gets_shared_values(self):
        self.assertEqual(self.run_sync().returncode, 0)
        self.assertFalse(self.target.is_symlink())
        self.assertEqual(self.read(), {"packages": ["npm:a", "npm:b"], "theme": "dark-quiet", "hideThinkingBlock": True})

    def test_package_the_repo_copies_is_dropped(self):
        self.target.parent.mkdir()
        self.target.write_text(json.dumps({"packages": ["npm:pi-background", "npm:pi-hop", "npm:pi-cc-monitor", "npm:local-only"]}))
        self.assertEqual(self.run_sync().returncode, 0)
        self.assertEqual(self.read()["packages"], ["npm:a", "npm:b", "npm:local-only"])

    def test_local_values_stay_and_shared_values_win(self):
        self.target.parent.mkdir()
        self.target.write_text(json.dumps({"defaultProvider": "openai-codex", "defaultModel": "gpt-6.2-sol", "lastChangelogVersion": "1.6.0",
                                           "theme": "old", "packages": ["npm:b", "npm:local-only"]}))
        self.assertEqual(self.run_sync().returncode, 0)
        got = self.read()
        self.assertEqual((got["defaultProvider"], got["defaultModel"], got["lastChangelogVersion"]), ("openai-codex", "gpt-6.2-sol", "1.6.0"))
        self.assertEqual(got["theme"], "dark-quiet", "a shared value overrides the machine's")
        self.assertEqual(got["packages"], ["npm:a", "npm:b", "npm:local-only"], "repo packages first, a package installed only here is kept")

    def test_old_symlink_becomes_a_file_with_its_values(self):
        old = self.tmp / "old-repo-settings.json"
        old.write_text(json.dumps({"defaultModel": "deepseek", "packages": ["npm:a"]}))
        self.target.parent.mkdir()
        self.target.symlink_to(old)
        self.assertEqual(self.run_sync().returncode, 0)
        self.assertFalse(self.target.is_symlink(), "the link is replaced by a real file")
        self.assertEqual(self.read()["defaultModel"], "deepseek", "what the link showed stays")
        self.assertEqual(json.loads(old.read_text()), {"defaultModel": "deepseek", "packages": ["npm:a"]}, "the old link target is not touched")

    def test_check_reports_drift_without_writing(self):
        self.target.parent.mkdir()
        self.target.write_text(json.dumps({"theme": "old"}))
        r = self.run_sync("--check")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.read(), {"theme": "old"})
        self.run_sync()
        self.assertEqual(self.run_sync("--check").returncode, 0)

    def test_broken_local_file_is_preserved(self):
        self.target.parent.mkdir()
        self.target.write_text("{broken")
        self.assertNotEqual(self.run_sync().returncode, 0)
        self.assertEqual(self.target.read_text(), "{broken")


if __name__ == "__main__":
    unittest.main()
