import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "scripts" / "claude-config-sync.py"


class ClaudeConfigSyncTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="claude-config-test-")
        self.addCleanup(self.temp.cleanup)
        self.target = Path(self.temp.name) / "target with spaces"

    def sync(self, *flags):
        return subprocess.run(["python3", str(HELPER), "--source", str(ROOT), "--target", str(self.target), *flags], capture_output=True, text=True)

    def test_fresh_and_repeat(self):
        self.assertEqual(self.sync().returncode, 0)
        self.assertEqual(self.sync().returncode, 0)
        self.assertEqual(self.sync("--check").returncode, 0)
        settings = json.loads((self.target / "settings.json").read_text())
        self.assertEqual(settings["outputStyle"], "easy")
        self.assertEqual(len(settings["hooks"]["SubagentStart"]), 1)
        self.assertEqual((self.target / "CLAUDE.md").read_text().count("@dotagents-global.md"), 1)
        self.assertTrue((self.target / "output-styles" / "easy.md").is_symlink())

    def test_preserves_existing_configuration(self):
        self.target.mkdir()
        (self.target / "CLAUDE.md").write_text("Custom instructions\n")
        styles = self.target / "output-styles"
        styles.mkdir()
        (styles / "mine.md").write_text("mine")
        settings = {"outputStyle": "mine", "model": "mine", "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "true"}]}]}}
        (self.target / "settings.json").write_text(json.dumps(settings))
        result = self.sync()
        self.assertNotEqual(result.returncode, 0)
        saved = json.loads((self.target / "settings.json").read_text())
        self.assertEqual(saved["outputStyle"], "mine")
        self.assertEqual(saved["hooks"]["Stop"], settings["hooks"]["Stop"])
        self.assertEqual(saved["model"], "mine")
        self.assertEqual((styles / "mine.md").read_text(), "mine")
        self.assertIn("Custom instructions\n", (self.target / "CLAUDE.md").read_text())

    def test_conflicting_links_are_not_imported_or_selected(self):
        self.target.mkdir()
        (self.target / "dotagents-global.md").write_text("other")
        (self.target / "output-styles").mkdir()
        (self.target / "output-styles" / "easy.md").write_text("other")
        self.assertNotEqual(self.sync().returncode, 0)
        self.assertFalse((self.target / "CLAUDE.md").exists())
        self.assertNotIn("outputStyle", json.loads((self.target / "settings.json").read_text()))

    def test_invalid_settings_do_not_change_anything(self):
        self.target.mkdir()
        (self.target / "settings.json").write_text("{invalid")
        self.assertNotEqual(self.sync().returncode, 0)
        self.assertEqual(list(self.target.iterdir()), [self.target / "settings.json"])
        self.assertEqual((self.target / "settings.json").read_text(), "{invalid")

    def test_dry_run_does_not_create_target(self):
        self.assertEqual(self.sync("--dry-run").returncode, 0)
        self.assertFalse(self.target.exists())
        # install.sh 도 --dry-run 이면 ~/.claude·~/.cursor 를 만들지 않는다. 두 자리를 다 본다(install.sh 의 claude·cursor 단계).
        cursor = Path(self.temp.name) / "cursor with spaces"
        env = dict(os.environ, TARGET=str(self.target), CURSOR_DIR=str(cursor))
        result = subprocess.run(["bash", str(ROOT / "install.sh"), "--agents", "claude,cursor", "--components", "claude-config", "--dry-run"], env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.target.exists())
        self.assertFalse(cursor.exists())

    def test_doctor_reports_missing_commands(self):
        self.assertEqual(self.sync().returncode, 0)
        path = self.target / "settings.json"
        settings = json.loads(path.read_text())
        settings["statusLine"] = {"type": "command", "command": "/nonexistent/command"}
        path.write_text(json.dumps(settings))
        result = self.sync("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing command /nonexistent/command", result.stderr)


if __name__ == "__main__":
    unittest.main()
