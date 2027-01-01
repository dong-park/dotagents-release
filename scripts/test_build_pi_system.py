import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLOBAL = ROOT / "global" / "AGENTS.md"
PI_NOTES = ROOT / "pi" / "pi-notes.md"
PLANNING = ROOT / "rules" / "planning.md"
VERIFICATION = ROOT / "rules" / "verification.md"
MARKER = "<!-- dotagents 생성 파일: scripts/build-pi-system.sh 가 만든다. 직접 고치지 않는다. -->"
OFF = re.compile(r"^<!-- 큐 꺼 둠\n.*?^-->\n", re.M | re.S)


class BuildPiSystemTest(unittest.TestCase):
    """pi 는 global/AGENTS.md 를 다른 에이전트와 똑같이 받고, pi 전용 줄만 더 받는다."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-pi-system-test-")
        self.addCleanup(self.temp.cleanup)
        self.pi = Path(self.temp.name) / "pi agent"
        self.pi.mkdir()
        self.system = self.pi / "APPEND_SYSTEM.md"
        self.skill = self.pi / "skills" / "planning" / "SKILL.md"
        self.env = {**os.environ, "HOME": self.temp.name, "CC_DIR": str(ROOT), "PI_CODING_AGENT_DIR": str(self.pi)}

    def build(self, *flags):
        return subprocess.run(["bash", str(ROOT / "scripts" / "build-pi-system.sh"), *flags],
                              env=self.env, capture_output=True, text=True)

    def test_output_holds_global_and_pi_notes_once(self):
        r = self.build()
        self.assertEqual(r.returncode, 0, r.stderr)
        out = (self.pi / "APPEND_SYSTEM.md").read_text()
        self.assertEqual(out.count(OFF.sub("", GLOBAL.read_text())), 1)
        self.assertEqual(out.count(PI_NOTES.read_text()), 1)
        for heading in re.findall(r"^## .+$", GLOBAL.read_text(), re.M):
            self.assertEqual(out.count(heading + "\n"), 1, heading)

    def test_paused_queue_prompts_are_left_out(self):
        self.build()
        system, skill = self.system.read_text(), self.skill.read_text()
        for gone in ("큐 꺼 둠", "q add", "q propose", "q watch", "`queue` 스킬"):
            self.assertNotIn(gone, system)
            self.assertNotIn(gone, skill)
        for kept in ("## 8. 보드", "**주간 계획**", "**확인 범위**"):
            self.assertIn(kept, skill)
        self.assertIn("## 되돌리기 어려운 작업은 먼저 묻는다", system)

    def test_planning_skill_is_the_whole_source(self):
        self.build()
        skill = self.skill.read_text()
        self.assertTrue(skill.startswith("---\nname: planning\ndescription: "))
        self.assertEqual(skill.split(MARKER + "\n\n", 1)[1], OFF.sub("", PLANNING.read_text()))

    def test_system_holds_only_the_planning_core(self):
        self.build()
        system, source = self.system.read_text(), OFF.sub("", PLANNING.read_text())
        sections = {s[3]: s for s in re.split(r"^(?=## )", source, flags=re.M)[1:]}
        for n in "14":
            self.assertEqual(system.count(sections[n]), 1, n)
        self.assertEqual(system.count(sections["3"].split("기능이 아닌 작업은")[0]), 1)
        self.assertNotIn("| 비즈니스 개선 |", system)
        for n in "25678":
            self.assertNotIn(sections[n].splitlines()[0] + "\n", system)
        self.assertIn(OFF.sub("", VERIFICATION.read_text()), system)

    def test_section_references_resolve(self):
        self.build()
        texts = [self.system.read_text(), *(p.read_text() for p in (ROOT / "skills").glob("*/SKILL.md"))]
        refs = {n for t in texts for n in re.findall(r"planning\.md`? (\d+)절", t)}
        self.assertTrue(refs)
        for n in refs:
            self.assertRegex(self.skill.read_text(), rf"(?m)^## {n}\. ")

    def test_missing_section_stops_the_build(self):
        src = Path(self.temp.name) / "src"
        for d in ("global", "rules", "output-styles", "pi"):
            (src / d).mkdir(parents=True)
        for f in ("global/AGENTS.md", "rules/verification.md", "output-styles/easy.md", "pi/pi-notes.md"):
            (src / f).write_text((ROOT / f).read_text())
        (src / "rules/planning.md").write_text(PLANNING.read_text().replace("## 4. ", "## 9. "))
        self.env["CC_DIR"] = str(src)
        self.assertNotEqual(self.build().returncode, 0)
        self.assertFalse(self.system.exists())

    def test_planning_skill_is_only_for_pi(self):
        self.assertFalse((ROOT / "skills" / "planning").exists())

    def test_check_and_dry_run_cover_the_skill(self):
        self.assertIn(str(self.skill), self.build("--dry-run").stdout)
        self.assertFalse(self.skill.parent.parent.exists())
        self.build()
        self.skill.unlink()
        self.assertEqual(self.build("--check").returncode, 1)
        self.build()
        self.assertEqual(self.build("--check").returncode, 0)

    def test_own_skill_is_kept_unless_forced(self):
        self.skill.parent.mkdir(parents=True)
        self.skill.write_text("mine")
        self.assertEqual(self.build().returncode, 1)
        self.assertEqual(self.skill.read_text(), "mine")
        self.assertFalse(self.system.exists())
        self.assertEqual(self.build("--force").returncode, 0)
        self.assertIn(MARKER, self.skill.read_text())
        backups = list(self.skill.parent.glob("SKILL.md.pre-agent-skills-*"))
        self.assertEqual([b.read_text() for b in backups], ["mine"])

    def test_uninstall_removes_the_skill(self):
        flags = ["--components", "instructions", "--agents", "pi"]
        run = lambda s: subprocess.run(["bash", str(ROOT / s), *flags], env=self.env, capture_output=True, text=True)
        self.build()
        r = run("uninstall.sh")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(self.system.exists())
        self.assertFalse(self.skill.parent.exists())
        self.skill.parent.mkdir(parents=True)
        self.skill.write_text("mine")
        run("uninstall.sh")
        self.assertEqual(self.skill.read_text(), "mine")

    def test_check_passes_after_build(self):
        self.build()
        r = self.build("--check")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
