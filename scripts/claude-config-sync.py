#!/usr/bin/env python3
"""Sync user-level Claude instructions without replacing unrelated settings."""

import argparse
import json
import os
from pathlib import Path
import shlex
import stat
import sys
import tempfile


# 사용자 settings.json에 더하는 훅. (이벤트, hooks/ 아래 파일) 한 줄에 하나. 기존 훅은 그대로 둔다.
MANAGED_HOOKS = [
    ("SubagentStart", "writing-style.sh"),
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    source, target = args.source.resolve(), args.target.absolute()
    errors = []

    def issue(message):
        print(f"  ! {message}", file=sys.stderr)
        errors.append(message)

    def link(src, dst):
        if not src.is_file():
            issue(f"source missing: {src}")
        elif dst.is_symlink() and dst.resolve() == src.resolve():
            return True
        elif dst.exists() or dst.is_symlink():
            issue(f"conflict: {dst} (preserved)")
        elif args.check:
            issue(f"missing: {dst}")
        elif args.dry_run:
            print(f"  [dry-run] link {dst} → {src}")
            return True
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.symlink_to(src)
            print(f"  ✓ linked {dst}")
            return True
        return False

    settings_path = target / "settings.json"
    try:
        if settings_path.is_symlink():
            raise ValueError("settings is a symlink; preserved")
        settings = json.loads(settings_path.read_text(encoding="utf-8")) if settings_path.exists() else {}
        if not isinstance(settings, dict):
            raise ValueError("expected JSON object")
        hooks = settings.get("hooks", {})
        if not isinstance(hooks, dict) or not all(isinstance(hooks.get(event, []), list) for event, _ in MANAGED_HOOKS):
            raise ValueError("invalid hooks structure")
    except (OSError, ValueError) as exc:
        issue(f"{settings_path}: invalid or unreadable settings ({exc})")
        return 1

    try:
        styles = sorted((source / "output-styles").glob("*.md"))
        if not styles:
            issue("output-styles/*.md missing")
        style_ok = False
        for style in styles:
            linked = link(style, target / "output-styles" / style.name)
            if style.name == "easy.md":
                style_ok = linked
        global_ok = link(source / "global" / "AGENTS.md", target / "dotagents-global.md")
        claude_md = target / "CLAUDE.md"
        import_line = "@dotagents-global.md"
        if claude_md.is_symlink():
            issue(f"{claude_md} is a symlink; add {import_line} manually")
        else:
            text = claude_md.read_text(encoding="utf-8") if claude_md.exists() else ""
            if import_line in text.splitlines():
                print(f"  ✓ {claude_md}: global import")
            elif not global_ok:
                issue("global import skipped: link unavailable")
            elif args.check:
                issue(f"{claude_md}: global import missing")
            elif args.dry_run:
                print(f"  [dry-run] append global import to {claude_md}")
            else:
                target.mkdir(parents=True, exist_ok=True)
                with claude_md.open("a", encoding="utf-8") as f:
                    f.write(("\n" if text and not text.endswith("\n") else "") + import_line + "\n")
                print(f"  ✓ added global import to {claude_md}")

        changed = False
        selected = settings.get("outputStyle")
        if selected == "easy":
            print("  ✓ user outputStyle: easy")
        elif selected is not None:
            issue(f"user outputStyle is {selected!r}; preserved")
        elif not style_ok:
            issue("easy style unavailable; selection skipped")
        elif args.check:
            issue("user outputStyle: easy not selected")
        else:
            settings["outputStyle"] = "easy"
            changed = True

        for event, name in MANAGED_HOOKS:
            hook_path = source / "hooks" / name
            hook_command = shlex.quote(str(hook_path))
            label = f"{event} {name}"
            groups = hooks.get(event, [])
            if not all(isinstance(group, dict) and isinstance(group.get("hooks", []), list) and all(isinstance(h, dict) for h in group.get("hooks", [])) for group in groups):
                issue(f"invalid {event} hook groups; preserved")
            elif not hook_path.is_file() or not os.access(hook_path, os.X_OK):
                issue(f"hook missing or not executable: {hook_path}")
            elif any(group.get("matcher") in (None, "", "*") and h.get("type") == "command" and h.get("command") == hook_command for group in groups for h in group.get("hooks", [])):
                print(f"  ✓ {label} hook")
            elif args.check:
                issue(f"{label} hook not registered")
            else:
                hooks.setdefault(event, []).append({"hooks": [{"type": "command", "command": hook_command}]})
                settings["hooks"] = hooks
                changed = True

        if changed and not args.check:
            if args.dry_run:
                print("  [dry-run] merge output style and writing hook into user settings")
            else:
                target.mkdir(parents=True, exist_ok=True)
                mode = stat.S_IMODE(settings_path.stat().st_mode) if settings_path.exists() else 0o600
                fd, tmp = tempfile.mkstemp(prefix=".settings.", dir=target)
                try:
                    os.fchmod(fd, mode)
                    with os.fdopen(fd, "w", encoding="utf-8") as f:
                        json.dump(settings, f, ensure_ascii=False, indent=2)
                        f.write("\n")
                        f.flush()
                        os.fsync(f.fileno())
                    os.replace(tmp, settings_path)
                finally:
                    if os.path.exists(tmp):
                        os.unlink(tmp)
                print("  ✓ merged user settings")

        if args.check:
            commands = []
            for event, event_groups in hooks.items():
                if not isinstance(event_groups, list):
                    issue(f"invalid hook groups: {event}")
                    continue
                for group in event_groups:
                    if not isinstance(group, dict) or not isinstance(group.get("hooks", []), list):
                        issue(f"invalid hook group: {event}")
                        continue
                    for hook in group.get("hooks", []):
                        if isinstance(hook, dict) and hook.get("type") == "command":
                            commands.append((f"hook {event}", hook.get("command", "")))
            status = settings.get("statusLine", {})
            if isinstance(status, dict) and status.get("type") == "command":
                commands.append(("statusLine", status.get("command", "")))
            for label, command in commands:
                try:
                    words = shlex.split(command)
                except (ValueError, TypeError):
                    continue
                if len(words) == 1 and words[0].startswith(("/", "~/")):
                    path = Path(words[0]).expanduser()
                    if not path.is_file():
                        issue(f"{label}: missing command {path}")
            print("  → complex shell commands, other config layers and other hooks are not verified")
    except (OSError, ValueError) as exc:
        issue(f"configuration sync failed: {exc}")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
