export type Turn = {
  id: string
  at: number
  title: string
  tools: number
  seconds: number
}

declare module 'claude-code' {
  interface PluginState {
    'session-history': { turns: Turn[] }
  }
}
