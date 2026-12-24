import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { createGeminiBridge, type GeminiBridge } from './gemini-bridge.mjs'
import { CONFIG_DIR } from './paths.mjs'
import type { GeminiBootstrapResult, GeminiMode, GeminiStatusResult, GeminiStreamPatch } from './protocol'

const STATUS_BAR_ID = 'gemini-browser-status'
const PANEL_ID = 'gemini-browser-chat'
const HOST_PROMPT_MAX = 3900

function resolveOrcaBin(): string {
  if (process.env.ORCA_CLI_COMMAND && existsSync(process.env.ORCA_CLI_COMMAND)) {
    return process.env.ORCA_CLI_COMMAND
  }
  if (process.platform === 'win32') {
    const candidates = [
      join(process.cwd(), 'resources', 'bin', 'orca.exe'),
      join(dirname(process.execPath), 'resources', 'bin', 'orca.exe'),
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe') : '',
    ].filter(Boolean)
    for (const p of candidates) {
      if (existsSync(p)) return p
    }
    return 'orca.exe'
  }
  return existsSync('/Applications/Orca.app/Contents/Resources/bin/orca')
    ? '/Applications/Orca.app/Contents/Resources/bin/orca'
    : 'orca'
}

function runOrcaCli(args: string[], timeoutMs = 12_000): Promise<{ ok: boolean; data?: any }> {
  const bin = resolveOrcaBin()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true })
    let out = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGTERM') } catch {}
      resolve({ ok: false })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => { out += c })
    child.on('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: false })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(out.trim())
        resolve({ ok: Boolean(parsed?.ok ?? code === 0), data: parsed })
      } catch {
        resolve({ ok: code === 0 })
      }
    })
  })
}

let activeBridge: GeminiBridge | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const bridge = createGeminiBridge({
    log: (msg) => orca.log(msg),
  })
  activeBridge = bridge

  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const mcpPath = join(here, 'mcp-server.mjs')
    if (existsSync(mcpPath)) {
      void mkdir(CONFIG_DIR, { recursive: true })
        .then(() => writeFile(join(CONFIG_DIR, 'mcp-entry.json'), JSON.stringify({ path: mcpPath }, null, 2) + '\n', 'utf8'))
        .catch(() => {})
    }
  } catch {}

  let lastStatus: GeminiStatusResult | null = null

  function updateStatusBar(st: GeminiStatusResult): void {
    const merged: GeminiStatusResult = st.connected && lastStatus?.connected
      ? {
          ...lastStatus,
          ...st,
          accountEmail: st.accountEmail ?? lastStatus.accountEmail,
          sessionsCount: st.sessionsCount ?? lastStatus.sessionsCount,
          currentModel: st.currentModel || lastStatus.currentModel,
        }
      : st
    lastStatus = merged
    const modelTag = merged.currentModel ? ` · ${merged.currentModel.split(' ')[0]}` : ''
    const text = merged.connected
      ? `Gemini${modelTag}${merged.sessionsCount ? ` (${merged.sessionsCount})` : ''}`
      : merged.needsLogin
        ? 'Gemini · 需登录'
        : 'Gemini (Web)'
    const tooltip = merged.connected
      ? `网页版 Gemini 已就绪${merged.accountEmail ? ` (${merged.accountEmail})` : ''}${merged.currentModel ? ` · 模型: ${merged.currentModel}` : ''}`
      : merged.error || '打开网页版 Gemini 面板'
    void orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ID,
        text,
        tone: merged.connected ? 'neutral' : 'warning',
        tooltip,
      })
      .catch(() => {})
  }

  async function loadBootstrap(forceProbe = false): Promise<GeminiBootstrapResult> {
    const status = await bridge.checkStatus({ forceProbe, includeModels: true })
    updateStatusBar(status)
    if (!status.connected) {
      return { status, sessions: [], notebooks: [], activeSessionId: '', messages: [], currentModel: '', models: [] }
    }
    const list = await bridge.listSessions()
    const nbs = await bridge.listNotebooks().catch(() => ({ ok: false, notebooks: [] }))
    const activeSessionId = list.activeSessionId || status.activeSessionId || ''
    const hist = await bridge.readHistory({ sessionId: activeSessionId, limit: 30 })
    return {
      status: { ...status, sessionsCount: list.sessions.length },
      sessions: list.sessions,
      notebooks: nbs.ok && Array.isArray(nbs.notebooks) ? nbs.notebooks : [],
      activeSessionId: hist.sessionId || activeSessionId,
      messages: hist.ok ? hist.messages : [],
      currentModel: status.currentModel || '',
      models: Array.isArray(status.models) ? status.models : [],
    }
  }

  orca.panels.handle('gemini.bootstrap', async (input?: { forceProbe?: boolean }) => {
    return await loadBootstrap(Boolean(input?.forceProbe))
  })

  orca.panels.handle('gemini.refresh', async () => {
    return await loadBootstrap(true)
  })

  orca.panels.handle('gemini.peek', async () => {
    return await bridge.peekHistory({ limit: 40 })
  })

  orca.panels.handle('gemini.listModels', async () => {
    return await bridge.listModels()
  })

  orca.panels.handle('gemini.listNotebooks', async () => {
    return await bridge.listNotebooks()
  })

  orca.panels.handle('gemini.createNotebook', async (input?: { name?: string }) => {
    return await bridge.createNotebook({ name: String(input?.name || '') })
  })

  orca.panels.handle('gemini.addChatToNotebook', async (input?: { sessionId?: string; chatTitle?: string; notebookName?: string }) => {
    return await bridge.addChatToNotebook({
      sessionId: input?.sessionId ? String(input.sessionId) : '',
      chatTitle: input?.chatTitle ? String(input.chatTitle) : '',
      notebookName: String(input?.notebookName || ''),
    })
  })

  orca.panels.handle('gemini.selectModel', async (input?: { model?: string }) => {
    const model = String(input?.model || '').trim()
    if (!model) return { ok: false, error: '模型名称不能为空' }
    const res = await bridge.selectModel(model)
    if (res.ok) {
      updateStatusBar({
        connected: true,
        needsLogin: false,
        engine: 'headless',
        proxy: 'system-auto',
        currentModel: res.model || model,
      })
    }
    return res
  })

  orca.panels.handle('gemini.selectSession', async (input?: { sessionId?: string; notebookId?: string; mode?: GeminiMode }) => {
    const sid = String(input?.sessionId || '').trim()
    const nb = String(input?.notebookId || '').trim()
    const mode: GeminiMode = input?.mode === 'agent' ? 'agent' : nb ? 'notebook' : 'chat'
    const hist = await bridge.readHistory({ sessionId: sid, notebookId: nb, mode, limit: 40 })
    return {
      ok: hist.ok,
      sessionId: hist.sessionId || sid,
      notebookId: hist.notebookId || nb,
      messages: hist.messages,
      error: hist.error,
    }
  })

  orca.panels.handle(
    'gemini.send',
    async (input?: { mode?: GeminiMode; sessionId?: string; notebookId?: string; newChat?: boolean; text?: string; model?: string; streamId?: string }) => {
      const text = String(input?.text || '').trim()
      if (!text) return { ok: false, error: '请输入内容' }
      const mode: GeminiMode = input?.mode === 'agent' ? 'agent' : input?.notebookId ? 'notebook' : 'chat'
      const streamId = input?.streamId ? String(input.streamId) : ''
      const sessionId = input?.sessionId ? String(input.sessionId) : ''
      const notebookId = input?.notebookId ? String(input.notebookId) : ''
      let pendingStream: GeminiStreamPatch | null = null
      let streamTimer: ReturnType<typeof setTimeout> | null = null
      const flushStream = () => {
        if (streamTimer) {
          clearTimeout(streamTimer)
          streamTimer = null
        }
        if (!pendingStream) return
        const payload = pendingStream
        pendingStream = null
        orca.panels.post('gemini.sessionsUpdated', { stream: payload })
      }
      const onChunk = streamId
        ? (chunk: { text?: string; delta?: string; done?: boolean }) => {
            pendingStream = {
              streamId,
              mode,
              sessionId,
              notebookId,
              text: chunk.text,
              delta: chunk.delta,
              done: Boolean(chunk.done),
            }
            if (chunk.done) flushStream()
            else if (!streamTimer) streamTimer = setTimeout(flushStream, 75)
          }
        : undefined
      let res: Awaited<ReturnType<GeminiBridge['sendMessage']>>
      try {
        res = await bridge.sendMessage({
          mode,
          sessionId,
          notebookId,
          newChat: Boolean(input?.newChat),
          text,
          model: input?.model ? String(input.model) : '',
          timeoutMs: mode === 'agent' ? 180_000 : 120_000,
          ...(onChunk ? { onChunk } : {}),
        })
      } finally {
        flushStream()
      }
      if (res.ok) {
        const list = await bridge.listSessions().catch(() => null)
        if (list?.connected) {
          updateStatusBar({
            connected: true,
            needsLogin: false,
            engine: 'headless',
            proxy: 'system-auto',
            accountEmail: list.accountEmail,
            currentModel: res.model || '',
            sessionsCount: list.sessions.length,
          })
          orca.panels.post('gemini.sessionsUpdated', {
            sessions: list.sessions,
            activeSessionId: res.sessionId || list.activeSessionId || '',
          })
        }
      }
      return res
    },
  )

  orca.panels.handle('gemini.saveMedia', async (input?: { url?: string; kind?: 'image' | 'video' }) => {
    return await bridge.saveMedia({ url: String(input?.url || ''), kind: input?.kind === 'video' ? 'video' : 'image' })
  })

  orca.panels.handle('gemini.openExternal', async (input?: { target?: string }) => {
    return await bridge.openInBrowser(String(input?.target || 'gemini'))
  })

  orca.panels.handle('gemini.openLogin', async () => {
    return await bridge.openLoginWindow({
      onLoggedIn: async ({ email }) => {
        const st: GeminiStatusResult = {
          connected: true,
          needsLogin: false,
          engine: 'headless',
          proxy: 'system-auto',
          accountEmail: email,
        }
        updateStatusBar(st)
        orca.panels.post('gemini.loggedIn', { email })
        void orca.host
          .call('notifications.show', {
            title: 'Gemini (Web) 登录成功',
            body: `${email || 'Google 账号'} 已接入，后续将自动后台静默运行。`,
          })
          .catch(() => {})
      },
    })
  })

  orca.panels.handle('gemini.logout', async () => {
    await bridge.logout()
    const st: GeminiStatusResult = {
      connected: false,
      needsLogin: true,
      engine: 'none',
      proxy: 'system-auto',
    }
    updateStatusBar(st)
    return { ok: true }
  })

  const DISPATCH_AGENTS = ['antigravity', 'codex', 'claude', 'grok', 'cursor']

  function cliError(data: any, fallback: string): string {
    return String(data?.error?.message || data?.error || fallback)
  }

  orca.panels.handle('gemini.dispatchTargets', async () => {
    const [agentsRes, listRes, botRes]: any[] = await Promise.all([
      orca.host.call('agents.list').catch(() => null),
      runOrcaCli(['agent', 'list', '--json'], 15_000),
      runOrcaCli(['bot', 'list', '--json'], 15_000),
    ])
    const names = new Set(DISPATCH_AGENTS)
    for (const row of agentsRes?.agents || []) {
      const name = String(row?.agent || '').trim()
      if (/^[a-z0-9][a-z0-9._-]{0,40}$/i.test(name)) names.add(name)
    }
    const chats = (listRes?.ok ? listRes.data?.result?.agents || [] : [])
      .filter((row: any) => row?.kind === 'chat' && typeof row.orcaSessionId === 'string' && row.orcaSessionId)
      .slice(0, 12)
      .map((row: any) => ({
        id: String(row.orcaSessionId),
        agent: String(row.agent || 'agent'),
        title: String(row.title || row.workspace || '未命名对话').slice(0, 60),
        state: String(row.state || ''),
      }))
    const bots = (botRes?.ok ? botRes.data?.result?.bots || [] : [])
      .filter((bot: any) => bot?.id && bot?.name)
      .map((bot: any) => ({
        id: String(bot.id),
        name: String(bot.name),
        agent: String(bot.agent || ''),
        paused: Boolean(bot.paused),
        serverOn: bot.server?.on ? String(bot.server.on) : '',
      }))
    return {
      ok: true,
      agents: [...names],
      chats,
      bots,
      listError: listRes?.ok ? '' : cliError(listRes?.data, ''),
      botError: botRes?.ok ? '' : cliError(botRes?.data, ''),
    }
  })

  async function dispatchBody(raw: string): Promise<{ text: string; file?: string }> {
    const header = '请基于以下来自网页版 Gemini 的回复继续处理：\n\n'
    const full = header + raw
    if (Buffer.byteLength(full) <= 6000) return { text: full }
    const file = join(tmpdir(), `gemini-dispatch-${Date.now()}.md`)
    await writeFile(file, full, 'utf8')
    return { text: `请先读取这个文件，再基于其中网页版 Gemini 的回复继续处理：\n${file}`, file }
  }

  orca.panels.handle('gemini.dispatch', async (input?: { text?: string; target?: string; agent?: string; sessionId?: string; botId?: string; serverOn?: string }) => {
    const raw = String(input?.text || '').trim()
    if (!raw) return { ok: false, error: '没有可派发的内容' }
    const target = input?.target === 'agent' || input?.target === 'bot' ? input.target : 'new'
    const body = await dispatchBody(raw)

    if (target === 'agent') {
      const sessionId = String(input?.sessionId || '').replace(/^orca_session_id:/, '')
      if (!/^[0-9a-z-]{8,80}$/i.test(sessionId)) return { ok: false, error: '没有选中要派发的 Agent 对话' }
      const res = await runOrcaCli(['agent', 'send', '--id', `orca_session_id:${sessionId}`, '--text', body.text, '--json'], 30_000)
      if (!res.ok) return { ok: false, error: cliError(res.data, '发送到现有 Agent 失败') }
      return { ok: true, note: body.file ? `已发给现有 Agent，长文在 ${body.file}` : '已发给现有 Agent' }
    }

    if (target === 'bot') {
      const botId = String(input?.botId || '').trim()
      if (!botId) return { ok: false, error: '没有选中 Bot' }
      const file = body.file || join(tmpdir(), `gemini-dispatch-${Date.now()}.md`)
      if (!body.file) await writeFile(file, body.text, 'utf8')
      const args = ['orchestration', 'send']
      const serverOn = String(input?.serverOn || '').trim()
      if (serverOn) args.push('--on', serverOn)
      args.push('--to', `bot:${botId}`, '--subject', '来自网页版 Gemini', '--body-file', file, '--json')
      const res = await runOrcaCli(args, 30_000)
      if (!res.ok) return { ok: false, error: cliError(res.data, '发送到 Bot 失败') }
      return { ok: true, note: '已发给 Bot' }
    }

    const agent = String(input?.agent || 'antigravity').trim() || 'antigravity'
    const ctx: any = await orca.host.call('workspace.readContext').catch(() => null)
    let workspaceId = ctx?.workspaceId ? String(ctx.workspaceId) : ''
    if (!workspaceId) {
      const wsRes: any = await orca.host.call('workspace.list').catch(() => null)
      workspaceId = wsRes?.workspaces?.[0]?.id ? String(wsRes.workspaces[0].id) : ''
    }
    if (!workspaceId) return { ok: false, error: '未检测到活跃工作区，请先在 Orca 中打开一个项目。' }
    const prompt = body.text.length <= HOST_PROMPT_MAX ? body.text : body.text.slice(0, HOST_PROMPT_MAX - 20) + '\n\n…（内容已截断）'
    const res = await orca.host.call('agent.launch', { workspaceId, agent, prompt })
    return { ok: true, note: `已新开 ${agent}`, res }
  })

  orca.commands.register('gemini-browser.openPanel', async () => {
    await runOrcaCli(['plugin', 'open', 'local.gemini-browser', '--panel', PANEL_ID, '--json'], 10_000)
    return { opened: true }
  })

  void bridge.checkStatus({ forceProbe: false }).then((st) => {
    updateStatusBar(st)
  }).catch(() => {})
}

export async function deactivate(): Promise<void> {
  if (activeBridge) {
    await activeBridge.shutdown().catch(() => {})
    activeBridge = null
  }
}
