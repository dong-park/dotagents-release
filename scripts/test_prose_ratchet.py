#!/usr/bin/env python3
"""prose-ratchet.py 와 .githooks/pre-commit 점검.

실행: python3 -m unittest scripts/test_prose_ratchet.py
임시 git 리포와 그 워크트리를 만들어 훅이 경로를 기준선 키대로 세는지 본다.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SKILL = "skills/a/SKILL.md"
# 위반 2건: 50자 넘는 문장 하나, 지시어 하나.
TEXT = (
    "# a\n\n"
    "이 문장은 산문 래칫이 세는 오십 자 제한을 넘기려고 일부러 길게 늘여 쓴 시험용 문장이다.\n"
    "그것은 지시어다.\n"
)
LONG = "여기에 더한 이 문장도 산문 래칫이 세는 오십 자 제한을 넘기려고 일부러 길게 늘여 쓴 문장이다.\n"


def git(cwd, *args, env=None):
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True)


def clean_env():
    env = dict(os.environ)
    for k in [k for k in env if k.startswith("GIT_")]:
        env.pop(k)
    env.update(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    return env


class ProseRatchetWorktree(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.env = clean_env()
        self.main = self.tmp / "main"
        (self.main / "scripts").mkdir(parents=True)
        (self.main / ".githooks").mkdir()
        (self.main / "skills/a").mkdir(parents=True)
        shutil.copy(ROOT / "scripts/prose-ratchet.py", self.main / "scripts/prose-ratchet.py")
        shutil.copy(ROOT / ".githooks/pre-commit", self.main / ".githooks/pre-commit")
        (self.main / "scripts/prose-ratchet.json").write_text(json.dumps({SKILL: 2}))
        (self.main / SKILL).write_text(TEXT, encoding="utf-8")
        for args in (["init", "-q", "-b", "main"], ["config", "core.hooksPath", ".githooks"], ["add", "-A"], ["commit", "-qm", "init"]):
            r = git(self.main, *args, env=self.env)
            self.assertEqual(r.returncode, 0, r.stderr)
        self.wt = self.tmp / "wt"
        r = git(self.main, "worktree", "add", "-q", "-b", "wt", str(self.wt), env=self.env)
        self.assertEqual(r.returncode, 0, r.stderr)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def commit(self, repo, extra):
        with open(repo / SKILL, "a", encoding="utf-8") as f:
            f.write(extra)
        git(repo, "add", SKILL, env=self.env)
        return git(repo, "commit", "-qm", "edit", env=self.env)

    def test_check_with_git_dir_counts_repo_relative_path(self):
        env = dict(self.env, GIT_DIR=git(self.wt, "rev-parse", "--absolute-git-dir", env=self.env).stdout.strip())
        r = subprocess.run(["python3", "scripts/prose-ratchet.py", "--check", SKILL], cwd=self.wt, env=env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(f"{SKILL}: 2/2", r.stdout)

    def test_worktree_commit_with_old_violations_passes_hook(self):
        r = self.commit(self.wt, "짧은 줄.\n")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_worktree_commit_with_new_violation_is_blocked(self):
        r = self.commit(self.wt, LONG)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn(f"{SKILL}: 위반 3건, 기준선 2", r.stderr)

    def test_main_checkout_commit_with_old_violations_passes_hook(self):
        r = self.commit(self.main, "짧은 줄.\n")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_update_in_worktree_writes_worktree_baseline(self):
        env = dict(self.env, GIT_DIR=git(self.wt, "rev-parse", "--absolute-git-dir", env=self.env).stdout.strip())
        r = subprocess.run(["python3", "scripts/prose-ratchet.py", "--update", SKILL], cwd=self.wt, env=env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads((self.wt / "scripts/prose-ratchet.json").read_text()), {SKILL: 2})


if __name__ == "__main__":
    unittest.main()
