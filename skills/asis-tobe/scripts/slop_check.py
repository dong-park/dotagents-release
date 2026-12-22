#!/usr/bin/env python3
"""시안 이미지가 AI 슬롭으로 보이는지 다른 회사 모델에 세 번 묻고 걸린 이유를 낸다.

사용: slop_check.py <이미지> "<누가 어디서 보는 무엇>"
모델은 SLOP_MODEL 로 바꾼다. 결과는 조언이라 슬롭이어도 0으로 끝난다. 검사를 못 하면 2로 끝난다.
"""
import os
import re
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

MODEL = os.environ.get("SLOP_MODEL", "openai-codex/gpt-6.1-sol")
PROMPT = """{what}이다. 보는 사람에게 보여 주기 전에 검사한다.
보이는 것만 근거로 항목마다 문제/괜찮음과 이유를 한 줄로 쓴다.
1. 첫눈: 보는 사람이 할 일이나 알아야 할 것보다 그림이나 장식이 먼저 보이나
2. 장식: 지워도 보는 사람이 잃는 정보가 없는 그림, 아이콘, 도형이 있나
3. 반복: 같은 뜻의 말이 두 번 이상 나오나
4. 그림: 모양이 어색하거나 서로 다른 그림체가 섞였나
5. 고른 값: 글자 크기, 색, 모서리에 이유 없이 튀는 값이 있나
문제가 2개 이상이면 슬롭이다.
마지막 줄에는 이 형식으로만 쓴다: 판정: 슬롭 또는 판정: 통과"""


def ask(image, prompt, model=MODEL):
    try:
        r = subprocess.run(
            ["pi", "-p", "--no-session", "--no-skills", "--no-context-files", "--no-tools",
             "--model", model, "@" + image, prompt],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as e:
        return "", str(e)
    return r.stdout.strip(), r.stderr.strip()[-300:]


def judge(image, what):
    out, err = ask(image, PROMPT.format(what=what))
    v = re.findall(r"판정:[\s*]*(슬롭|통과)", out)
    return (v[-1], out) if v else (None, err)


def main():
    if len(sys.argv) != 3 or not os.path.isfile(sys.argv[1]):
        sys.exit(__doc__)
    image = os.path.abspath(sys.argv[1])
    with ThreadPoolExecutor(3) as ex:
        runs = list(ex.map(lambda _: judge(image, sys.argv[2]), range(3)))
    ok = [r for r in runs if r[0]]
    if len(ok) < 2:
        print(f"검사 못 함 · {MODEL} · {runs[0][1]}", file=sys.stderr)
        sys.exit(2)
    n = Counter(v for v, _ in ok)["슬롭"]
    verdict = "슬롭" if n * 2 > len(ok) else "통과"
    print(f"{verdict} · {len(ok)}번 중 {n}번 슬롭")
    for line in next(o for v, o in ok if v == verdict).splitlines() if verdict == "슬롭" else []:
        if re.match(r"\s*\d\.", line) and "문제" in line:
            print(line.strip())


if __name__ == "__main__":
    main()
