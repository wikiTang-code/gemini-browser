export type GeminiMode = 'chat' | 'agent' | 'notebook'

export interface GeminiModelItem {
  id: string
  label: string
  description?: string
  active?: boolean
}

export interface GeminiMediaItem {
  kind: 'image' | 'video'
  src: string
  alt?: string
}

export interface GeminiNotebookItem {
  notebookId: string
  title: string
  active?: boolean
}

export interface GeminiSessionItem {
  sessionId: string
  title: string
  active?: boolean
}

export interface GeminiMessageItem {
  id: string
  role: 'user' | 'assistant'
  content: string
  media?: GeminiMediaItem[]
  isStreaming?: boolean
  streamId?: string
}

export interface GeminiStreamPatch {
  streamId: string
  mode?: GeminiMode
  sessionId?: string
  notebookId?: string
  text?: string
  delta?: string
  done?: boolean
}

export interface GeminiStatusResult {
  connected: boolean
  needsLogin: boolean
  engine: 'headless' | 'none'
  proxy: string
  accountEmail?: string
  activeUrl?: string
  activeSessionId?: string
  sessionsCount?: number
  currentModel?: string
  models?: GeminiModelItem[]
  error?: string
}

export interface GeminiBootstrapResult {
  status: GeminiStatusResult
  sessions: GeminiSessionItem[]
  notebooks: GeminiNotebookItem[]
  activeSessionId: string
  messages: GeminiMessageItem[]
  currentModel: string
  models: GeminiModelItem[]
}

export interface GeminiSendResult {
  ok: boolean
  needsLogin?: boolean
  partial?: boolean
  mode?: GeminiMode
  sessionId?: string
  notebookId?: string
  reply?: string
  model?: string
  messages?: GeminiMessageItem[]
  error?: string
}
