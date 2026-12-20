#!/usr/bin/env python3
"""산문 래칫. 스킬·global/AGENTS.md·output-styles 의 문장 규칙 위반 수를 세고 기준선보다 늘면 막는다.

사용: prose-ratchet.py [--check|--update|--show] <파일...>
  --check   파일별 위반 수가 기준선을 넘으면 exit 1. 기준선에 없는 파일은 0 이 기준.
  --update  기준선을 min(기존, 현재) 로 갱신한다. 올라가지 않는다.
  --show    위반 문장을 전부 보여 준다.
세는 것: 50자 넘는 산문 문장, 앞 문장을 가리키는 그것·이것·그건·이게, 산문 안 괄호 부연.
안 세는 것: frontmatter, 코드 펜스, 제목, 표 행, 백틱 안, 따옴표 안 출력 예시.
기준선: scripts/prose-ratchet.json, 키는 레포 상대 경로.
"""
import json, os, re, sys

# 리포 루트는 이 파일의 두 단계 위다. git 에 묻지 않는다: 훅 안에서는 GIT_DIR 이 있어 cwd 가 최상위로 잡힌다.
ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
BASE = os.path.join(ROOT, "scripts", "prose-ratchet.json")
LIMIT = 50
PRONOUN = re.compile(r"(^|[\s,])(그것|이것|그건|이게|그게)[은는이가을를만도]?(\s|$)")
PAREN = re.compile(r"\([^()`]{4,}\)")


def prose_lines(text):
    out, fence, front = [], False, False
    for i, raw in enumerate(text.splitlines(), 1):
        s = raw.strip()
        if i == 1 and s == "---":
            front = True; continue
        if front:
            if s == "---": front = False
            continue
        if s.startswith("```"):
            fence = not fence; continue
        if fence or not s or s.startswith("#") or s.startswith("|"):
            continue
        out.append((i, s))
    return out


def violations(text):
    found = []
    for ln, s in prose_lines(text):
        body = re.sub(r"`[^`]*`", "C", s)
        body = re.sub(r"\*\*[^*]+\*\*:?", "", body, count=1)  # 굵은 머리
        body = re.sub(r"^[-*\d.)\s]+", "", body)
        body = re.sub(r'"[^"]*"', "Q", body)  # 출력 예시
        for m in PAREN.finditer(body):
            found.append((ln, "괄호", m.group(0)))
        if PRONOUN.search(body):
            found.append((ln, "지시어", body[:60]))
        for sent in re.split(r"(?<=[.다요음임])\s+|(?<=[.!?])\s+", body):
            sent = sent.strip()
            if len(sent) > LIMIT and not sent.startswith("근거:"):
                found.append((ln, f"{len(sent)}자", sent[:70]))
    return found


def main():
    mode = "--check"
    args = sys.argv[1:]
    if args and args[0].startswith("--"):
        mode, args = args[0], args[1:]
    base = json.load(open(BASE)) if os.path.exists(BASE) else {}
    bad = 0
    for f in args:
        p = os.path.relpath(os.path.abspath(f), ROOT)
        if not os.path.exists(f):
            continue
        v = violations(open(f, encoding="utf-8").read())
        n, limit = len(v), base.get(p, 0)
        if mode == "--show":
            print(f"{p}: {n}건")
            for ln, kind, s in v: print(f"  {ln}: [{kind}] {s}")
        elif mode == "--update":
            base[p] = min(limit, n) if p in base else n
            print(f"{p}: 기준선 {base[p]}")
        else:
            if n > limit:
                bad += 1
                print(f"{p}: 위반 {n}건, 기준선 {limit}. 늘어난 문장:", file=sys.stderr)
                for ln, kind, s in v[:5]: print(f"  {ln}: [{kind}] {s}", file=sys.stderr)
            else:
                print(f"{p}: {n}/{limit}")
    if mode == "--update":
        json.dump(base, open(BASE, "w"), ensure_ascii=False, indent=1, sort_keys=True)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
