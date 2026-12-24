import type {
  GeminiMessageItem,
  GeminiMode,
  GeminiModelItem,
  GeminiNotebookItem,
  GeminiSendResult,
  GeminiSessionItem,
  GeminiStatusResult,
} from './protocol'

export interface GeminiBridge {
  checkStatus(opts?: { forceProbe?: boolean; includeModels?: boolean }): Promise<GeminiStatusResult>
  listModels(): Promise<{
    ok: boolean
    needsLogin?: boolean
    currentModel: string
    models: GeminiModelItem[]
    error?: string
  }>
  selectModel(modelName: string): Promise<{
    ok: boolean
    needsLogin?: boolean
    model?: string
    error?: string
  }>
  listSessions(): Promise<{
    connected: boolean
    needsLogin?: boolean
    accountEmail?: string
    activeSessionId?: string
    sessions: GeminiSessionItem[]
    error?: string
  }>
  listNotebooks(): Promise<{
    ok: boolean
    needsLogin?: boolean
    notebooks: GeminiNotebookItem[]
    error?: string
  }>
  createNotebook(opts: { name: string }): Promise<{
    ok: boolean
    needsLogin?: boolean
    notebookId?: string
    title?: string
    notebooks?: GeminiNotebookItem[]
    error?: string
  }>
  addChatToNotebook(opts: { sessionId?: string; chatTitle?: string; notebookName: string }): Promise<{
    ok: boolean
    needsLogin?: boolean
    sessionId?: string
    notebookName?: string
    error?: string
  }>
  peekHistory(opts?: { limit?: number }): Promise<{
    ok: boolean
    needsLogin?: boolean
    mode: GeminiMode | ''
    sessionId: string
    notebookId: string
    messages: GeminiMessageItem[]
    error?: string
  }>
  readHistory(opts?: { sessionId?: string; notebookId?: string; mode?: GeminiMode; limit?: number }): Promise<{
    ok: boolean
    needsLogin?: boolean
    sessionId: string
    notebookId?: string
    messages: GeminiMessageItem[]
    error?: string
  }>
  sendMessage(opts: {
    mode?: GeminiMode
    sessionId?: string
    notebookId?: string
    newChat?: boolean
    text: string
    model?: string
    timeoutMs?: number
    onChunk?: (chunk: { text?: string; delta?: string; done?: boolean }) => void
  }): Promise<GeminiSendResult>
  saveMedia(opts: { url: string; kind?: 'image' | 'video' }): Promise<{
    ok: boolean
    savedPath?: string
    size?: number
    mimeType?: string
    error?: string
  }>
  openInBrowser(target?: string): Promise<{
    ok: boolean
    url?: string
    reusedWindow?: boolean
    message?: string
    error?: string
  }>
  openLoginWindow(opts?: { onLoggedIn?: (info: { email: string }) => void | Promise<void> }): Promise<{
    ok: boolean
    alreadyOpen?: boolean
    message?: string
    error?: string
  }>
  logout(): Promise<{ ok: boolean }>
  shutdown(): Promise<void>
}

export function createGeminiBridge(options?: {
  log?: (message: string) => void
  dataDir?: string
  proxyServer?: string
  idleReapMs?: number
}): GeminiBridge
