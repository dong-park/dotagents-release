#!/usr/bin/env python3
"""Merge the repo's shared pi settings into this machine's ~/.pi/agent/settings.json.

The repo file holds only what every machine shares. The machine's file also holds what pi
writes for itself there: the default model, changelog versions. Shared keys win; `packages`
keeps the repo's list first and any package installed only on this machine after it.
A settings.json that is still the old link into the repo becomes a real file with what it showed.
"""

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path


# Dropped from every machine. pi-background: the repo ships its own copy, and loading both would register the same tools twice.
# pi-hop, pi-cc-monitor: no longer used, and the extensions that supported them are gone from the repo.
DROPPED = {"npm:pi-background", "npm:pi-hop", "npm:pi-cc-monitor"}


def merge(shared, local):
    out = dict(local)
    for key, value in shared.items():
        if key == "packages":
            out[key] = list(value) + [p for p in local.get(key, []) if p not in value and p not in DROPPED]
        else:
            out[key] = value
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    target = args.target.absolute()
    try:
        shared = json.loads(args.source.read_text(encoding="utf-8"))
        local = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
    except (OSError, ValueError) as e:
        print(f"  ! pi settings: {e} (preserved)", file=sys.stderr)
        return 1
    want = merge(shared, local)
    if not target.is_symlink() and want == local and target.exists():
        return 0
    if args.check:
        why = "a link into the repo" if target.is_symlink() else "missing" if not target.exists() else "shared values differ"
        print(f"  ! pi settings: {target} is {why} — bash install.sh sync", file=sys.stderr)
        return 1
    if args.dry_run:
        print(f"  [dry-run] write {target}")
        return 0
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".settings.", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(want, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, target)
    print(f"  ✓ pi settings: {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
