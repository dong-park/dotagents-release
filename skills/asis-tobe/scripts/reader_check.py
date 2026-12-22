#!/usr/bin/env python3
"""처음 보는 사용자 역할의 모델 둘에게 화면만 보여 주고, 막히는 말과 이해한 내용을 받는다.

사용: reader_check.py <이미지> "<누가 어쩌다 이 화면을 봤나>"
모델은 READER_MODELS 에 쉼표로 적는다. 한 모델도 답하지 못하면 2로 끝난다.
"""
import os
import sys
from concurrent.futures import ThreadPoolExecutor

from slop_check import ask

MODELS = os.environ.get("READER_MODELS", "openai-codex/gpt-6.1-sol,anthropic/claude-sonnet-5-6").split(",")
PROMPT = """너는 {who}. 이 분야의 전문 지식이 없다. 보이는 것만으로 답한다. 역할에서 벗어난 의견은 쓰지 않는다.
1. 막힌 곳: 뜻을 모르겠는 낱말, 문장, 그림을 모두 적는다. 없으면 없음.
2. 이해한 것: 이 화면이 하는 말을 친구에게 한 문장으로 설명한다.
3. 그림: 그림이나 그래프마다 무엇을 뜻하는지 한 문장씩 쓴다.
4. 남은 질문: 읽고 나서 바로 묻고 싶은 것 하나."""


def main():
    if len(sys.argv) != 3 or not os.path.isfile(sys.argv[1]):
        sys.exit(__doc__)
    image, prompt = os.path.abspath(sys.argv[1]), PROMPT.format(who=sys.argv[2])
    with ThreadPoolExecutor(len(MODELS)) as ex:
        runs = list(ex.map(lambda m: ask(image, prompt, m), MODELS))
    for model, (out, err) in zip(MODELS, runs):
        print(f"## {model}\n{out or '시험 못 함 · ' + err}\n")
    if not any(out for out, _ in runs):
        sys.exit(2)


if __name__ == "__main__":
    main()
