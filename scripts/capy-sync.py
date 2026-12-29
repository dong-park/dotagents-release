#!/usr/bin/env python3
"""Capy 개인 드라이브에 스킬과 전역 지침을 복사한다. install.sh·uninstall.sh 가 부른다.

드라이브는 파일을 동기화하므로 링크가 아니라 사본을 둔다. 넣은 파일과 해시는 .dotagents.json 에 적는다.
여기 적힌 파일만 고치고 지운다. 드라이브에서 손댄 파일은 --force 없이는 남긴다.
"""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ".dotagents.json"
SKIP = {"__pycache__", "node_modules", ".DS_Store"}
MARKER = "<!-- dotagents 생성 파일: scripts/capy-sync.py 가 만든다. 직접 고치지 않는다. -->"


def find_drive():
    if os.environ.get("CAPY_DRIVE"):
        drive = Path(os.environ["CAPY_DRIVE"])
        return drive if drive.is_dir() else None
    drives = sorted(p for p in (Path.home() / ".capy" / "drive").glob("user-*") if p.is_dir())
    if len(drives) > 1:
        sys.exit("capy: 개인 드라이브가 여러 개다. CAPY_DRIVE 로 하나를 고른다: " + ", ".join(map(str, drives)))
    return drives[0] if drives else None


def strip_off(text):
    """꺼 둔 지침(<!-- 큐 꺼 둠 … -->)은 넣지 않는다."""
    return re.sub(r"^<!-- 큐 꺼 둠\n.*?^-->\n", "", text, flags=re.M | re.S)


def wanted(components):
    files = {}
    if "skills" in components:
        for skill in sorted((ROOT / "skills").iterdir()):
            if skill.name.startswith("_") or skill.is_symlink() or not (skill / "SKILL.md").is_file():
                continue
            for f in sorted(skill.rglob("*")):
                rel = f.relative_to(ROOT)
                if f.is_file() and not f.is_symlink() and not SKIP.intersection(rel.parts):
                    files[rel.as_posix()] = f.read_bytes()
    if "instructions" in components:
        parts = [MARKER, strip_off((ROOT / "global" / "AGENTS.md").read_text()), (ROOT / "capy" / "capy-notes.md").read_text()]
        files["AGENTS.md"] = "\n\n".join(p.strip() for p in parts).encode() + b"\n"
        for name in ("planning.md", "verification.md"):
            files["rules/" + name] = strip_off((ROOT / "rules" / name).read_text()).encode()
    return files


def component_of(rel):
    return "skills" if rel.startswith("skills/") else "instructions"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["sync", "check", "remove"])
    ap.add_argument("--components", default="skills,instructions")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    components = set(args.components.split(",")) & {"skills", "instructions"}

    drive = find_drive()
    if drive is None:
        print("  → capy: 개인 드라이브 없음 — 건너뜀 (Capy 스레드 안에서 다시 돌린다)")
        return 0
    manifest = drive / MANIFEST
    owned = json.loads(manifest.read_text()) if manifest.is_file() else {}
    target = {} if args.mode == "remove" else wanted(components)

    changed, kept = [], []
    for rel in sorted(set(target) | {r for r in owned if component_of(r) in components}):
        dst = drive / rel
        data = target.get(rel)
        current = dst.read_bytes() if dst.is_file() else None
        ours = current is None or digest(current) == owned.get(rel)
        if data is not None and current == data:
            owned[rel] = digest(data)
            continue
        if not ours and not (args.force and data is not None):
            kept.append(rel)
            continue
        if data is None and current is None:
            owned.pop(rel, None)
            continue
        changed.append(rel)
        if args.mode == "check" or args.dry_run:
            continue
        if data is None:
            dst.unlink()
            owned.pop(rel, None)
            for parent in dst.parents:
                if parent == drive or any(parent.iterdir()):
                    break
                parent.rmdir()
            continue
        if not ours:
            backup = drive / "dotagents-backup" / time.strftime("%Y%m%d-%H%M%S") / rel
            backup.parent.mkdir(parents=True, exist_ok=True)
            backup.write_bytes(current)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        owned[rel] = digest(data)

    if args.mode != "check" and not args.dry_run:
        if owned:
            manifest.write_text(json.dumps(owned, indent=2, sort_keys=True) + "\n")
        else:
            manifest.unlink(missing_ok=True)

    for rel in kept:
        print(f"  ! capy: {drive / rel} 은(는) 직접 만들었거나 고친 파일이다 — 남긴다", file=sys.stderr)
    if args.mode == "check":
        if changed or kept:
            print(f"  ! capy: 원본과 다른 파일 {len(changed) + len(kept)}개", file=sys.stderr)
            return 1
        print(f"  ✓ capy: {drive} 최신")
        return 0
    prefix = "[dry-run] " if args.dry_run else ""
    print(f"  ✓ capy: {prefix}{drive} 파일 {len(changed)}개 {'제거' if args.mode == 'remove' else '갱신'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
