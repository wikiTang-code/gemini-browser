import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { createGeminiBridge, type GeminiBridge } from './gemini-bridge.mjs'
import { CONFIG_DIR } from './paths.mjs'
import type { GeminiBootstrapResult, GeminiMode, GeminiStatusResult } from './protocol'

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

  function updateStatusBar(st: GeminiStatusResult): void {
    const modelTag = st.currentModel ? ` · ${st.currentModel.split(' ')[0]}` : ''
    const text = st.connected
      ? `Gemini${modelTag}${st.sessionsCount ? ` (${st.sessionsCount})` : ''}`
      : st.needsLogin
        ? 'Gemini · 需登录'
        : 'Gemini (Web)'
    const tooltip = st.connected
      ? `网页版 Gemini 已就绪${st.accountEmail ? ` (${st.accountEmail})` : ''}${st.currentModel ? ` · 模型: ${st.currentModel}` : ''}`
      : st.error || '打开网页版 Gemini 面板'
    void orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ID,
        text,
        tone: st.connected ? 'neutral' : 'warning',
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
    async (input?: { mode?: GeminiMode; sessionId?: string; notebookId?: string; newChat?: boolean; text?: string; model?: string }) => {
      const text = String(input?.text || '').trim()
      if (!text) return { ok: false, error: '请输入内容' }
      const mode: GeminiMode = input?.mode === 'agent' ? 'agent' : input?.notebookId ? 'notebook' : 'chat'
      const res = await bridge.sendMessage({
        mode,
        sessionId: input?.sessionId ? String(input.sessionId) : '',
        notebookId: input?.notebookId ? String(input.notebookId) : '',
        newChat: Boolean(input?.newChat),
        text,
        model: input?.model ? String(input.model) : '',
        timeoutMs: mode === 'agent' ? 180_000 : 120_000,
      })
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

  orca.panels.handle('gemini.dispatch', async (input?: { text?: string; agent?: string }) => {
    const raw = String(input?.text || '').trim()
    if (!raw) return { ok: false, error: '没有可派发的内容' }
    const agent = String(input?.agent || 'antigravity').trim() || 'antigravity'
    const ctx: any = await orca.host.call('workspace.readContext').catch(() => null)
    let workspaceId = ctx?.workspaceId ? String(ctx.workspaceId) : ''
    if (!workspaceId) {
      const wsRes: any = await orca.host.call('workspace.list').catch(() => null)
      workspaceId = wsRes?.workspaces?.[0]?.id ? String(wsRes.workspaces[0].id) : ''
    }
    if (!workspaceId) {
      return { ok: false, error: '未检测到活跃工作区，请先在 Orca 中打开一个项目。' }
    }
    const header = '请基于以下来自网页版 Gemini 的回复继续处理：\n\n'
    const prompt =
      header.length + raw.length <= HOST_PROMPT_MAX
        ? header + raw
        : header + raw.slice(0, HOST_PROMPT_MAX - header.length - 20) + '\n\n…（内容已截断）'

    const res = await orca.host.call('agent.launch', {
      workspaceId,
      agent,
      prompt,
    })
    return { ok: true, res }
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
