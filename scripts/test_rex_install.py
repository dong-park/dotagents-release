#!/usr/bin/env python3
"""tools/rex/install.sh 점검: rexboard 포크를 깔고, 업데이트 끝에 rexboard serve 를 다시 띄우고, 주소가 겹치는 rex 호스트를 경고한다.

실행: python3 -m unittest scripts/test_rex_install.py
임시 HOME 과 가짜 rex·rexboard 로 돈다. 이 기기의 Rex 설정은 건드리지 않는다.
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
FAKE = """#!/bin/sh
echo "$(basename "$0") $*" >> "$FAKE_LOG"
if [ "$(basename "$0")" = rex ] && [ "$1 $2 $3" = "hosts list --json" ]; then cat "$FAKE_HOSTS"; fi
if [ "$(basename "$0")" = rex ] && [ "$1 $2 $3" = "client ls --json" ]; then cat "$FAKE_CLIENTS"; fi
if [ "$(basename "$0")" = rex ] && [ "$1" = do ]; then cat "$FAKE_DO_OUT" >&2; exit 1; fi
"""


class RexInstallTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dotagents-rex-test-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.home = base / "home"
        self.home.mkdir()
        bin_dir = base / "bin"
        bin_dir.mkdir()
        for name in ("rex", "rexboard", "cargo"):
            (bin_dir / name).write_text(FAKE)
            (bin_dir / name).chmod(0o755)
        self.log = base / "calls.log"
        self.hosts = base / "hosts.json"
        self.clients = base / "clients.json"
        self.do_out = base / "do.txt"
        self.clients.write_text(json.dumps({"clients": []}))
        self.do_out.write_text("")
        self.env = {**os.environ, "HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home / ".config"),
                    "PATH": f"{bin_dir}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
                    "FAKE_LOG": str(self.log), "FAKE_HOSTS": str(self.hosts),
                    "FAKE_CLIENTS": str(self.clients), "FAKE_DO_OUT": str(self.do_out)}

    def run_install(self, hosts):
        self.hosts.write_text(json.dumps({"hosts": [{"host": h, "from": "home", "held": False} for h in hosts], "warnings": []}))
        r = subprocess.run(["bash", str(ROOT / "tools/rex/install.sh")], env=self.env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r, self.log.read_text().splitlines()

    def test_restarts_rexboard_serve(self):
        _, calls = self.run_install([])
        self.assertIn("rexboard serve --stop", calls)

    def test_installs_the_rexboard_fork_even_when_one_is_present(self):
        _, calls = self.run_install([])
        cargo = [c for c in calls if c.startswith("cargo install")]
        self.assertEqual(len(cargo), 1)
        self.assertIn("--git https://github.com/dong-park/rexboard --rev ", cargo[0])
        self.assertIn(f"--root {self.home}/.local", cargo[0])
        self.assertLess(calls.index(cargo[0]), calls.index("rexboard serve --stop"))

    def test_warns_hosts_sharing_an_endpoint(self):
        url = "https://mac-rex.example.ts.net"
        r, _ = self.run_install([{"label": "company", "endpoints": [url]},
                                 {"label": "macbook-pro", "endpoints": [url]},
                                 {"label": "studio", "endpoints": ["https://studio.example.ts.net"]}])
        out = r.stdout + r.stderr
        self.assertIn("company, macbook-pro", out)
        self.assertIn(url, out)
        self.assertNotIn("studio", out)

    def test_no_warning_without_duplicates(self):
        r, calls = self.run_install([{"label": "a", "endpoints": ["https://a"]}, {"label": "b", "endpoints": ["https://b"]}])
        self.assertNotIn("겹친다", r.stdout + r.stderr)
        self.assertFalse(any(c.startswith("rex hosts remove") for c in calls))

    def app(self, cid, state="connected"):
        return {"client_id": cid, "info": {"kind": "app", "name": "Rex"}, "connection_state": state}

    def run_check(self):
        r = subprocess.run(["bash", str(ROOT / "tools/rex/install.sh"), "--check-remote"], env=self.env, capture_output=True, text=True)
        return r, self.log.read_text().splitlines()

    def test_install_sends_no_action_to_the_app(self):
        self.clients.write_text(json.dumps({"clients": [self.app("client:live")]}))
        _, calls = self.run_install([])
        self.assertFalse(any(c.startswith("rex do") for c in calls))

    def test_check_does_not_install(self):
        self.clients.write_text(json.dumps({"clients": [self.app("client:live")]}))
        _, calls = self.run_check()
        self.assertNotIn("rexboard serve --stop", calls)
        self.assertFalse((self.home / ".config").exists())

    def test_warns_when_remote_control_is_off(self):
        self.clients.write_text(json.dumps({"clients": [self.app("client:live")]}))
        self.do_out.write_text("Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.\n")
        r, calls = self.run_check()
        self.assertEqual(r.returncode, 1)
        self.assertIn("Remote Control 이 꺼져", r.stderr)
        self.assertIn("rex do -C client:live session.select session_id=session:00000000-0000-0000-0000-000000000000", calls)

    def test_no_remote_control_warning_when_actions_are_accepted(self):
        self.clients.write_text(json.dumps({"clients": [self.app("client:live")]}))
        self.do_out.write_text("Error: no session session:00000000-0000-0000-0000-000000000000\n")
        r, _ = self.run_check()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("Remote Control 이 꺼져", r.stderr)

    def test_skips_disconnected_app_clients(self):
        self.clients.write_text(json.dumps({"clients": [self.app("client:dead", "disconnected")]}))
        self.do_out.write_text("Error: Rex.app is not accepting actions.\n")
        r, calls = self.run_check()
        self.assertFalse(any(c.startswith("rex do") for c in calls))
        self.assertNotIn("Remote Control 이 꺼져", r.stderr)


if __name__ == "__main__":
    unittest.main()
