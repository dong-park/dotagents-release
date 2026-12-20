#!/usr/bin/env python3
"""카드 격자 이미지(번호 박스·상태·원문) + 두 단 범례 → PDF·PNG.

usage: python3 ~/.agents/skills/asis-tobe/scripts/render_share.py spec.json   # spec.pdf, spec.png 를 옆에 쓴다
"""
import base64, html, json, math, mimetypes, os, pathlib, subprocess, sys

e = html.escape
STATUS = {"done": ("반영됐어요", "#0a7a32"), "check": ("만들어서 확인 중", "#2f62c9"), "ask": ("의견 받는 중", "#c05a14")}
COLS = int(os.environ.get("SHARE_COLS", 5))  # 카톡에서 읽힐 크기면 3
W = 80 + COLS * 344 + (COLS - 1) * 40
CARD_H, FRAME_H = int(os.environ.get("SHARE_CARD_H", 900)), 660  # desc 를 붙이면 1040 쯤


def data_uri(p):
    return f"data:{mimetypes.guess_type(p)[0]};base64,{base64.b64encode(p.read_bytes()).decode()}"


def card(c, base):
    label, color = STATUS.get(c.get("status"), (c.get("pill", ""), c.get("pill_color", "#0b4a2f")))
    if c.get("image") and (base / c["image"]).exists():
        marks = "".join(
            f'<div class="mk" style="left:{m["x"]}%;top:{m["y"]}%;width:{m["w"]}%;height:{m["h"]}%">'
            f'<span{" style=left:4px;right:auto" if m.get("side") == "left" else ""}>{m["n"]}</span></div>' for m in c.get("marks", []))
        body = f'<div class="shot"><img src="{data_uri(base / c["image"])}">{marks}</div>'
    elif c.get("image"):
        # 이미지 파일이 없으면 회색 자리표시 박스로 그린다 (텍스트 카드 스타일 재사용)
        body = f'<div class="txt" style="height:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:center;text-align:center;background:#eee;color:#888;border-radius:18px">{e(c["image"])}<br>(이미지 없음)</div>'
    else:
        body = f'<div class="txt"><span class="dot">{c.get("text_n", c["n"])}</span>{c["text"]}</div>'
    quote = f'<div class="q">「{e(c["quote"])}」</div><div class="who">{e(c["who"])}</div>' if c.get("quote") else ""
    # desc: 카드 아래 설명. head 굵은 한 줄 + lines 짧은 줄들 + refs 작은 글씨
    if c.get("desc"):
        d = c["desc"]
        quote += (f'<div class="desc"><b>{e(d.get("head", ""))}</b>' + "".join(f"<p>{e(x)}</p>" for x in d.get("lines", []))
                  + (f'<small>{e(d["refs"])}</small>' if d.get("refs") else "") + "</div>")
    return (f'<div class="card"><div class="ct">{c["n"]} {e(c["title"])}</div>' +
            (f'<span class="pill" style="color:{color};border-color:{color}">{e(label)}</span>' if label else '<div style="height:14px"></div>') +
            f'<div class="frame">{body}</div>{quote}</div>')


def main():
    sp = pathlib.Path(sys.argv[1]).resolve()
    spec, base = json.loads(sp.read_text()), sp.parent
    rows = math.ceil(len(spec["cards"]) / COLS)
    legend = spec.get("legend", [])
    LCOLS = 1 if COLS <= 3 else 2
    height = 150 + rows * CARD_H + math.ceil(len(legend) / LCOLS) * 58 + 110
    leg = "".join(f'<div class="li"><span class="dot">{l["n"]}</span><b>{e(l["title"])}</b> — {e(l["body"])}</div>' for l in legend)
    doc = f"""<!doctype html><html><head><meta charset="utf-8"><style>
@page {{ size: {W}px {height}px; margin: 0; }}
body {{ margin: 0; padding: 40px 40px 0; font-family: "Apple SD Gothic Neo", sans-serif; color: #111; background: #fff; }}
h1 {{ font-size: 34px; margin: 0 0 8px; }} h1 em {{ color: #d0021b; font-style: normal; }}
.sub {{ font-size: 17px; color: #555; margin-bottom: 30px; }}
.grid {{ display: grid; grid-template-columns: repeat({COLS}, 1fr); column-gap: 40px; }}
.card {{ height: {CARD_H}px; }}
.ct {{ font-size: 19px; font-weight: 700; margin-bottom: 8px; }}
.pill {{ display: inline-block; font-size: 14px; font-weight: 700; border: 1.5px solid; border-radius: 14px; padding: 1px 9px; margin-bottom: 14px; }}
.frame {{ height: {FRAME_H}px; border: 3px solid #f2b8c0; border-radius: 26px; padding: 9px; overflow: hidden; background: #fff; }}
.shot {{ position: relative; border-radius: 18px; overflow: hidden; }}
.shot img {{ width: 100%; display: block; }}
.mk {{ position: absolute; border: 3px solid #d0021b; border-radius: 6px; }}
.mk span, .dot {{ display: inline-block; width: 34px; height: 34px; line-height: 34px; text-align: center; border-radius: 17px; background: #d0021b; color: #fff; font-weight: 700; font-size: 18px; }}
.mk span {{ position: absolute; right: 4px; top: 50%; margin-top: -17px; }}
.txt {{ padding: 30px 26px; font-size: 19px; line-height: 1.6; }} .txt .dot {{ margin-right: 10px; }}
.q {{ font-size: 15.5px; line-height: 1.5; margin-top: 14px; }}
.who {{ font-size: 14.5px; color: #666; margin-top: 2px; }}
.desc {{ margin-top: 16px; font-size: 16px; line-height: 1.55; }}
.desc b {{ display: block; font-size: 17.5px; margin-bottom: 6px; }}
.desc p {{ margin: 0 0 4px; color: #333; }}
.desc small {{ display: block; margin-top: 8px; font-size: 13.5px; color: #888; }}
.legend {{ display: grid; grid-template-columns: repeat({LCOLS}, 1fr); column-gap: 40px; margin-top: 10px; }}
.li {{ font-size: 18px; min-height: 50px; margin-bottom: 8px; }} .li .dot {{ margin-right: 12px; }}
.foot {{ font-size: 15px; color: #666; margin-top: 16px; }}
</style></head><body>
<h1>{e(spec["title"])} <em>{e(spec.get("accent", ""))}</em></h1><div class="sub">{e(spec.get("subtitle", ""))}</div>
<div class="grid">{"".join(card(c, base) for c in spec["cards"])}</div>
<div class="legend">{leg}</div><div class="foot">{e(spec.get("footnote", ""))}</div>
</body></html>"""
    out = sp.with_suffix("")
    out.with_suffix(".html").write_text(doc)
    subprocess.run(["weasyprint", str(out.with_suffix(".html")), str(out.with_suffix(".pdf"))], check=True, stderr=subprocess.DEVNULL)
    subprocess.run(["pdftoppm", "-r", "192", "-png", "-singlefile", str(out.with_suffix(".pdf")), str(out)], check=True)
    print(out.with_suffix(".png"))


if __name__ == "__main__":
    main()
