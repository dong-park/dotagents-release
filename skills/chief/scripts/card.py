#!/usr/bin/env python3
"""chief 「지금 볼 것」 카드를 글자 그림으로 그린다.

stdin 으로 JSON 하나를 받아 카드를 그린다. 모든 줄 너비는 54칸이다. 한글은 2칸으로 센다.

{"cards": [{
  "tag": "[1] 질문 · demo/020",
  "title": "목록은 최신순, 빈 칸은 숨기기로",
  "meta": ["PR #40", "마감 12/07 18:00"],
  "blocks": [
    {"name": "근거", "lines": ["…"]},
    {"name": "물음", "lines": ["목록에도 날짜?"],
     "options": [{"key": "A", "rec": true, "lines": ["+ 기존 결정 유지"]}, {"key": "B", "lines": ["…"]}]},
    {"name": "점검", "checks": [{"label": "CI", "done": 7, "total": 7, "note": "통과"},
                                {"label": "주의", "value": "2", "ok": false, "note": "머리 줄 겹침"}]},
    {"name": "판정", "lines": ["»미검증«  일꾼이 고치는 중"]}
  ],
  "actions": [{"label": "A로 답하기", "primary": true}, {"label": "B로 답하기"}]
}]}
"""
import json
import sys
import unicodedata

INNER = 52
BAR = 7


def width(s):
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def clip(s, n):
    if width(s) <= n:
        return s
    out = ""
    for c in s:
        if width(out + c) > n - 1:
            break
        out += c
    return out + "…"


def pad(s, n):
    s = clip(s, n)
    return s + " " * (n - width(s))


def tagbar(tag, left, right, line, n):
    label = f"{line} {clip(tag, n - 4)} " if tag else ""
    return left + label + line * (n - width(label)) + right


def row(s=""):
    return "┃ " + pad(s, INNER - 1) + "┃"


def option_box(opt, inner):
    head = opt.get("key", "")
    if opt.get("rec"):
        head += "  ★ 추천"
    lines = [tagbar(head, "┌", "┐", "─", inner)]
    lines += ["│" + pad(" " + x, inner) + "│" for x in opt.get("lines", [])]
    lines.append("└" + "─" * inner + "┘")
    return lines


def options(opts):
    if len(opts) == 2:
        inner = (INNER - 1 - 2) // 2 - 2
        a, b = (option_box(o, inner) for o in opts)
        h = max(len(a), len(b))
        blank = lambda box: box[:-1] + ["│" + " " * inner + "│"] * (h - len(box)) + box[-1:]
        a, b = blank(a), blank(b)
        return [row(x + "  " + y) for x, y in zip(a, b)]
    out = []
    for o in opts:
        out += [row(x) for x in option_box(o, INNER - 3)]
    return out


def bar(c):
    if "done" in c and c.get("total"):
        full = round(BAR * c["done"] / c["total"])
    else:
        full = BAR if c.get("ok") else 0
    return "▓" * full + "░" * (BAR - full)


def check_row(c):
    value = c.get("value") or (f"{c['done']}/{c['total']}" if "done" in c else "")
    return row(pad(c["label"], 8) + bar(c) + " " + pad(value, 7) + c.get("note", ""))


def action_text(actions):
    parts = []
    for a in actions:
        parts.append(f"▐ {a['label']} ▸ ▌" if a.get("primary") else f"[ {a['label']} ]")
    return "   ".join(parts)


def card(c):
    out = [tagbar(c.get("tag", ""), "┏", "┓", "━", INNER)]
    out.append(row(c.get("title", "")))
    if c.get("meta"):
        out.append(row("· " + " · ".join(c["meta"]) + " ·"))
    for b in c.get("blocks", []):
        out.append(tagbar(b.get("name", ""), "┣", "┫", "━", INNER))
        out += [row(x) for x in b.get("lines", [])]
        if b.get("options"):
            out.append(row())
            out += options(b["options"])
        out += [check_row(x) for x in b.get("checks", [])]
    if c.get("actions"):
        out.append(row())
        out.append(row(action_text(c["actions"])))
    out.append("┗" + "━" * INNER + "┛")
    return out


def render(data):
    return "\n\n".join("\n".join(card(c)) for c in data.get("cards", []))


if __name__ == "__main__":
    print(render(json.load(sys.stdin)))
