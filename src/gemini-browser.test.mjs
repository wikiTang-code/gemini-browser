import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildGeminiChatUrl,
  buildGeminiNotebookUrl,
  classifyGeminiPage,
  pageViewFromUrl,
  parseGeminiChatIdFromUrl,
  parseGeminiNotebookIdFromUrl,
  sanitizeUserQueryText,
} from './gemini-dom.mjs'
import { createMcpHandler, TOOLS } from './mcp-server.mjs'
import { resolveProxyServer } from './paths.mjs'

test('parseGeminiChatIdFromUrl extracts /app/<id> across formats', () => {
  assert.equal(parseGeminiChatIdFromUrl('https://gemini.google.com/app/abc123def456'), 'abc123def456')
  assert.equal(parseGeminiChatIdFromUrl('https://gemini.google.com/u/0/app/xyz987654321?hl=zh'), 'xyz987654321')
  assert.equal(parseGeminiChatIdFromUrl('https://gemini.google.com/app'), '')
  assert.equal(parseGeminiChatIdFromUrl('https://accounts.google.com/ServiceLogin'), '')
})

test('pageViewFromUrl classifies chat, agent, and notebook pages', () => {
  const id = '9c579368-bd80-47a8-8f46-9f03d1c9036d'
  assert.deepEqual(pageViewFromUrl(`https://gemini.google.com/notebook/${id}`), { mode: 'notebook', sessionId: '', notebookId: id })
  assert.deepEqual(pageViewFromUrl('https://gemini.google.com/agent'), { mode: 'agent', sessionId: '', notebookId: '' })
  assert.deepEqual(pageViewFromUrl('https://gemini.google.com/app/abc123def456'), { mode: 'chat', sessionId: 'abc123def456', notebookId: '' })
  assert.deepEqual(pageViewFromUrl('https://accounts.google.com/ServiceLogin'), { mode: '', sessionId: '', notebookId: '' })
})

test('parseGeminiNotebookIdFromUrl and buildGeminiNotebookUrl work cleanly', () => {
  const id = '9c579368-bd80-47a8-8f46-9f03d1c9036d'
  assert.equal(parseGeminiNotebookIdFromUrl(`https://gemini.google.com/notebook/${id}`), id)
  assert.equal(buildGeminiNotebookUrl(id), `https://gemini.google.com/notebook/${id}`)
  assert.equal(buildGeminiNotebookUrl('../bad'), 'https://gemini.google.com/notebooks/create')
})

test('buildGeminiChatUrl sanitizes session ids', () => {
  assert.equal(buildGeminiChatUrl('abc123def456'), 'https://gemini.google.com/app/abc123def456')
  assert.equal(buildGeminiChatUrl(''), 'https://gemini.google.com/app')
  assert.equal(buildGeminiChatUrl('../bad'), 'https://gemini.google.com/app')
})

test('sanitizeUserQueryText strips screen-reader prefix and duplicated text', () => {
  assert.equal(sanitizeUserQueryText('你说 测试一下\n\n测试一下'), '测试一下')
  assert.equal(sanitizeUserQueryText('You said hello\n\nhello'), 'hello')
  assert.equal(sanitizeUserQueryText('普通消息'), '普通消息')
})

test('classifyGeminiPage detects network errors and verification pages', () => {
  assert.match(classifyGeminiPage({ href: 'chrome-error://chromewebdata/', errCode: 'ERR_CONNECTION_RESET' }) || '', /无法连接/)
  assert.match(classifyGeminiPage({ href: 'https://www.google.com/sorry/index' }) || '', /安全验证/)
  assert.equal(classifyGeminiPage({ href: 'https://gemini.google.com/app', title: 'Gemini', errCode: '' }), null)
})

test('resolveProxyServer respects precedence and defaults to empty (system auto)', () => {
  assert.equal(resolveProxyServer({}, {}), '')
  assert.equal(resolveProxyServer({}, { proxyServer: 'http://127.0.0.1:7897' }), 'http://127.0.0.1:7897')
  assert.equal(
    resolveProxyServer({ GEMINI_PROXY_SERVER: 'http://127.0.0.1:8888' }, { proxyServer: 'http://127.0.0.1:7897' }),
    'http://127.0.0.1:8888',
  )
})

test('MCP handler exposes all 9 tools and routes agent/notebook calls cleanly', async () => {
  assert.deepEqual(TOOLS.map((t) => t.name), [
    'gemini_status',
    'gemini_list_models',
    'gemini_list_chats',
    'gemini_list_notebooks',
    'gemini_create_notebook',
    'gemini_add_chat_to_notebook',
    'gemini_read_chat',
    'gemini_ask',
    'gemini_agent_ask',
  ])

  const calls = []
  const fakeBridge = {
    async checkStatus() {
      return { connected: true, needsLogin: false, engine: 'headless', accountEmail: 'u@example.com', currentModel: '氦', proxy: 'system-auto' }
    },
    async listModels() {
      return { ok: true, currentModel: '氦', models: [{ id: 'Neon', label: 'Neon', active: false }] }
    },
    async listSessions() {
      return { connected: true, sessions: [{ sessionId: 'chat001', title: 'Test Chat', active: true }] }
    },
    async listNotebooks() {
      return { ok: true, notebooks: [{ notebookId: 'nb-1', title: 'AI学习和实战', active: false }] }
    },
    async createNotebook(opts) {
      calls.push(['createNotebook', opts])
      return { ok: true, notebookId: 'nb-2', title: opts.name }
    },
    async addChatToNotebook(opts) {
      calls.push(['addChatToNotebook', opts])
      return { ok: true, sessionId: opts.sessionId, notebookName: opts.notebookName }
    },
    async readHistory(opts) {
      calls.push(['readHistory', opts])
      return { ok: true, sessionId: 'chat001', notebookId: opts.notebookId || '', messages: [] }
    },
    async sendMessage(opts) {
      calls.push(['sendMessage', opts])
      return { ok: true, mode: opts.mode, sessionId: 'chat002', notebookId: opts.notebookId || '', reply: 'done', model: opts.model }
    },
  }

  const handle = createMcpHandler(fakeBridge)

  const nbs = await handle('gemini_list_notebooks', {})
  assert.equal(nbs.isError, false)
  assert.equal(JSON.parse(nbs.content[0].text).count, 1)

  const created = await handle('gemini_create_notebook', { name: '新笔记本' })
  assert.equal(created.isError, false)
  assert.equal(JSON.parse(created.content[0].text).notebookId, 'nb-2')

  const archived = await handle('gemini_add_chat_to_notebook', { sessionId: 'chat001', notebookName: 'AI学习和实战' })
  assert.equal(archived.isError, false)
  assert.equal(JSON.parse(archived.content[0].text).ok, true)

  const agentRes = await handle('gemini_agent_ask', { task: '总结最新动态' })
  assert.equal(agentRes.isError, false)
  assert.equal(JSON.parse(agentRes.content[0].text).mode, 'agent')
  assert.equal(calls.find((c) => c[0] === 'sendMessage')[1].mode, 'agent')
})
