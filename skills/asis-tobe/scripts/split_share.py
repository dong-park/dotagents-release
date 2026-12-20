#!/usr/bin/env python3
"""공유 spec 하나를 카드 N장씩 나눠 여러 장으로 찍는다. 카톡에서 눌러 보지 않아도 읽히게.

usage: split_share.py spec.json outdir [--per 3] [--cols 3]   # --per 6 이면 3열 2줄   # outdir/01.png, 02.png ...
범례는 그 장의 번호만 남기고, 제목에 (1/5)를 붙이고, 각주는 마지막 장에만 둔다.
"""
import json, math, os, pathlib, subprocess, sys

src = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2]).resolve()
per = int(sys.argv[sys.argv.index("--per") + 1]) if "--per" in sys.argv else 3
cols = int(sys.argv[sys.argv.index("--cols") + 1]) if "--cols" in sys.argv else min(per, 3)
spec = json.loads(src.read_text())
out.mkdir(parents=True, exist_ok=True)
cards, total = spec["cards"], math.ceil(len(spec["cards"]) / per)
render = pathlib.Path(__file__).with_name("render_share.py")

# 장마다 고르게: 10장이면 3·3·2·2 (마지막 장에 1장만 남지 않게)
sizes = [len(cards) // total + (1 if i < len(cards) % total else 0) for i in range(total)]
starts = [sum(sizes[:i]) for i in range(total)]
for i in range(total):
    chunk = [dict(c) for c in cards[starts[i]:starts[i] + sizes[i]]]
    nums = set()
    for c in chunk:
        if c.get("image"):
            c["image"] = str(src.parent / c["image"])
        nums |= {m["n"] for m in c.get("marks", [])}
        if c.get("text"):
            nums.add(c.get("text_n", c["n"]))
    part = {**spec, "cards": chunk, "legend": [l for l in spec.get("legend", []) if l["n"] in nums],
            "accent": f'{spec.get("accent", "")} {i + 1}/{total}'.strip()}
    if i < total - 1:
        part.pop("footnote", None)
    p = out / f"{i + 1:02d}.json"
    p.write_text(json.dumps(part, ensure_ascii=False, indent=1))
    subprocess.run([sys.executable, str(render), str(p)], check=True, env={**os.environ, "SHARE_COLS": str(cols)}, stdout=subprocess.DEVNULL)
    for ext in (".json", ".html", ".pdf"):
        p.with_suffix(ext).unlink()
    print(p.with_suffix(".png"))
