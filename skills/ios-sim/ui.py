import json, os, signal, subprocess, sys

signal.signal(signal.SIGPIPE, signal.SIG_DFL)

U = os.environ.get("U") or sys.argv[1]
r = subprocess.run(["axe", "describe-ui", "--udid", U], capture_output=True, text=True)
if r.returncode:
    sys.exit(r.stderr.strip())
d = json.loads(r.stdout)
seen = set()


def walk(n):
    t = n.get("type")
    l = (n.get("AXLabel") or n.get("AXValue") or "").replace("\n", " ")
    f = n.get("frame", {})
    kids = n.get("children", [])
    if l and t != "Group" and (t in ("Button", "StaticText", "Link", "TextField", "Image", "Heading") or not kids):
        x = round(f["x"] + f["width"] / 2)
        y = round(f["y"] + f["height"] / 2)
        if (t, l, x, y) not in seen:
            seen.add((t, l, x, y))
            print(f"{t:10} {f'{x},{y}':>9} {l[:80]}")
    for c in kids:
        walk(c)


for n in d if isinstance(d, list) else [d]:
    walk(n)
