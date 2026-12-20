#!/usr/bin/env python3
"""install.sh·uninstall.sh 의 instructions 구성 요소 점검.

실행: python3 -m unittest scripts/test_install_instructions.py
임시 HOME 에서 돌린다. 이 기기의 ~/.claude 는 건드리지 않는다.
"""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
ONLY = ["--components", "instructions", "--agents", "claude"]
LINE = "@dotagents-global.md"


class InstallInstructionsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-install-test-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home with spaces"
        self.home.mkdir()
        self.target = self.home / ".claude"
        self.env = {**os.environ, "HOME": str(self.home), "TARGET": str(self.target),
                    "CURSOR_DIR": str(self.home / ".cursor"), "CC_DIR": str(ROOT)}

    def sh(self, script, *flags):
        return subprocess.run(["bash", str(ROOT / script), *ONLY, *flags],
                              env=self.env, capture_output=True, text=True)

    def assert_linked(self):
        self.assertEqual(os.readlink(self.target / "rules"), str(ROOT / "rules"))
        self.assertEqual(os.readlink(self.target / "dotagents-global.md"), str(ROOT / "global" / "AGENTS.md"))
        for name in ("planning.md", "verification.md"):
            self.assertTrue((self.target / "rules" / name).is_file(), name)

    def import_lines(self):
        return (self.target / "CLAUDE.md").read_text().splitlines().count(LINE)

    def backups(self):
        return [p for p in self.target.iterdir() if ".pre-agent-skills-" in p.name]

    def test_fresh_install_links_and_imports(self):
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assert_linked()
        self.assertEqual(self.import_lines(), 1)

    def test_repeat_adds_nothing(self):
        self.sh("install.sh")
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assert_linked()
        self.assertEqual(self.import_lines(), 1)
        self.assertEqual(self.backups(), [])

    def test_keeps_device_claude_md(self):
        self.target.mkdir()
        (self.target / "CLAUDE.md").write_text("기기 전용 지침")  # 끝에 줄바꿈이 없다
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual((self.target / "CLAUDE.md").read_text(), "기기 전용 지침\n" + LINE + "\n")

    def test_keeps_device_rules_by_default(self):
        (self.target / "rules").mkdir(parents=True)
        (self.target / "rules" / "local.md").write_text("local")
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse((self.target / "rules").is_symlink(), "기본은 기기 것을 남긴다")
        self.assertEqual((self.target / "rules" / "local.md").read_text(), "local")
        self.assertEqual(self.backups(), [])
        self.assertIn("남긴다", r.stderr)

    def test_force_backs_up_device_rules(self):
        (self.target / "rules").mkdir(parents=True)
        (self.target / "rules" / "local.md").write_text("local")
        r = self.sh("install.sh", "--force")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assert_linked()
        self.assertEqual(len(self.backups()), 1)
        self.assertEqual((self.backups()[0] / "local.md").read_text(), "local")

    def test_dry_run_changes_nothing(self):
        r = self.sh("install.sh", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(str(self.target / "rules"), r.stdout)
        self.assertIn(LINE, r.stdout)
        # --dry-run 은 ~/.claude 폴더조차 만들지 않는다.
        self.assertFalse(self.target.exists(), list(self.target.iterdir()) if self.target.exists() else None)

    def test_doctor_fails_before_and_passes_after(self):
        before = self.sh("install.sh", "--doctor")
        self.assertNotEqual(before.returncode, 0)
        self.assertIn("claude:", before.stderr)
        self.sh("install.sh")
        after = self.sh("install.sh", "--doctor")
        self.assertEqual(after.returncode, 0, after.stdout + after.stderr)
        (self.target / "CLAUDE.md").write_text("")  # 줄이 빠지면 잡아낸다
        self.assertNotEqual(self.sh("install.sh", "--doctor").returncode, 0)

    def test_uninstall_removes_links_and_line(self):
        self.target.mkdir()
        (self.target / "CLAUDE.md").write_text("기기 전용 지침\n")
        self.sh("install.sh")
        self.assert_linked()
        r = self.sh("uninstall.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(os.path.lexists(self.target / "rules"))
        self.assertFalse(os.path.lexists(self.target / "dotagents-global.md"))
        self.assertEqual((self.target / "CLAUDE.md").read_text(), "기기 전용 지침\n")
        self.assertTrue((ROOT / "rules" / "planning.md").is_file())  # 레포 원본은 남는다

    def test_instructions_is_a_default_component(self):
        default = re.search(r'^COMPONENTS="([^"]*)"', (ROOT / "install.sh").read_text(), re.M).group(1)
        self.assertIn("instructions", default.split(","))
        tui = (ROOT / "tools" / "dotagents" / "dotagents.mjs").read_text()
        self.assertRegex(tui, r'\{ id: "instructions", label: "[^"]+", on: true \}')


class CodexInstructionsTest(unittest.TestCase):
    """Codex 는 @불러오기가 없다. ~/.codex/AGENTS.md 를 global/AGENTS.md 에 바로 건다."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-codex-test-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home with spaces"
        self.home.mkdir()
        self.codex = self.home / ".codex"
        self.md = self.codex / "AGENTS.md"
        self.env = {**os.environ, "HOME": str(self.home), "TARGET": str(self.home / ".claude"),
                    "CURSOR_DIR": str(self.home / ".cursor"), "CC_DIR": str(ROOT)}

    def sh(self, script, *flags):
        return subprocess.run(["bash", str(ROOT / script), "--components", "instructions",
                               "--agents", "codex", *flags],
                              env=self.env, capture_output=True, text=True)

    def backups(self):
        return [p for p in self.codex.iterdir() if p.name.startswith("AGENTS.md.pre-agent-skills-")]

    def test_install_links_agents_md(self):
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(os.readlink(self.md), str(ROOT / "global" / "AGENTS.md"))

    def test_keeps_device_agents_md_by_default(self):
        self.codex.mkdir()
        self.md.write_text("기기 전용 지침")
        self.sh("install.sh")
        self.assertFalse(self.md.is_symlink())
        self.assertEqual(self.md.read_text(), "기기 전용 지침")
        self.assertEqual(self.backups(), [])

    def test_force_backs_up_device_agents_md(self):
        self.codex.mkdir()
        self.md.write_text("기기 전용 지침")
        self.sh("install.sh", "--force")
        self.assertEqual(os.readlink(self.md), str(ROOT / "global" / "AGENTS.md"))
        self.assertEqual([b.read_text() for b in self.backups()], ["기기 전용 지침"])

    def test_repeat_adds_no_backup(self):
        self.sh("install.sh")
        r = self.sh("install.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.backups(), [])

    def test_dry_run_changes_nothing(self):
        r = self.sh("install.sh", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(str(self.md), r.stdout)
        self.assertFalse(os.path.lexists(self.md))

    def test_doctor_fails_before_and_passes_after(self):
        before = self.sh("install.sh", "--doctor")
        self.assertNotEqual(before.returncode, 0)
        self.assertIn("AGENTS.md", before.stderr)
        self.sh("install.sh")
        after = self.sh("install.sh", "--doctor")
        self.assertEqual(after.returncode, 0, after.stdout + after.stderr)

    def test_uninstall_removes_link_only(self):
        self.sh("install.sh")
        r = self.sh("uninstall.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(os.path.lexists(self.md))
        self.assertTrue((ROOT / "global" / "AGENTS.md").is_file())


class SkillsShSkillTest(unittest.TestCase):
    """skills.sh 가 깐 스킬은 ~/.agents/skills 에 진짜 폴더가 있고 레포 skills/ 엔 그쪽 링크만 있다.
    install.sh 는 이 스킬을 건드리지 않는다. 건드리면 두 링크가 서로를 가리킨다."""

    NAME = "zz-skillssh-test"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-skillssh-test-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home with spaces"
        self.real = self.home / ".agents" / "skills" / self.NAME
        self.real.mkdir(parents=True)
        (self.real / "SKILL.md").write_text("---\nname: zz\n---\n")
        self.repo_link = ROOT / "skills" / self.NAME
        os.symlink(self.real, self.repo_link)
        self.addCleanup(self.repo_link.unlink)
        self.env = {**os.environ, "HOME": str(self.home), "TARGET": str(self.home / ".claude"),
                    "CURSOR_DIR": str(self.home / ".cursor"), "CC_DIR": str(ROOT)}

    def sh(self, *flags):
        return subprocess.run(["bash", str(ROOT / "install.sh"), "--components", "skills",
                               "--agents", "codex,grok", *flags],
                              env=self.env, capture_output=True, text=True)

    def test_force_install_keeps_real_folder(self):
        r = self.sh("--force")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.real.is_symlink())
        self.assertTrue((self.real / "SKILL.md").is_file())

    def test_install_does_not_link_into_other_agents(self):
        self.sh()
        for root in (".codex", ".grok"):
            self.assertFalse(os.path.lexists(self.home / root / "skills" / self.NAME), root)

    def test_doctor_does_not_report_it(self):
        self.sh()
        r = self.sh("--doctor")
        self.assertNotIn(self.NAME, r.stdout + r.stderr)


class OutsideSkillTest(SkillsShSkillTest):
    """ego 앱처럼 다른 도구가 자기 폴더에 스킬을 두고, 레포 skills/ 와 에이전트 스킬 폴더에 그쪽 링크를 건다.
    install.sh 는 이 스킬도 건드리지 않고, doctor 는 그 링크를 문제로 보지 않는다."""

    NAME = "zz-outside-test"

    def setUp(self):
        super().setUp()
        self.repo_link.unlink()
        real = self.home / ".local" / "share" / "ego" / "skills"
        real.parent.mkdir(parents=True)
        self.real.rename(real)
        self.real = real
        os.symlink(self.real, self.repo_link)
        self.grok = self.home / ".grok" / "skills" / self.NAME
        self.grok.parent.mkdir(parents=True)
        os.symlink(self.real, self.grok)

    def test_tool_link_stays(self):
        self.sh("--force")
        self.assertEqual(os.readlink(self.grok), str(self.real))

    def test_install_does_not_link_into_other_agents(self):
        self.sh()
        self.assertFalse(os.path.lexists(self.home / ".codex" / "skills" / self.NAME))


if __name__ == "__main__":
    unittest.main()
