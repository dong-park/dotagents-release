#!/usr/bin/env python3
"""배포 보고 이미지: 수정 전(빨강)·수정 후(초록)를 나란히 놓고 바로 아래 결과 한 줄을 단다. JSON -> HTML -> PNG.

사용: render_pair.py <spec.json>   # spec.html, spec.png 를 옆에 쓴다
spec 형식은 ../templates/pair.example.json 참고. 이미지 경로는 spec 파일 기준 상대경로.
"""
import html, json, pathlib, re, subprocess, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from render import CHROME, CHROME_FLAGS, data_uri

W = 1200  # 슬랙이 줄여 보여도 글자가 읽히는 폭. 넓히면 본문이 작아진다.
SOURCES = {"real": "실제 화면", "intercepted": "실제 화면 · 응답 가로챔", "mock": "시안",
           "rebuilt": "기록으로 재구성", "test": "시험 결과", "data": "실제 기록"}
DEV_INFO = re.compile(r"#\d{2,}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b")


def fail(msg):
    sys.exit(f"render_pair.py: {msg}")


def rich(s):
    return re.sub(r"\*\*(.+?)\*\*", r"<mark>\1</mark>", html.escape(s)).replace("\n", "<br>")


def side(s, base, where):
    if not s.get("result"):
        fail(f"{where}: result(화면 아래 결과 한 줄)가 없다")
    if s.get("source") not in SOURCES:
        fail(f"{where}: source 는 {', '.join(SOURCES)} 중 하나다")
    out = ""
    if s.get("image"):
        p = base / s["image"]
        if not p.exists():
            fail(f"{where}: 이미지가 없다: {p}")
        marks = s.get("marks", [])
        if len(marks) > 2:
            fail(f"{where}: 표시는 2개까지다. 변경이 더 있으면 items 를 나눈다")
        out += f'<div class="shot"><img src="{data_uri(str(p))}">' + "".join(
            f'<div class="mk{" none" if m.get("missing") else ""}" style="left:{m["x"]}%;top:{m["y"]}%;width:{m["w"]}%;height:{m["h"]}%">'
            f'{html.escape(m.get("missing", ""))}</div>' for m in marks) + "</div>"
    if s.get("text"):
        out += f'<div class="text">{rich(s["text"])}</div>'
    if s.get("rows"):
        out += "".join(f'<div class="row"><span>{html.escape(k)}</span><b>{html.escape(v)}</b></div>' for k, v in s["rows"])
    if s.get("big"):
        out += f'<div class="big">{html.escape(s["big"])}</div>'
    if s.get("dots"):
        on, total = s["dots"]
        if not 0 <= on <= total <= 400:
            fail(f"{where}: dots 는 [해당 수, 전체 수]이고 전체는 400까지다")
        out += '<div class="dots">' + "".join(f'<i{" class=on" if i < on else ""}></i>' for i in range(total)) + "</div>"
    if not out:
        fail(f"{where}: image, text, rows, big 중 하나는 있어야 한다")
    return f'<div class="body">{out}</div><div class="res">{html.escape(s["result"])}</div><div class="src">{SOURCES[s["source"]]}</div>'


def build(spec, base):
    items = spec["items"]
    shown = json.dumps([spec.get("title"), spec.get("subtitle"), items, spec.get("ask"), spec.get("footnote")], ensure_ascii=False)
    shown = re.sub(r'"image": "[^"]*"', "", shown)
    if m := DEV_INFO.search(shown):
        fail(f"개발 정보 「{m.group()}」를 뺀다. PR 번호와 커밋은 README 에 적는다")
    before, after = spec.get("labels", ["수정 전", "수정 후"])
    cards = ""
    for n, it in enumerate(items, 1):
        num = f'<span class="n">{n}</span>' if len(items) > 1 else ""
        head = f'<h2>{num}{html.escape(it["title"])}</h2>' if it.get("title") else ""
        note = f'<p class="note">{html.escape(it["note"])}</p>' if it.get("note") else ""
        cards += (f'<section>{head}{note}<div class="pair">'
                  f'<div class="s b"><div class="lab">{html.escape(before)}</div>{side(it["before"], base, f"{n}번 before")}</div>'
                  f'<div class="s a"><div class="lab">{html.escape(after)}</div>{side(it["after"], base, f"{n}번 after")}</div></div></section>')
    font = data_uri(str(pathlib.Path(__file__).resolve().parent / "mock/SUIT-Variable.woff2"))
    sub = f'<p class="sub">{html.escape(spec["subtitle"])}</p>' if spec.get("subtitle") else ""
    ask = f'<div class="ask"><b>정해 주세요</b>{rich(spec["ask"])}</div>' if spec.get("ask") else ""
    foot = f'<p class="foot">{rich(spec["footnote"])}</p>' if spec.get("footnote") else ""
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
@font-face {{ font-family: SUIT; src: url("{font}"); font-weight: 100 900; }}
* {{ box-sizing: border-box; margin: 0; }}
body {{ width: {W}px; padding: 44px 40px; background: #f3f3f0; color: #1d211f; font: 500 24px/1.5 SUIT, "Apple SD Gothic Neo", sans-serif; word-break: keep-all; overflow-wrap: anywhere; }}
h1 {{ font-size: 46px; line-height: 1.25; font-weight: 800; }}
.sub {{ margin-top: 8px; font-size: 26px; color: #555b58; }}
section {{ margin-top: 28px; padding: 28px; background: #fff; border-radius: 22px; }}
h2 {{ font-size: 34px; line-height: 1.3; font-weight: 800; }}
.n {{ display: inline-block; width: 44px; height: 44px; margin-right: 14px; border-radius: 50%; background: #1d211f; color: #fff; font-size: 24px; line-height: 44px; text-align: center; vertical-align: 4px; }}
.note {{ margin-top: 4px; color: #555b58; }}
h2 ~ .pair, .note ~ .pair {{ margin-top: 20px; }}
.pair {{ display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }}
.s {{ --c: #b5503f; --t: #f8e3df; display: flex; flex-direction: column; border: 4px solid var(--c); border-radius: 18px; overflow: hidden; background: linear-gradient(var(--c) 40px, #fff 40px); }}
.a {{ --c: #41734f; --t: #deeee2; }}
.lab {{ padding: 10px; background: var(--c); color: #fff; font-size: 28px; font-weight: 800; text-align: center; }}
.body {{ flex: 1; padding: 20px 20px 0; }}
.body > * + * {{ margin-top: 14px; }}
.shot {{ position: relative; border: 1px solid #d9dbd8; border-radius: 10px; overflow: hidden; }}
.shot img {{ display: block; width: 100%; }}
.mk {{ position: absolute; border: 5px solid var(--c); border-radius: 10px; }}
.none {{ display: flex; align-items: center; justify-content: center; border-style: dashed; background: #fff; color: var(--c); font-size: 26px; font-weight: 800; }}
.text {{ font-size: 26px; }}
mark {{ background: var(--t); color: var(--c); font-weight: 800; }}
.row {{ display: flex; justify-content: space-between; gap: 20px; padding: 12px 0; border-bottom: 1px solid #dfe1de; }}
.row + .row {{ margin-top: 0; }}
.row b {{ color: var(--c); font-weight: 800; text-align: right; }}
.big {{ color: var(--c); font-size: 76px; line-height: 1.15; font-weight: 800; text-align: center; }}
.dots {{ display: grid; grid-template-columns: repeat(auto-fill, 14px); justify-content: center; gap: 5px; }}
.dots i {{ width: 14px; height: 14px; border-radius: 3px; background: #dcdedb; }}
.dots .on {{ background: var(--c); }}
.res {{ padding: 16px 20px 0; color: var(--c); font-size: 30px; line-height: 1.35; font-weight: 800; text-align: center; }}
.src {{ padding: 2px 20px 16px; color: #6b716e; font-size: 20px; text-align: center; }}
.ask {{ margin-top: 28px; padding: 22px 28px; border: 4px solid #b9770e; border-radius: 22px; background: #fff; font-size: 26px; }}
.ask b {{ display: block; color: #9a5f05; font-size: 28px; font-weight: 800; }}
.foot {{ margin-top: 22px; color: #555b58; font-size: 21px; }}
</style></head><body><h1>{html.escape(spec["title"])}</h1>{sub}{cards}{ask}{foot}
<script>document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode()))).then(() => document.body.dataset.h = Math.ceil(document.body.getBoundingClientRect().height))</script>
</body></html>"""


def main():
    if len(sys.argv) != 2:
        fail("사용: render_pair.py <spec.json>")
    sp = pathlib.Path(sys.argv[1]).resolve()
    page, png = sp.with_suffix(".html"), sp.with_suffix(".png")
    page.write_text(build(json.loads(sp.read_text()), sp.parent))
    chrome = [CHROME, *CHROME_FLAGS, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--virtual-time-budget=5000"]
    dom = subprocess.run([*chrome, f"--window-size={W},1000", "--dump-dom", page.as_uri()], capture_output=True, text=True, check=True).stdout
    m = re.search(r'<body data-h="(\d+)"', dom)
    if not m:
        fail("화면 높이를 재지 못했다")
    h = int(m.group(1))
    png.unlink(missing_ok=True)
    subprocess.run([*chrome, "--force-device-scale-factor=2", f"--window-size={W},{h}", f"--screenshot={png}", page.as_uri()], capture_output=True, check=True)
    if not png.exists():
        fail("PNG 가 나오지 않았다")
    if h > 2.4 * W:
        print(f"세로가 길다({W}x{h}). 두 장으로 나누는 편이 읽기 쉽다", file=sys.stderr)
    print(png)


if __name__ == "__main__":
    main()
