import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import card  # noqa: E402

QUESTION = {
    "tag": "[1] 질문 · demo/020",
    "title": "목록은 최신순, 빈 칸은 숨기기로",
    "meta": ["PR #40", "마감 12/07 18:00", "목록만 남음"],
    "blocks": [{
        "name": "물음",
        "lines": ["목록 카드에도 날짜 칸을 보일까?"],
        "options": [
            {"key": "A", "rec": True, "lines": ["  ┏━━━━━━━┓", "  ┃ 목록  ┃ 제목만", "+ 기존 결정 유지"]},
            {"key": "B", "lines": ["     ▲", "  ◀ 목록 ▶", "+ 피드백대로 날짜", "- 범위 커짐"]},
        ],
    }],
    "actions": [{"label": "A로 답하기", "primary": True}, {"label": "B로 답하기"}],
}

RESULT = {
    "tag": "[2] 결과 · demo/050",
    "title": "표 너비를 고정하고 칸이 흔들리지 않는다",
    "meta": ["PR #37", "head bca3a1f"],
    "blocks": [
        {"name": "점검", "checks": [
            {"label": "CI", "done": 7, "total": 7, "note": "통과"},
            {"label": "증거", "done": 3, "total": 5, "note": "캡처 2개 없음"},
            {"label": "주의", "value": "2", "ok": False, "note": "머리 줄 칸 겹침"},
        ]},
        {"name": "판정", "lines": ["»미검증«  일꾼이 머리 줄 고치는 중"]},
    ],
}


def lines(cards):
    return [l for l in card.render({"cards": cards}).split("\n") if l]


class CardTest(unittest.TestCase):
    def test_every_line_is_54_wide(self):
        for l in lines([QUESTION, RESULT]):
            self.assertEqual(card.width(l), 54, l)

    def test_long_text_is_clipped_with_ellipsis(self):
        long = dict(QUESTION, title="가" * 40, tag="[3] 기타 · " + "x" * 80)
        out = lines([long])
        for l in out:
            self.assertEqual(card.width(l), 54, l)
        self.assertIn("…", out[0])
        self.assertIn("…", out[1])

    def test_three_options_stack(self):
        three = dict(QUESTION, blocks=[{"name": "물음", "options": [
            {"key": k, "lines": ["선택지 " + k]} for k in "ABC"]}])
        out = lines([three])
        for l in out:
            self.assertEqual(card.width(l), 54, l)
        self.assertEqual(sum("┌─ " in l for l in out), 3)

    def test_ranks_and_bars(self):
        q = "\n".join(lines([QUESTION]))
        self.assertIn("▐ A로 답하기 ▸ ▌", q)
        self.assertIn("[ B로 답하기 ]", q)
        self.assertIn("★ 추천", q)
        r = "\n".join(lines([RESULT]))
        self.assertIn("▓▓▓▓▓▓▓ 7/7", r)
        self.assertIn("▓▓▓▓░░░ 3/5", r)
        self.assertIn("░░░░░░░ 2", r)

    def test_width_counts_hangul_as_two(self):
        self.assertEqual(card.width("가a★"), 4)


if __name__ == "__main__":
    unittest.main()
