import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-history',
  component: 'Pane',
  requestId: 'session-history',
  props: {
    title: 'Session flow',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const USAGE = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

// The engine beneath the plugin. Only the model's reply varies per test.
const engine = (on, reply) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'history' } }))
  on('clock.now', () => ({ value: 0 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('model.complete', () => ({ value: reply }))
}

const finishTurn = async ($, prompt, answer) => {
  await $.prompt.submit({ text: prompt })
  await $.turn.complete({ reason: 'answer', answer, durationMs: 4200 })
}

// ponytail: the title is only what haiku returns; the prompt head covers the empty reply
test('a finished turn draws one station named by the model', async ($, on) => {
  engine(on, { isAnswered: true, text: '패널 기능 질문', usage: USAGE })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($, '패널 기능은 어떻게 동작해?', '패널 기능을 설명했다')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, viewport: { columns: 60, rows: 24 } })
    expect((await ui.find({ type: 'Text', text: /패널 기능 질문/ }))?.text).toBe('  ◉  패널 기능 질문  ◂ 지금')
    await ui.unmount()
  }
})

test('a Hangul title wider than the pane is cut with an ellipsis', async ($, on) => {
  engine(on, { isAnswered: true, text: '가'.repeat(20), usage: USAGE })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($, '긴 제목 확인', '답')

  // 30 columns leave 25 for the line, 17 for the title beside the "◂ 지금" tag: 8 Hangul (16 cells) and "…"
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: { columns: 30, rows: 24 } })
  expect((await ui.find({ type: 'Text', text: /가/ }))?.text).toBe(`  ◉  ${'가'.repeat(8)}…  ◂ 지금`)
  await ui.unmount()
})

test('an inline pane draws an empty tree', async ($, on) => {
  engine(on, { isAnswered: true, text: '패널 기능 질문', usage: USAGE })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($, '패널 기능은 어떻게 동작해?', '답')

  const ui = await $.ui.mount({
    ...PANE,
    surface: 'terminal',
    viewport: { columns: 30, rows: 24 },
    props: { ...PANE.props, placement: 'inline' },
  })
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  await ui.unmount()
})

test('an empty model reply keeps the prompt head as the title', async ($, on) => {
  engine(on, { isAnswered: false, reason: 'empty-reply', usage: USAGE })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($, '패널에   역을 그려줘 \n 자세히', '답')

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', viewport: { columns: 60, rows: 24 } })
  expect((await ui.find({ type: 'Text', text: /패널에/ }))?.text).toBe('  ◉  패널에 역을 그려줘 자세히  ◂ 지금')
  await ui.unmount()
})
