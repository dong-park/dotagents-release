import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Turn } from '../types'

const PANE = 'session-history'
const turns = atom({ plugin: 'session-history', key: 'turns' } as const, [])

const clip = (text: string, size: number) =>
  text.length > size ? `${text.slice(0, size - 1)}…` : text

// ponytail: Hangul and other wide glyphs take two terminal cells, everything else one
const fit = (text: string, cells: number) => {
  let used = 0
  let out = ''
  for (const ch of text) {
    const w = (ch.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1
    if (used + w > cells) return `${out.trimEnd()}…`
    used += w
    out += ch
  }
  return out
}

const hhmm =(ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const ASK = `아래는 코딩 에이전트 대화의 한 턴이다. 이 턴에서 한 일을 한국어 명사구 하나로 요약해라.
15자 이내, 따옴표·마침표 없이 요약만 출력한다. 예: 패널 기능 질문, 목업을 브라우저에 띄움, 히스토리 모드 버그 수정`

export const register: Register = on => {
  let prompt = ''
  let startedAt = 0
  let tools = 0
  let parked = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'history',
      description: 'Show the flow of this session, one line per turn',
    })

    return next(e)
  })

  on('command.run', { command: 'history' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Session flow' })

    return { text: 'Session flow pane opened.' }
  })

  on('prompt.submit', async ($, e, next) => {
    prompt = e.text.replace(/\s+/g, ' ')
    startedAt = await $.clock.now()
    tools = 0

    return next(e)
  })

  on('tool.call', ($, e, next) => {
    tools += 1

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = `t${startedAt}`
    // ponytail: the line shows the prompt first and swaps in the summary when haiku answers
    const turn: Turn = { id, at: startedAt, title: clip(prompt, 60), tools, seconds: Math.round(e.durationMs / 1000) }
    await update($, turns, list => [...list, turn].slice(-100))

    const r = await $.model.complete({
      model: 'haiku',
      prompt: `${ASK}\n\n사용자: ${clip(prompt, 600)}\n에이전트: ${clip(e.answer ?? '', 600)}\n도구 호출 ${tools}번`,
    })
    if (r.isAnswered && r.text.trim()) {
      const title = clip(r.text.trim().split('\n')[0] ?? '', 60)
      await update($, turns, list => list.map(one => (one.id === id ? { ...one, title } : one)))
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)

    // narrow terminal: close instead of sitting above the prompt, and re-open unasked,
    // which waits undrawn until the terminal is wide enough to dock it again
    if (e.props.placement === 'inline') {
      if (!parked) {
        parked = true
        await $.ui.close({ id: PANE })
        void $.ui.open({ id: PANE, title: 'Session flow' })
      }
      return <Box />
    }
    parked = false

    const list = await read($, turns)
    // each stop takes two rows: the station and the rail below it
    const shown = list.slice(-Math.max(1, Math.floor(((e.viewport?.rows ?? 24) - 4) / 2)))
    const hidden = list.length - shown.length
    const first = list[0]
    // 5 cells of rail and gap on the left, 8 more for the "◂ 지금" tag on the last stop
    const room = Math.max(10, (e.viewport?.columns ?? 40) - 5)

    if (!first) {
      return <Text dimColor>  ┊  첫 턴이 끝나면 여기에 역이 생깁니다</Text>
    }

    return (
      <Box flexDirection="column">
        <Text dimColor>  ╭─ {hhmm(first.at)} 출발{hidden > 0 ? `  ·  앞의 ${hidden}개 역 생략` : ''}</Text>
        {shown.map((one, i) => {
          const isNow = i === shown.length - 1
          return (
            <Box key={one.id} flexDirection="column">
              <Text dimColor>  │</Text>
              {isNow
                ? <Text color="cyan" bold>  ◉  {fit(one.title, room - 8)}  ◂ 지금</Text>
                : <Text dimColor={i < shown.length - 3}>  ○  {fit(one.title, room)}</Text>}
            </Box>
          )
        })}
        <Text dimColor>  ┊</Text>
      </Box>
    )
  })
}
