#!/usr/bin/env python3
"""슬랙 초안을 클립보드에 넣는다. 사용: slack-copy.py [파일] (없으면 stdin)

슬랙 데스크톱은 붙여 넣은 HTML 을 이미지 첨부로 바꾸고 일반 글자의 마크다운만 해석한다.
그래서 일반 글자만 넣고, 슬랙 해석이 원문을 바꾸는 두 곳만 미리 고친다.
- 줄 앞 「1)」「1.」은 번호 목록이 된다 → 숫자 뒤에 폭 없는 공백을 끼운다
- 인용 바로 다음 줄은 인용에 붙는다 → 인용이 끝나는 곳에 빈 줄을 넣는다
인용 앞에 빈 줄이 하나 생기는 것은 슬랙이 늘 그렇게 그려서 막을 수 없다.
"""
import re
import subprocess
import sys


def for_slack(text: str) -> str:
    out = []
    lines = text.split("\n")
    for i, line in enumerate(lines):
        out.append(re.sub(r"^(\d+)([.)] )", "\\1\u200b\\2", line))
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        if line.startswith(">") and nxt.strip() and not nxt.startswith(">"):
            out.append("")
    return "\n".join(out)


def main():
    text = open(sys.argv[1], encoding="utf-8").read() if len(sys.argv) > 1 else sys.stdin.read()
    text = for_slack(text.strip("\n"))
    subprocess.run(["pbcopy"], input=text.encode("utf-8"), check=True, env={"LANG": "en_US.UTF-8"})
    print(f"클립보드에 넣음: {len(text.splitlines())}줄")


if __name__ == "__main__":
    main()
