import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { join } from 'node:path'
import { CdpSession, cdpOnce } from './cdp-client.mjs'
import { classifyGeminiPage, GEMINI_DOM_SOURCE, GEMINI_ORIGIN } from './gemini-dom.mjs'
import { resolvePaths } from './paths.mjs'

const DEFAULT_IDLE_REAP_MS = (() => {
  const v = Number(process.env.GEMINI_IDLE_REAP_MS ?? 10 * 60 * 1000)
  if (!(v > 0)) return 0
  return Math.max(v, 30_000)
})()
const DISK_CACHE_BYTES = Number(process.env.GEMINI_CHROME_DISK_CACHE_BYTES ?? 32 * 1024 * 1024)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

export function resolveChromeBinary(platform = process.platform, env = process.env, fileExists = existsSync) {
  const envBin = env.GEMINI_CHROME_BIN || env.CHROME_BIN
  if (envBin && fileExists(envBin)) return envBin

  const candidates =
    platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ].filter(Boolean)
      : platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
          ]

  for (const c of candidates) {
    if (fileExists(c)) return c
  }
  return null
}

async function fetchJson(url, timeoutMs = 3000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function waitForDevTools(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1500)
    if (ver?.webSocketDebuggerUrl) return ver
    await sleep(250)
  }
  return null
}

async function listPageTargets(port) {
  const list = await fetchJson(`http://127.0.0.1:${port}/json/list`, 2500)
  if (!Array.isArray(list)) return []
  return list.filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl)
}

export function createHeadlessBrowser(options = {}) {
  const paths = options.dataDir
    ? {
        dataDir: options.dataDir,
        proxyServer: options.proxyServer ?? '',
        chromeProfileDir: join(options.dataDir, 'chrome-profile'),
        chromeCacheDir: join(options.dataDir, 'chrome-cache'),
        engineStateFile: join(options.dataDir, 'engine.json'),
        readyFile: join(options.dataDir, 'headless-ready.json'),
      }
    : resolvePaths()

  const dataDir = paths.dataDir
  const profileDir = paths.chromeProfileDir
  const cacheDir = paths.chromeCacheDir
  const stateFile = paths.engineStateFile
  const readyFile = paths.readyFile
  const idleReapMs = options.idleReapMs ?? DEFAULT_IDLE_REAP_MS
  const log = typeof options.log === 'function' ? options.log : (msg) => console.error(`[gemini-browser] ${msg}`)
  const spawn = typeof options.spawn === 'function' ? options.spawn : nodeSpawn

  let activePage = null // { port, targetId, wsUrl, url, mode }
  let cdp = null
  let reapTimer = null
  let loginInProgress = false

  function armIdleReap() {
    if (reapTimer) clearTimeout(reapTimer)
    reapTimer = null
    if (!(idleReapMs > 0)) return
    reapTimer = setTimeout(() => {
      void shutdown().catch(() => {})
    }, idleReapMs)
    if (typeof reapTimer.unref === 'function') reapTimer.unref()
  }

  async function isReady() {
    try {
      const raw = JSON.parse(await readFile(readyFile, 'utf8'))
      return Boolean(raw?.loggedIn)
    } catch {
      return false
    }
  }

  async function readReadyMeta() {
    try {
      const raw = JSON.parse(await readFile(readyFile, 'utf8'))
      return raw && typeof raw === 'object' ? raw : null
    } catch {
      return null
    }
  }

  async function setReady(loggedIn, accountEmail = '') {
    await mkdir(dataDir, { recursive: true })
    if (loggedIn) {
      await writeFile(
        readyFile,
        JSON.stringify({ loggedIn: true, accountEmail: accountEmail || '', updatedAt: Date.now() }, null, 2) + '\n',
        'utf8',
      )
    } else {
      await rm(readyFile, { force: true }).catch(() => {})
    }
  }

  async function readEngineState() {
    try {
      const raw = JSON.parse(await readFile(stateFile, 'utf8'))
      return raw && typeof raw === 'object' ? raw : null
    } catch {
      return null
    }
  }

  async function writeEngineState(state) {
    await mkdir(dataDir, { recursive: true })
    await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8')
  }

  async function clearEngineState() {
    await rm(stateFile, { force: true }).catch(() => {})
  }

  function closeSessionOnly() {
    if (cdp) {
      try { cdp.close() } catch {}
      cdp = null
    }
    activePage = null
  }

  async function closeEngineAtPort(port, pid) {
    if (port) {
      const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200)
      if (ver?.webSocketDebuggerUrl) {
        await cdpOnce(ver.webSocketDebuggerUrl, 'Browser.close', {}, 3000).catch(() => {})
        // Wait briefly for profile lock release
        for (let i = 0; i < 15; i++) {
          const check = await fetchJson(`http://127.0.0.1:${port}/json/version`, 400)
          if (!check) break
          await sleep(200)
        }
      }
    }
    if (pid && Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 'SIGTERM') } catch {}
    }
  }

  async function shutdown() {
    if (reapTimer) clearTimeout(reapTimer)
    reapTimer = null
    const st = await readEngineState()
    const port = activePage?.port || st?.port
    const pid = st?.pid
    closeSessionOnly()
    if (port || pid) {
      await closeEngineAtPort(port, pid)
      await clearEngineState()
      log('已静默回收无头 Chrome 进程以释放内存')
    }
  }

  function buildChromeArgs(port, { headless }) {
    const currentPaths = options.dataDir ? paths : resolvePaths()
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      `--disk-cache-dir=${cacheDir}`,
      `--disk-cache-size=${DISK_CACHE_BYTES}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--disable-background-networking',
      '--disable-sync',
      '--metrics-recording-only',
      '--mute-audio',
      '--window-size=1280,860',
    ]
    if (currentPaths.proxyServer) {
      args.push(`--proxy-server=${currentPaths.proxyServer}`)
    }
    if (headless) {
      args.push('--headless=new', '--disable-gpu')
    }
    args.push(`${GEMINI_ORIGIN}/app`)
    return args
  }

  async function ensureHeadlessRunning() {
    // 1. Reuse ANY existing healthy Chrome engine (headless OR external desktop window)
    const st = await readEngineState()
    if (st?.port && (st.mode === 'headless' || st.mode === 'external')) {
      const ver = await fetchJson(`http://127.0.0.1:${st.port}/json/version`, 1500)
      if (ver?.webSocketDebuggerUrl) {
        return { port: st.port, pid: st.pid, mode: st.mode, reused: true }
      }
      await clearEngineState()
    }

    const bin = resolveChromeBinary()
    if (!bin) {
      throw new Error('未找到本机 Chrome 或 Edge 浏览器，请先安装 Google Chrome 或设置 GEMINI_CHROME_BIN。')
    }

    await mkdir(profileDir, { recursive: true })
    await mkdir(cacheDir, { recursive: true })
    const port = await getFreePort()
    const args = buildChromeArgs(port, { headless: true })

    log(`正在后台静默启动无头 Chrome (port ${port})`)
    const child = spawn(bin, args, {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
    })
    child.unref()

    const ver = await waitForDevTools(port, 15_000)
    if (!ver) {
      try { process.kill(child.pid) } catch {}
      throw new Error('后台无头 Chrome 启动超时，请确认本机 Chrome 可正常启动。')
    }

    await writeEngineState({ port, pid: child.pid, mode: 'headless', startedAt: Date.now() })
    return { port, pid: child.pid, reused: false }
  }

  async function ensurePage() {
    if (activePage && cdp) {
      const targets = await listPageTargets(activePage.port)
      if (targets.some((t) => t.id === activePage.targetId)) {
        armIdleReap()
        return { cdp, page: activePage }
      }
      closeSessionOnly()
    }

    const { port, mode } = await ensureHeadlessRunning()
    let targets = await listPageTargets(port)
    let target = targets.find((t) => /gemini\.google\.com\/app/i.test(String(t.url || '')))
      || targets.find((t) => /gemini\.google\.com/i.test(String(t.url || '')))
      || (mode === 'headless' ? targets[0] : null)

    if (!target) {
      // Open a fresh Gemini tab via DevTools HTTP endpoint (Chrome 115+ prefers PUT)
      const newUrl = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(`${GEMINI_ORIGIN}/app`)}`
      const created = await fetch(newUrl, { method: 'PUT' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        || await fetchJson(newUrl, 3000)
      if (created?.webSocketDebuggerUrl) target = created
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error('未能获取到 Chrome 的 Gemini 页面句柄。')
    }

    activePage = {
      port,
      targetId: target.id,
      wsUrl: target.webSocketDebuggerUrl,
      url: target.url || '',
      mode: mode || 'headless',
    }
    cdp = new CdpSession(target.webSocketDebuggerUrl)
    await cdp.open()
    await cdp.call('Page.enable', {}, 5000).catch(() => {})
    await cdp.call('Runtime.enable', {}, 5000).catch(() => {})

    // Navigate to Gemini if the tab is on about:blank or another origin
    const href = await cdp.evalValue('String(location.href || "")', 5000).catch(() => '')
    if (!/gemini\.google\.com/i.test(String(href || ''))) {
      await navigateTo(`${GEMINI_ORIGIN}/app`)
    }

    armIdleReap()
    return { cdp, page: activePage }
  }

  async function navigateTo(url, waitMs = 15_000) {
    const { cdp: session } = await ensurePage()
    const current = await session.evalValue('String(location.href || "")', 5000).catch(() => '')
    if (String(current) !== url) {
      await session.call('Page.navigate', { url }, 15_000)
    }
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      const state = await session
        .evalValue(
          `(() => { ${GEMINI_DOM_SOURCE}\n return { readyState: document.readyState, href: String(location.href || ''), title: String(document.title || ''), errCode: String((document.querySelector('.error-code') || {}).textContent || '').trim(), hasEditor: Boolean(findEditor(document)), signIn: findSignInGate(document) }; })()`,
          5000,
        )
        .catch(() => null)
      if (state) {
        const blocked = classifyGeminiPage(state)
        if (blocked) throw new Error(blocked)
        if (state.signIn) return state
        if (state.readyState === 'complete' && state.hasEditor) return state
      }
      await sleep(350)
    }
    return null
  }

  async function evaluate(fnBody, timeoutMs = 20_000) {
    const { cdp: session } = await ensurePage()
    armIdleReap()
    return await session.evalValue(`(() => { ${GEMINI_DOM_SOURCE}\n ${fnBody} })()`, timeoutMs)
  }

  async function insertText(text) {
    const { cdp: session } = await ensurePage()
    armIdleReap()
    await session.insertText(text)
  }

  async function pressEnter() {
    const { cdp: session } = await ensurePage()
    armIdleReap()
    await session.pressEnter()
  }

  /**
   * Opens a visible desktop Chrome window using the exact same persistent profile
   * so the user signs in once on desktop; once signed in, closes the window so
   * all future calls run 100% silently in headless mode.
   */
  async function openLoginWindow({ onLoggedIn } = {}) {
    if (loginInProgress) {
      return { ok: true, alreadyOpen: true, message: '登录窗口已在打开中，请在桌面 Chrome 中完成 Google 登录。' }
    }
    const bin = resolveChromeBinary()
    if (!bin) {
      return { ok: false, error: '未找到本机 Chrome 或 Edge 浏览器。' }
    }

    // Must close headless engine first so profile lock is released cleanly
    await shutdown()
    await mkdir(profileDir, { recursive: true })
    await mkdir(cacheDir, { recursive: true })

    const port = await getFreePort()
    const args = buildChromeArgs(port, { headless: false })
    loginInProgress = true

    log(`打开一次性桌面登录窗口 (port ${port})`)
    const child = spawn(bin, args, {
      stdio: 'ignore',
      detached: true,
    })
    child.unref()
    await writeEngineState({ port, pid: child.pid, mode: 'login', startedAt: Date.now() })

    // Background watcher: waits up to 5 minutes for user to finish Google login
    void (async () => {
      try {
        const ver = await waitForDevTools(port, 15_000)
        if (!ver) return
        const deadline = Date.now() + 5 * 60 * 1000
        while (Date.now() < deadline) {
          const targets = await listPageTargets(port)
          if (!targets.length) break // user closed the window manually
          const gemTarget =
            targets.find((t) => /gemini\.google\.com/i.test(String(t.url || ''))) || targets[0]
          if (gemTarget?.webSocketDebuggerUrl) {
            const probeSession = new CdpSession(gemTarget.webSocketDebuggerUrl, { idleCloseMs: 0 })
            try {
              const probe = await probeSession.evalValue(
                `(() => { ${GEMINI_DOM_SOURCE}\n return { loggedIn: isLoggedInDom(document), email: extractAccountEmail(document), href: String(location.href || ''), title: String(document.title || '') }; })()`,
                4000,
              )
              if (probe?.loggedIn) {
                // Give Chrome 1.5s to flush session cookies to SQLite on disk
                await sleep(1500)
                await setReady(true, probe.email || '')
                await closeEngineAtPort(port, child.pid)
                await clearEngineState()
                log(`桌面登录成功（${probe.email || 'Google 账号'}），后续将全自动无感静默运行`)
                if (typeof onLoggedIn === 'function') {
                  await onLoggedIn({ email: probe.email || '' })
                }
                return
              }
            } catch {
              // Page may be navigating across accounts.google.com redirects
            } finally {
              probeSession.close()
            }
          }
          await sleep(1200)
        }
      } finally {
        loginInProgress = false
        const st = await readEngineState()
        if (st?.mode === 'login' && st?.port === port) {
          await clearEngineState()
        }
      }
    })()

    return {
      ok: true,
      message: '已在桌面弹出 Chrome 登录窗口，完成 Google 登录并进入 Gemini 聊天页后窗口会自动关闭并切入后台静默模式。',
    }
  }

  async function openExternalUrl(url = `${GEMINI_ORIGIN}/app`) {
    const targetUrl = String(url || `${GEMINI_ORIGIN}/app`).trim()
    // If a visible external Chrome window is already open with our profile, open a new tab inside it
    const st = await readEngineState()
    if (st?.port && st.mode === 'external') {
      const ver = await fetchJson(`http://127.0.0.1:${st.port}/json/version`, 1500)
      if (ver?.webSocketDebuggerUrl) {
        const newUrl = `http://127.0.0.1:${st.port}/json/new?${encodeURIComponent(targetUrl)}`
        const created = await fetch(newUrl, { method: 'PUT' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
          || await fetchJson(newUrl, 3000)
        if (created) {
          return {
            ok: true,
            url: targetUrl,
            reusedWindow: true,
            message: '已在当前已打开的 Chrome 窗口新开标签页（复用已登录账号）。',
          }
        }
      }
    }

    const bin = resolveChromeBinary()
    if (!bin) {
      return { ok: false, error: '未找到本机 Chrome 或 Edge 浏览器。' }
    }
    // Gracefully release profile lock from background headless engine
    await shutdown()
    await mkdir(profileDir, { recursive: true })
    await mkdir(cacheDir, { recursive: true })

    const port = await getFreePort()
    const currentPaths = options.dataDir ? paths : resolvePaths()
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      `--disk-cache-dir=${cacheDir}`,
      `--disk-cache-size=${DISK_CACHE_BYTES}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--disable-background-networking',
      '--disable-sync',
      '--window-size=1280,860',
    ]
    if (currentPaths.proxyServer) {
      args.push(`--proxy-server=${currentPaths.proxyServer}`)
    }
    args.push(targetUrl)

    log(`使用已登录 Profile 打开桌面完整页面: ${targetUrl}`)
    const child = spawn(bin, args, {
      stdio: 'ignore',
      detached: true,
    })
    child.unref()
    await writeEngineState({ port, pid: child.pid, mode: 'external', startedAt: Date.now() })
    return {
      ok: true,
      url: targetUrl,
      message: '已复用已登录账号在桌面打开完整页面（支持 Veo 视频、Canvas、Gems 与 NotebookLM）。关闭窗口后可继续后台静默运行。',
    }
  }

  async function fetchMediaBase64(url, maxBytes = 25 * 1024 * 1024) {
    const { cdp: session } = await ensurePage()
    armIdleReap()
    const safeUrl = JSON.stringify(String(url || ''))
    const res = await session.evalValue(
      `(async () => {
        const resp = await fetch(${safeUrl}, { credentials: 'include' });
        if (!resp.ok) return { ok: false, error: 'HTTP ' + resp.status };
        const blob = await resp.blob();
        if (blob.size > ${Number(maxBytes)}) return { ok: false, error: '媒体文件超过大小限制 (' + blob.size + ' bytes)' };
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return { ok: true, mimeType: blob.type || 'application/octet-stream', size: blob.size, base64: btoa(binary) };
      })()`,
      30_000,
    )
    return res || { ok: false, error: '未能读取媒体内容' }
  }

  async function logout() {
    await shutdown()
    await setReady(false)
    await rm(profileDir, { recursive: true, force: true }).catch(() => {})
    await rm(cacheDir, { recursive: true, force: true }).catch(() => {})
    return { ok: true }
  }

  return {
    dataDir,
    profileDir,
    isReady,
    readReadyMeta,
    setReady,
    ensurePage,
    navigateTo,
    evaluate,
    insertText,
    pressEnter,
    openLoginWindow,
    openExternalUrl,
    fetchMediaBase64,
    logout,
    shutdown,
    hasChrome: () => Boolean(resolveChromeBinary()),
  }
}
