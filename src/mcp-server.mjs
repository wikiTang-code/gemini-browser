import { createInterface } from 'node:readline'
import { createGeminiBridge } from './gemini-bridge.mjs'

const SERVER_INFO = { name: 'gemini-browser', version: '0.3.0' }
const PROTOCOL_VERSION = '2024-11-05'
const DEFAULT_MAX_CHARS = Number(process.env.GEMINI_MAX_TEXT_CHARS || 8000)

function clip(text, maxChars) {
  const s = String(text ?? '')
  if (!maxChars || s.length <= maxChars) return s
  return `${s.slice(0, maxChars)}…[+${s.length - maxChars} chars]`
}

function textResult(obj, verbose = false, isError = false) {
  return {
    content: [{ type: 'text', text: verbose ? JSON.stringify(obj, null, 2) : JSON.stringify(obj) }],
    isError,
  }
}

const VERBOSE_PROP = { type: 'boolean', description: '输出带缩进的完整字段。' }
const MAXCHARS_PROP = { type: 'number', description: `文本最大保留字符数（默认 ${DEFAULT_MAX_CHARS}）。` }

export const TOOLS = [
  {
    name: 'gemini_status',
    description: '检查网页版 Gemini (gemini.google.com) 是否已登录、当前账号、当前模型及后台静默引擎状态。',
    inputSchema: {
      type: 'object',
      properties: {
        forceProbe: { type: 'boolean', description: '强制唤起后台浏览器探测登录态（默认仅在已登录标记存在时探测）。' },
        verbose: VERBOSE_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_list_models',
    description: '读取网页版 Gemini 当前账号可用的模型/模式列表（如 自动、氦、Neon、Carbon 等）及当前选中项。',
    inputSchema: {
      type: 'object',
      properties: {
        verbose: VERBOSE_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_list_chats',
    description: '列出网页版 Gemini 的最近对话列表（sessionId、标题、是否当前激活）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '返回条数上限（默认 20，最大 100）。' },
        verbose: VERBOSE_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_list_notebooks',
    description: '列出网页版 Gemini 原生侧栏里的所有笔记本（notebookId、标题、是否当前激活）。',
    inputSchema: {
      type: 'object',
      properties: {
        verbose: VERBOSE_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_create_notebook',
    description: '在网页版 Gemini 新建一个笔记本。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '新笔记本的名称。' },
        verbose: VERBOSE_PROP,
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_add_chat_to_notebook',
    description: '把网页版 Gemini 的某个已有对话归档添加到指定笔记本中。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '要归档的对话 ID（与 chatTitle 二选一或同时传入）。' },
        chatTitle: { type: 'string', description: '要归档的对话标题关键词。' },
        notebookName: { type: 'string', description: '目标笔记本名称。' },
        verbose: VERBOSE_PROP,
      },
      required: ['notebookName'],
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_read_chat',
    description: '读取网页版 Gemini 指定对话（或指定笔记本/当前页）的最近消息记录（含生成的图片/视频链接）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '对话 ID（URL 中 /app/<id> 的部分）；留空读当前页。' },
        notebookId: { type: 'string', description: '可选：笔记本 ID（/notebook/<id>）。' },
        limit: { type: 'number', description: '最多返回最近 N 条消息（默认 20，最大 60）。' },
        maxChars: MAXCHARS_PROP,
        verbose: VERBOSE_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_ask',
    description: '向网页版 Gemini 发送消息并等待完整回复（独立于 Antigravity 额度）。支持指定 model、notebookId（直接在该笔记本内提问）、sessionId 续聊、newChat 新开。',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '要发送给网页版 Gemini 的提示词/问题。' },
        model: { type: 'string', description: '可选：切换的目标模型/模式（如 "自动"、"氦"、"Neon"、"Carbon"）。' },
        notebookId: { type: 'string', description: '可选：在指定笔记本中发起对话。' },
        sessionId: { type: 'string', description: '可选：续聊的对话 ID。' },
        newChat: { type: 'boolean', description: '可选：是否新开一个对话（默认 true 若未指定 sessionId）。' },
        timeoutMs: { type: 'number', description: '可选：等待回复超时毫秒数（默认 120000）。' },
        maxChars: MAXCHARS_PROP,
        verbose: VERBOSE_PROP,
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    name: 'gemini_agent_ask',
    description: '调用网页版 Gemini 新功能 Agent 模式（gemini.google.com/agent）执行云端多步任务并返回结果（电脑与手机端均可无感调用）。',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '要交给 Gemini Agent 执行的任务描述。' },
        timeoutMs: { type: 'number', description: '可选：等待任务结果超时毫秒数（默认 180000）。' },
        maxChars: MAXCHARS_PROP,
        verbose: VERBOSE_PROP,
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
]

export function createMcpHandler(bridge = createGeminiBridge()) {
  return async function handleToolCall(name, args = {}) {
    const verbose = args.verbose === true
    const maxChars = Math.max(0, Number(args.maxChars) || DEFAULT_MAX_CHARS)

    if (name === 'gemini_status') {
      const st = await bridge.checkStatus({ forceProbe: args.forceProbe === true })
      if (verbose) return textResult(st, true, !st.connected)
      const o = { connected: st.connected, engine: st.engine }
      if (st.accountEmail) o.account = st.accountEmail
      if (st.currentModel) o.model = st.currentModel
      if (st.needsLogin) o.needsLogin = true
      if (st.error) o.error = st.error
      return textResult(o, false, !st.connected)
    }

    if (name === 'gemini_list_models') {
      const res = await bridge.listModels()
      if (!res.ok) {
        return textResult({ ok: false, needsLogin: Boolean(res.needsLogin), error: res.error || '读取模型列表失败' }, verbose, true)
      }
      return textResult({ ok: true, currentModel: res.currentModel, models: res.models }, verbose, false)
    }

    if (name === 'gemini_list_chats') {
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100)
      const res = await bridge.listSessions()
      if (!res.connected) {
        return textResult({ connected: false, needsLogin: Boolean(res.needsLogin), error: res.error || 'Gemini 未连接' }, verbose, true)
      }
      const chats = res.sessions.slice(0, limit).map((s) => ({
        id: s.sessionId,
        title: s.title,
        ...(s.active ? { active: true } : {}),
      }))
      return textResult({ count: res.sessions.length, chats }, verbose, false)
    }

    if (name === 'gemini_list_notebooks') {
      const res = await bridge.listNotebooks()
      if (!res.ok) {
        return textResult({ ok: false, needsLogin: Boolean(res.needsLogin), error: res.error || '读取笔记本列表失败' }, verbose, true)
      }
      return textResult({ count: res.notebooks.length, notebooks: res.notebooks }, verbose, false)
    }

    if (name === 'gemini_create_notebook') {
      const nameStr = String(args.name || '').trim()
      if (!nameStr) return textResult({ ok: false, error: 'name 不能为空' }, verbose, true)
      const res = await bridge.createNotebook({ name: nameStr })
      if (!res.ok) return textResult({ ok: false, error: res.error || '创建笔记本失败' }, verbose, true)
      return textResult({ ok: true, notebookId: res.notebookId, title: res.title }, verbose, false)
    }

    if (name === 'gemini_add_chat_to_notebook') {
      const notebookName = String(args.notebookName || '').trim()
      if (!notebookName) return textResult({ ok: false, error: 'notebookName 不能为空' }, verbose, true)
      const res = await bridge.addChatToNotebook({
        sessionId: args.sessionId ? String(args.sessionId) : '',
        chatTitle: args.chatTitle ? String(args.chatTitle) : '',
        notebookName,
      })
      if (!res.ok) return textResult({ ok: false, error: res.error || '归档对话失败' }, verbose, true)
      return textResult({ ok: true, sessionId: res.sessionId, notebookName: res.notebookName }, verbose, false)
    }

    if (name === 'gemini_read_chat') {
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 60)
      const res = await bridge.readHistory({
        sessionId: args.sessionId ? String(args.sessionId) : '',
        notebookId: args.notebookId ? String(args.notebookId) : '',
        limit,
      })
      if (!res.ok) {
        return textResult({ ok: false, needsLogin: Boolean(res.needsLogin), error: res.error || '读取对话失败' }, verbose, true)
      }
      const messages = res.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: clip(m.content, maxChars),
        ...(Array.isArray(m.media) && m.media.length ? { media: m.media } : {}),
        ...(m.isStreaming ? { streaming: true } : {}),
      }))
      return textResult({ sessionId: res.sessionId, notebookId: res.notebookId || '', messages }, verbose, false)
    }

    if (name === 'gemini_ask') {
      const message = String(args.message || '').trim()
      if (!message) {
        return textResult({ ok: false, error: 'message 不能为空' }, verbose, true)
      }
      const sessionId = args.sessionId ? String(args.sessionId).trim() : ''
      const notebookId = args.notebookId ? String(args.notebookId).trim() : ''
      const newChat = typeof args.newChat === 'boolean' ? args.newChat : (!sessionId && !notebookId)
      const model = args.model ? String(args.model).trim() : ''
      const res = await bridge.sendMessage({
        mode: notebookId ? 'notebook' : 'chat',
        sessionId,
        notebookId,
        newChat,
        text: message,
        model,
        timeoutMs: Number(args.timeoutMs) || 120_000,
      })
      if (!res.ok) {
        return textResult({ ok: false, needsLogin: Boolean(res.needsLogin), error: res.error || '发送失败' }, verbose, true)
      }
      const out = {
        ok: true,
        sessionId: res.sessionId || sessionId,
        reply: clip(res.reply || '', maxChars),
      }
      if (res.notebookId || notebookId) out.notebookId = res.notebookId || notebookId
      if (res.model) out.model = res.model
      if (res.partial) out.partial = true
      return textResult(out, verbose, false)
    }

    if (name === 'gemini_agent_ask') {
      const task = String(args.task || '').trim()
      if (!task) {
        return textResult({ ok: false, error: 'task 不能为空' }, verbose, true)
      }
      const res = await bridge.sendMessage({
        mode: 'agent',
        newChat: false,
        text: task,
        timeoutMs: Number(args.timeoutMs) || 180_000,
      })
      if (!res.ok) {
        return textResult({ ok: false, needsLogin: Boolean(res.needsLogin), error: res.error || 'Agent 任务执行失败' }, verbose, true)
      }
      const out = {
        ok: true,
        mode: 'agent',
        reply: clip(res.reply || '', maxChars),
      }
      if (res.partial) out.partial = true
      return textResult(out, verbose, false)
    }

    return textResult({ ok: false, error: `Unknown tool: ${name}` }, verbose, true)
  }
}

export function startStdioServer(bridge = createGeminiBridge()) {
  const handleToolCall = createMcpHandler(bridge)
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

  function send(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n')
  }

  let inFlight = 0
  let stdinClosed = false

  function maybeExit() {
    if (stdinClosed && inFlight === 0) {
      process.exit(0)
    }
  }

  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let req
    try {
      req = JSON.parse(trimmed)
    } catch {
      return
    }
    const { id, method } = req
    if (method === 'notifications/initialized' || id === undefined) return

    inFlight += 1
    void (async () => {
      try {
        if (method === 'initialize') {
          send({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: SERVER_INFO,
            },
          })
          return
        }
        if (method === 'ping') {
          send({ jsonrpc: '2.0', id, result: {} })
          return
        }
        if (method === 'tools/list') {
          send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
          return
        }
        if (method === 'tools/call') {
          const toolName = req.params?.name
          const toolArgs = req.params?.arguments || {}
          const result = await handleToolCall(toolName, toolArgs)
          send({ jsonrpc: '2.0', id, result })
          return
        }
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
      } catch (err) {
        send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err) } })
      } finally {
        inFlight -= 1
        maybeExit()
      }
    })()
  })

  rl.on('close', () => {
    stdinClosed = true
    maybeExit()
  })
}
