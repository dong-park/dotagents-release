#!/usr/bin/env python3
"""AS-IS/TO-BE 비교 이미지: spec JSON -> HTML -> PNG (Chrome 헤드리스).

사용: render.py <spec.json> [--grid]
--grid: 캡처 위에 10% 격자와 눈금을 그린다. 번호 박스 좌표(x,y,w,h %)를 읽을 때 쓰고, 최종본은 빼고 찍는다.
spec 형식은 ../templates/spec.example.json 참고. 이미지 경로는 spec 파일 기준 상대경로.
"""
import glob, html, json, os, shutil, subprocess, sys, base64, mimetypes


def find_chrome():
    # 맥은 Chrome 앱이나 Playwright headless shell, 리눅스는 Playwright 가 받아 둔 Chromium 을 쓴다. snap chromium 은 /tmp 파일을 못 읽어 맨 뒤에 둔다.
    found = [os.environ.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
             *sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome")), reverse=True),
             *sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")), reverse=True),
             shutil.which("google-chrome"), shutil.which("chromium"), shutil.which("chromium-browser")]
    return next((c for c in found if c and os.access(c, os.X_OK)), found[1])


CHROME = find_chrome()
# 우분투는 사용자 네임스페이스를 막아 Chromium 샌드박스가 죽는다. 리눅스에서만 끈다.
CHROME_FLAGS = ["--no-sandbox"] if sys.platform.startswith("linux") else []
SOURCES = {"real": ("실제 화면", "#0a7d3b"), "intercepted": ("실제 화면 · 응답 가로챔", "#b26a00"), "mock": ("시안", "#6b6b6b")}
KINDS = {"AS-IS": "#555", "TO-BE": "#d0021b"}
FRAME_H = 760  # 폰 화면 높이(px). 캡처가 길면 위쪽부터 잘린다.
COL_W = 380    # 장면 한 칸 너비(px)
GAP = 36


def fail(msg):
    sys.exit(f"render.py: {msg}")


def data_uri(path):
    mime = mimetypes.guess_type(path)[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(open(path, "rb").read()).decode()


def build(spec, base, grid=False):
    kind = spec.get("kind")
    if kind not in KINDS:
        fail("kind는 AS-IS 또는 TO-BE")
    scenes = spec.get("scenes") or fail("scenes가 비었다")
    e = html.escape
    cols = []
    for s in scenes:
        if s.get("source") not in SOURCES:
            fail(f"'{s.get('label')}' source는 real|intercepted|mock 중 하나여야 한다")
        img = os.path.join(base, s["image"])
        if not os.path.exists(img):
            fail(f"캡처가 없다: {img}")
        src_label, src_color = SOURCES[s["source"]]
        marks = "".join(
            f'<div class="mark" style="left:{m["x"]}%;top:{m["y"]}%;width:{m["w"]}%;height:{m["h"]}%">'
            f'<span class="num" style="{"left:-16px" if m.get("side") == "left" or m["x"] > 50 else "right:-16px"}">{m["n"]}</span></div>'
            for m in s.get("marks", []))
        if grid:
            marks += "".join(f'<div class="gx" style="left:{i*10}%"><i>{i*10}</i></div><div class="gy" style="top:{i*10}%"><i>{i*10}</i></div>' for i in range(1, 10))
        cols.append(
            f'<div class="col"><div class="label">{e(s["label"])} '
            f'<span class="src" style="color:{src_color};border-color:{src_color}">{src_label}</span></div>'
            f'<div class="phone"><div class="clip"><div class="shot"><img src="{data_uri(img)}">{marks}</div></div></div></div>')
    legend = "".join(
        f'<div class="row"><span class="num inline">{l["n"]}</span><b>{e(l["title"])}</b>'
        f'{" — " + e(l["body"]) if l.get("body") else ""}</div>' for l in spec.get("legend", []))
    foot = f'<div class="foot">{e(spec["footnote"])}</div>' if spec.get("footnote") else ""
    return f"""<!doctype html><meta charset="utf-8"><style>
*{{box-sizing:border-box}} body{{margin:0;padding:36px 40px;font-family:-apple-system,'Apple SD Gothic Neo',sans-serif;color:#111;background:#fff}}
h1{{margin:0 0 6px;font-size:30px}} h1 .k{{color:{KINDS[kind]}}} .sub{{color:#666;font-size:15px;margin-bottom:26px}}
.cols{{display:flex;gap:{GAP}px}} .col{{flex:0 0 {COL_W}px}} .label{{font-weight:700;font-size:17px;margin-bottom:10px}}
.src{{font-size:12px;font-weight:600;border:1px solid;border-radius:10px;padding:1px 7px;margin-left:4px;vertical-align:2px}}
.phone{{border:2px solid {"#f2b8be" if kind=="TO-BE" else "#ddd"};border-radius:28px;padding:10px;background:#f6f6f6}}
.clip{{height:{FRAME_H}px;overflow:hidden;border-radius:20px;background:#fff}} .shot{{position:relative}} .shot img{{display:block;width:100%}}
.gx,.gy{{position:absolute;background:rgba(0,90,255,.35)}} .gx{{top:0;bottom:0;width:1px}} .gy{{left:0;right:0;height:1px}}
.gx i,.gy i{{position:absolute;font:10px monospace;color:#05f;background:#fff}} .gx i{{top:2px;left:2px}} .gy i{{left:2px;top:-6px}}
.mark{{position:absolute;border:3px solid #d0021b;border-radius:8px}}
.num{{position:absolute;top:50%;transform:translateY(-50%);width:32px;height:32px;border-radius:50%;background:#d0021b;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:17px;border:2px solid #fff}}
.legend{{margin-top:30px}} .row{{font-size:17px;margin:12px 0;display:flex;gap:10px;align-items:center}} .row b{{white-space:nowrap}}
.num.inline{{position:static;transform:none;flex:none;border:none}} .foot{{color:#888;font-size:13px;margin-top:14px}}
</style><h1><span class="k">{kind}</span> · {e(spec.get("title",""))}</h1><div class="sub">{e(spec.get("subtitle",""))}</div>
<div class="cols">{"".join(cols)}</div><div class="legend">{legend}</div>{foot}"""


def main():
    args = sys.argv[1:]
    if not args:
        fail("사용: render.py <spec.json> [--grid]")
    path = os.path.abspath(args[0])
    grid = "--grid" in args
    spec = json.load(open(path))
    n = len(spec.get("scenes") or [])
    width = max(80 + n * COL_W + (n - 1) * GAP, 900)
    stem = os.path.splitext(path)[0] + (".grid" if grid else "")
    out_html, out_png = stem + ".html", stem + ".png"
    open(out_html, "w").write(build(spec, os.path.dirname(path), grid))
    n_legend = len(spec.get("legend", []))
    height = 36 + 46 + 48 + 30 + FRAME_H + 24 + 30 + n_legend * 37 + (34 if spec.get("footnote") else 0) + 40
    subprocess.run([CHROME, *CHROME_FLAGS, "--headless=new", "--hide-scrollbars", "--force-device-scale-factor=2",
                    f"--window-size={width},{height}", f"--screenshot={out_png}", "file://" + out_html],
                   check=True, capture_output=True)
    print(out_png)


if __name__ == "__main__":
    main()

