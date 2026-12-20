// 「정할 것」 메뉴: 모든 기기에서 내 확인이 필요한 작업만 모아 한 장씩 넘긴다. 순서와 세는 법만 여기 있다(화면은 q2.mjs·cardbox.mjs).
import { dotOf, DECIDE } from './sidebar.mjs';

export { DECIDE };
export const decideKeyOf = (x) => `${x.machine}|${x.card}`;
// 같은 결과인지 가리는 도장. 처리한 장은 큐가 바뀌기 전에도 빼 두고, 새 결과가 오면 다시 센다.
export const stampOf = (it) => `${it.result_hash ?? ''}|${it.top ?? ''}|${it.mtime ?? ''}`;

// machines: [{name, snap}] → [{machine, queue, card, it}]
//   내 차례(dotOf 'me')인 카드만. 질문이 먼저다(담당 에이전트가 멈춰 기다린다). 그다음 결과를 오래 기다린 순서로.
//   skipped: 「나중에」로 미룬 키(미룬 순서). 맨 뒤로 간다.  acted: 방금 처리한 키 → 그때의 도장.
export function decideList(machines = [], { skipped = [], acted = new Map() } = {}) {
  const out = [];
  for (const m of machines) for (const q of m.snap?.queues ?? []) for (const it of q.items ?? []) {
    if (dotOf(it) !== 'me') continue;
    const x = { machine: m.name, queue: q.name, card: `${q.name}/${it.id}`, it };
    if (acted.get(decideKeyOf(x)) === stampOf(it)) continue;
    out.push(x);
  }
  const kind = (x) => (x.it.questions?.length ? 0 : 1), at = (x) => Number(x.it.at ?? x.it.mtime ?? 0);
  out.sort((a, b) => kind(a) - kind(b) || at(a) - at(b) || a.card.localeCompare(b.card));
  const late = new Map(skipped.map((k, i) => [k, i]));
  return [...out.filter((x) => !late.has(decideKeyOf(x))), ...out.filter((x) => late.has(decideKeyOf(x))).sort((a, b) => late.get(decideKeyOf(a)) - late.get(decideKeyOf(b)))];
}
// 빈 상태에 쓸 수: 진행 중인 작업 수와 마지막으로 바뀐 시각.
export function decideStats(machines = []) {
  let work = 0, last = 0;
  for (const m of machines) for (const q of m.snap?.queues ?? []) for (const it of q.items ?? []) {
    if (dotOf(it) === 'work') work++;
    last = Math.max(last, Number(it.mtime ?? 0));
  }
  return { work, last };
}
// 빈 상태 한 줄. 폰 40칸에 든다.
export const emptyText = (machines) => `지금 정할 것이 없어요 · 진행 중 ${decideStats(machines).work}`;
