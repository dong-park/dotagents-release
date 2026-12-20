import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GLOBAL = ROOT / "global" / "AGENTS.md"
PI_NOTES = ROOT / "pi" / "pi-notes.md"


class BuildPiSystemTest(unittest.TestCase):
    """pi 는 global/AGENTS.md 를 다른 에이전트와 똑같이 받고, pi 전용 줄만 더 받는다."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-pi-system-test-")
        self.addCleanup(self.temp.cleanup)
        self.pi = Path(self.temp.name) / "pi agent"
        self.pi.mkdir()
        self.env = {**os.environ, "CC_DIR": str(ROOT), "PI_CODING_AGENT_DIR": str(self.pi)}

    def build(self, *flags):
        return subprocess.run(["bash", str(ROOT / "scripts" / "build-pi-system.sh"), *flags],
                              env=self.env, capture_output=True, text=True)

    def test_output_holds_global_and_pi_notes_once(self):
        r = self.build()
        self.assertEqual(r.returncode, 0, r.stderr)
        out = (self.pi / "APPEND_SYSTEM.md").read_text()
        self.assertEqual(out.count(GLOBAL.read_text()), 1)
        self.assertEqual(out.count(PI_NOTES.read_text()), 1)
        for heading in re.findall(r"^## .+$", GLOBAL.read_text(), re.M):
            self.assertEqual(out.count(heading + "\n"), 1, heading)

    def test_check_passes_after_build(self):
        self.build()
        r = self.build("--check")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
