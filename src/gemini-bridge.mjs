import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildGeminiChatUrl,
  buildGeminiNotebookUrl,
  classifyGeminiPage,
  GEMINI_AGENT_URL,
  GEMINI_CUSTOMIZE_URL,
  GEMINI_LIBRARY_URL,
  GEMINI_NOTEBOOKS_CREATE_URL,
  GEMINI_ORIGIN,
  GEMINI_SCHEDULED_URL,
  NOTEBOOKLM_URL,
  pageViewFromUrl,
  parseGeminiChatIdFromUrl,
  parseGeminiNotebookIdFromUrl,
} from './gemini-dom.mjs'
import { createHeadlessBrowser } from './headless-browser.mjs'
import { resolvePaths } from './paths.mjs'

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function extFromMime(mimeType, fallbackKind = 'image') {
  const m = String(mimeType || '').toLowerCase()
  if (m.includes('mp4')) return '.mp4'
  if (m.includes('webm')) return '.webm'
  if (m.includes('png')) return '.png'
  if (m.includes('webp')) return '.webp'
  if (m.includes('gif')) return '.gif'
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg'
  return fallbackKind === 'video' ? '.mp4' : '.png'
}

export function createGeminiBridge(options = {}) {
  const browser = options.browser || createHeadlessBrowser(options)
  let tail = Promise.resolve()

  function withLock(fn) {
    const run = tail.then(fn, fn)
    tail = run.catch(() => {})
    return run
  }

  async function readModelsUnlocked() {
    const currentModel = await browser.evaluate('return getCurrentModelDom(document);').catch(() => '')
    const opened = await browser.evaluate('return openModelMenuDom(document);').catch(() => false)
    if (!opened) return { currentModel, models: [] }
    let models = []
    for (let i = 0; i < 8; i++) {
      await sleep(200)
      const list = await browser.evaluate('return listModelOptionsDom(document);').catch(() => [])
      if (Array.isArray(list) && list.length > 0) {
        models = list
        break
      }
    }
    await browser.evaluate('closeMenusDom(document);').catch(() => {})
    return { currentModel, models }
  }

  async function selectModelUnlocked(targetModel) {
    const q = String(targetModel || '').trim()
    if (!q) return { ok: false, error: '模型名称不能为空' }
    const opened = await browser.evaluate('return openModelMenuDom(document);').catch(() => false)
    if (!opened) return { ok: false, error: '未能打开 Gemini 模型选择菜单（请确认当前在 /app 对话页）' }
    let res = { ok: false, error: '未找到匹配的模型选项' }
    for (let i = 0; i < 6; i++) {
      await sleep(200)
      const probe = await browser.evaluate(`return selectModelOptionDom(document, ${JSON.stringify(q)});`).catch((err) => ({ ok: false, error: String(err?.message || err) }))
      if (probe?.ok) {
        res = probe
        break
      }
      res = probe || res
    }
    await sleep(200)
    if (!res?.ok) {
      await browser.evaluate('closeMenusDom(document);').catch(() => {})
      return res || { ok: false, error: '切换模型失败' }
    }
    const currentModel = await browser.evaluate('return getCurrentModelDom(document);').catch(() => res.selected)
    return { ok: true, model: currentModel || res.selected }
  }

  async function checkStatus({ forceProbe = false, includeModels = false } = {}) {
    return withLock(async () => {
      const hasChrome = browser.hasChrome()
      const proxy = resolvePaths().proxyServer || 'system-auto'
      if (!hasChrome) {
        return {
          connected: false,
          needsLogin: false,
          engine: 'none',
          proxy,
          error: '未找到本机 Chrome/Edge，请安装 Chrome 或设置 GEMINI_CHROME_BIN。',
        }
      }

      const ready = await browser.isReady()
      if (!ready && !forceProbe) {
        return {
          connected: false,
          needsLogin: true,
          engine: 'none',
          proxy,
          error: '尚未登录网页版 Gemini。请回到桌面 Orca 点击「🔐 登录」完成一次 Google 登录，之后即可全程后台无感调用。',
        }
      }

      try {
        await browser.ensurePage()
        const probe = await browser.evaluate(`
          return {
            loggedIn: isLoggedInDom(document),
            email: extractAccountEmail(document),
            href: String(location.href || ''),
            title: String(document.title || ''),
            errCode: String((document.querySelector('.error-code') || {}).textContent || '').trim(),
            sessionsCount: extractSessionsDom(document).sessions.length,
            currentModel: getCurrentModelDom(document),
          };
        `)

        const blocked = classifyGeminiPage(probe)
        if (blocked) {
          return { connected: false, needsLogin: true, engine: 'headless', proxy, error: blocked }
        }
        if (!probe?.loggedIn) {
          await browser.setReady(false)
          return {
            connected: false,
            needsLogin: true,
            engine: 'headless',
            proxy,
            error: 'Gemini 登录态已失效，请回到桌面 Orca 点击「🔐 登录」重新登录一次。',
          }
        }

        await browser.setReady(true, probe.email || '')
        let models = []
        if (includeModels) {
          const m = await readModelsUnlocked()
          models = m.models
        }
        return {
          connected: true,
          needsLogin: false,
          engine: 'headless',
          proxy,
          accountEmail: probe.email || '',
          activeUrl: probe.href || `${GEMINI_ORIGIN}/app`,
          activeSessionId: parseGeminiChatIdFromUrl(probe.href || ''),
          sessionsCount: Number(probe.sessionsCount || 0),
          currentModel: probe.currentModel || '',
          models,
        }
      } catch (err) {
        return {
          connected: false,
          needsLogin: !ready,
          engine: 'headless',
          proxy,
          error: String(err?.message || err),
        }
      }
    })
  }

  async function listModels() {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, currentModel: '', models: [], error: '尚未登录网页版 Gemini。' }
      }
      try {
        await browser.ensurePage()
        const res = await readModelsUnlocked()
        return { ok: true, currentModel: res.currentModel, models: res.models }
      } catch (err) {
        return { ok: false, currentModel: '', models: [], error: String(err?.message || err) }
      }
    })
  }

  async function selectModel(modelName) {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, error: '尚未登录网页版 Gemini。' }
      }
      try {
        await browser.ensurePage()
        return await selectModelUnlocked(modelName)
      } catch (err) {
        return { ok: false, error: String(err?.message || err) }
      }
    })
  }

  async function listSessions() {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { connected: false, needsLogin: true, sessions: [], error: '尚未登录网页版 Gemini（需在桌面完成一次登录）。' }
      }
      try {
        await browser.ensurePage()
        const clicked = await browser.evaluate('return openSidebarIfCollapsedDom(document);')
        if (clicked) await sleep(800)

        const data = await browser.evaluate(`
          const loggedIn = isLoggedInDom(document);
          if (!loggedIn) return { loggedIn: false, sessions: [], activeId: '' };
          const s = extractSessionsDom(document);
          return { loggedIn: true, email: extractAccountEmail(document), activeId: s.activeId, sessions: s.sessions };
        `)

        if (!data?.loggedIn) {
          await browser.setReady(false)
          return { connected: false, needsLogin: true, sessions: [], error: 'Gemini 登录态已过期，需重新登录。' }
        }

        return {
          connected: true,
          needsLogin: false,
          accountEmail: data.email || '',
          activeSessionId: data.activeId || '',
          sessions: Array.isArray(data.sessions) ? data.sessions : [],
        }
      } catch (err) {
        return { connected: false, needsLogin: false, sessions: [], error: String(err?.message || err) }
      }
    })
  }

  async function listNotebooks() {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, notebooks: [], error: '尚未登录网页版 Gemini。' }
      }
      try {
        await browser.ensurePage()
        const clicked = await browser.evaluate('return openSidebarIfCollapsedDom(document);')
        if (clicked) await sleep(700)
        const notebooks = await browser.evaluate('return extractNotebooksDom(document);')
        return { ok: true, notebooks: Array.isArray(notebooks) ? notebooks : [] }
      } catch (err) {
        return { ok: false, notebooks: [], error: String(err?.message || err) }
      }
    })
  }

  async function createNotebook({ name } = {}) {
    const title = String(name || '').trim()
    if (!title) return { ok: false, error: '笔记本名称不能为空' }
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, error: '尚未登录网页版 Gemini。' }
      }
      try {
        await browser.navigateTo(GEMINI_NOTEBOOKS_CREATE_URL, 15_000)
        await sleep(600)
        const filled = await browser.evaluate(`return fillNotebookNameDom(document, ${JSON.stringify(title)});`)
        if (!filled?.ok) return filled || { ok: false, error: '未能填写笔记本名称' }
        await sleep(250)
        // Try clicking a create/save button first, fallback to Enter
        const clicked = await browser.evaluate(`
          const btns = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0 && !b.disabled);
          const target = btns.find(b => /^(创建|保存|确定|Create|Save|Done)$/i.test((b.textContent || '').trim()));
          if (target) { target.click(); return true; }
          return false;
        `).catch(() => false)
        if (!clicked) {
          await browser.pressEnter()
        }
        // Wait for redirect to /notebook/<id>
        let notebookId = ''
        for (let i = 0; i < 16; i++) {
          await sleep(400)
          const href = await browser.evaluate('return String(location.href || "");').catch(() => '')
          notebookId = parseGeminiNotebookIdFromUrl(href)
          if (notebookId) break
        }
        const notebooks = await browser.evaluate('return extractNotebooksDom(document);').catch(() => [])
        if (!notebookId && Array.isArray(notebooks)) {
          const hit = notebooks.find((n) => n.title === title)
          if (hit) notebookId = hit.notebookId
        }
        return {
          ok: true,
          notebookId,
          title,
          notebooks: Array.isArray(notebooks) ? notebooks : [],
        }
      } catch (err) {
        return { ok: false, error: String(err?.message || err) }
      }
    })
  }

  async function addChatToNotebook({ sessionId = '', chatTitle = '', notebookName = '' } = {}) {
    const nb = String(notebookName || '').trim()
    if (!nb) return { ok: false, error: '目标笔记本名称不能为空' }
    if (!sessionId && !chatTitle) return { ok: false, error: '请提供要归档的 sessionId 或 chatTitle' }

    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, error: '尚未登录网页版 Gemini。' }
      }
      try {
        await browser.ensurePage()
        await browser.evaluate('return openSidebarIfCollapsedDom(document);').catch(() => false)
        await sleep(500)

        const opened = await browser.evaluate(
          `return openChatMoreMenuDom(document, ${JSON.stringify(String(sessionId || ''))}, ${JSON.stringify(String(chatTitle || ''))});`,
        )
        if (!opened?.ok) return opened || { ok: false, error: '未能打开对话更多菜单' }

        await sleep(450)
        const clickedAdd = await browser.evaluate(
          `return clickMenuItemByPatternDom(document, "添加至笔记本|添加到笔记本|Add to notebook");`,
        )
        if (!clickedAdd?.ok) {
          await browser.evaluate('closeMenusDom(document);').catch(() => {})
          return { ok: false, error: '菜单中未找到「添加至笔记本」选项' }
        }

        await sleep(500)
        const picked = await browser.evaluate(
          `return clickMenuItemByPatternDom(document, ${JSON.stringify(escapeRegExp(nb))});`,
        )
        if (!picked?.ok) {
          await browser.evaluate('closeMenusDom(document);').catch(() => {})
          return { ok: false, error: `未能找到目标笔记本：${nb}` }
        }

        await sleep(300)
        return { ok: true, sessionId, notebookName: picked.text || nb }
      } catch (err) {
        await browser.evaluate('closeMenusDom(document);').catch(() => {})
        return { ok: false, error: String(err?.message || err) }
      }
    })
  }

  async function peekHistory({ limit = 40 } = {}) {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, mode: '', sessionId: '', notebookId: '', messages: [] }
      }
      try {
        await browser.ensurePage()
        const res = await browser.evaluate(`
          if (!isLoggedInDom(document)) return { loggedIn: false, href: String(location.href || ''), messages: [] };
          return {
            loggedIn: true,
            href: String(location.href || ''),
            messages: extractMessagesDom(document),
          };
        `)
        if (!res?.loggedIn) {
          await browser.setReady(false)
          return { ok: false, needsLogin: true, mode: '', sessionId: '', notebookId: '', messages: [], error: 'Gemini 登录态已过期。' }
        }
        const view = pageViewFromUrl(res.href || '')
        const msgs = Array.isArray(res.messages) ? res.messages.slice(-Math.max(1, Number(limit) || 40)) : []
        return {
          ok: true,
          mode: view.mode,
          sessionId: view.sessionId,
          notebookId: view.notebookId,
          messages: msgs,
        }
      } catch (err) {
        return { ok: false, needsLogin: false, mode: '', sessionId: '', notebookId: '', messages: [], error: String(err?.message || err) }
      }
    })
  }

  async function readHistory({ sessionId = '', notebookId = '', mode = 'chat', limit = 30 } = {}) {
    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, sessionId, messages: [], error: '尚未登录网页版 Gemini。' }
      }
      try {
        const cleanSid = String(sessionId || '').trim()
        const cleanNb = String(notebookId || '').trim()
        let targetUrl = ''
        if (mode === 'agent') targetUrl = GEMINI_AGENT_URL
        else if (cleanNb) targetUrl = buildGeminiNotebookUrl(cleanNb)
        else if (cleanSid) targetUrl = buildGeminiChatUrl(cleanSid)

        if (targetUrl) {
          await browser.navigateTo(targetUrl, 15_000)
          for (let i = 0; i < 12; i++) {
            const count = await browser.evaluate('return extractMessagesDom(document).length;').catch(() => 0)
            if (count > 0) break
            await sleep(300)
          }
        } else {
          await browser.ensurePage()
        }

        const res = await browser.evaluate(`
          if (!isLoggedInDom(document)) return { loggedIn: false, href: String(location.href || ''), messages: [] };
          return {
            loggedIn: true,
            href: String(location.href || ''),
            messages: extractMessagesDom(document),
          };
        `)

        if (!res?.loggedIn) {
          await browser.setReady(false)
          return { ok: false, needsLogin: true, sessionId: cleanSid, messages: [], error: 'Gemini 登录态已过期。' }
        }

        const msgs = Array.isArray(res.messages) ? res.messages.slice(-Math.max(1, Number(limit) || 30)) : []
        return {
          ok: true,
          sessionId: parseGeminiChatIdFromUrl(res.href || '') || cleanSid,
          notebookId: parseGeminiNotebookIdFromUrl(res.href || '') || cleanNb,
          messages: msgs,
        }
      } catch (err) {
        return { ok: false, needsLogin: false, sessionId, messages: [], error: String(err?.message || err) }
      }
    })
  }

  async function sendMessage({ mode = 'chat', sessionId = '', notebookId = '', newChat = false, text = '', model = '', timeoutMs = 120_000, onChunk } = {}) {
    const prompt = String(text || '').trim()
    if (!prompt) return { ok: false, error: '消息内容不能为空' }

    return withLock(async () => {
      if (!(await browser.isReady())) {
        return { ok: false, needsLogin: true, error: '尚未登录网页版 Gemini，请先在桌面 Orca 完成一次弹窗登录。' }
      }

      try {
        const cleanSid = newChat ? '' : String(sessionId || '').trim()
        const cleanNb = String(notebookId || '').trim()
        let targetUrl = ''
        if (mode === 'agent') targetUrl = GEMINI_AGENT_URL
        else if (cleanNb) targetUrl = buildGeminiNotebookUrl(cleanNb)
        else if (newChat) targetUrl = `${GEMINI_ORIGIN}/app`
        else if (cleanSid) targetUrl = buildGeminiChatUrl(cleanSid)

        if (targetUrl) {
          await browser.navigateTo(targetUrl, 15_000)
        } else {
          await browser.ensurePage()
        }

        const readyCheck = await browser.evaluate(`
          return {
            loggedIn: isLoggedInDom(document),
            href: String(location.href || ''),
            title: String(document.title || ''),
            errCode: String((document.querySelector('.error-code') || {}).textContent || '').trim(),
            currentModel: getCurrentModelDom(document),
          };
        `)
        const blocked = classifyGeminiPage(readyCheck)
        if (blocked) return { ok: false, error: blocked }
        if (!readyCheck?.loggedIn) {
          await browser.setReady(false)
          return { ok: false, needsLogin: true, error: 'Gemini 登录态已过期，请重新登录。' }
        }

        let activeModel = readyCheck.currentModel || ''
        if (mode !== 'agent' && model && String(model).trim()) {
          const want = String(model).trim()
          if (!activeModel.toLowerCase().includes(want.toLowerCase())) {
            const switched = await selectModelUnlocked(want)
            if (switched.ok) {
              activeModel = switched.model || want
            }
          }
        }

        const before = await browser.evaluate(`
          const msgs = extractMessagesDom(document);
          const assts = msgs.filter((m) => m.role === 'assistant');
          return {
            asstCount: assts.length,
            lastAsstText: assts.length ? assts[assts.length - 1].content : '',
          };
        `)

        const focused = await browser.evaluate('return focusEditorDom(document, true);')
        if (!focused) {
          return { ok: false, error: '未能定位到 Gemini 输入框，页面结构可能尚未加载完成。' }
        }

        await browser.insertText(prompt)
        await sleep(250)

        const sent = await browser.evaluate('return clickSendDom(document);')
        if (!sent) {
          await browser.pressEnter()
        }

        const deadline = Date.now() + Math.max(15_000, Number(timeoutMs) || 120_000)
        let started = false
        let lastText = ''
        let lastMediaLen = 0
        let stableSince = 0
        let emitted = ''
        const emitChunk = (currentText, done) => {
          if (typeof onChunk !== 'function') return
          const textNow = String(currentText || '')
          if (!done && (!textNow || textNow === emitted)) return
          const delta = textNow.startsWith(emitted) ? textNow.slice(emitted.length) : undefined
          emitted = textNow
          try { onChunk({ text: textNow, delta, done: Boolean(done) }) } catch {}
        }

        while (Date.now() < deadline) {
          await sleep(450)
          const snap = await browser.evaluate(`
            const msgs = extractMessagesDom(document);
            const assts = msgs.filter((m) => m.role === 'assistant');
            const last = assts.length ? assts[assts.length - 1] : null;
            return {
              generating: isGeneratingDom(document),
              href: String(location.href || ''),
              asstCount: assts.length,
              lastAsstText: last ? last.content : '',
              lastMediaCount: last && Array.isArray(last.media) ? last.media.length : 0,
              messages: msgs,
            };
          `)

          const hasNewTurn =
            snap.asstCount > before.asstCount ||
            (snap.asstCount > 0 && ((snap.lastAsstText && snap.lastAsstText !== before.lastAsstText) || snap.lastMediaCount > 0))

          if (snap.generating || hasNewTurn) started = true
          if (hasNewTurn && snap.lastAsstText && snap.lastAsstText !== emitted) emitChunk(snap.lastAsstText, false)

          const hasContent = Boolean((snap.lastAsstText && snap.lastAsstText.trim()) || snap.lastMediaCount > 0)
          if (started && hasNewTurn && !snap.generating && hasContent) {
            if (snap.lastAsstText === lastText && snap.lastMediaCount === lastMediaLen) {
              if (Date.now() - stableSince >= 1500) {
                emitChunk(snap.lastAsstText, true)
                return {
                  ok: true,
                  mode,
                  sessionId: parseGeminiChatIdFromUrl(snap.href || '') || cleanSid,
                  notebookId: parseGeminiNotebookIdFromUrl(snap.href || '') || cleanNb,
                  reply: snap.lastAsstText,
                  model: activeModel,
                  messages: snap.messages,
                }
              }
            } else {
              lastText = snap.lastAsstText
              lastMediaLen = snap.lastMediaCount
              stableSince = Date.now()
            }
          } else if (hasNewTurn && hasContent) {
            lastText = snap.lastAsstText
            lastMediaLen = snap.lastMediaCount
            stableSince = Date.now()
          }
        }

        if (lastText) {
          emitChunk(lastText, true)
          const href = await browser.evaluate('return String(location.href || "");').catch(() => '')
          return {
            ok: true,
            partial: true,
            mode,
            sessionId: parseGeminiChatIdFromUrl(href || '') || cleanSid,
            notebookId: parseGeminiNotebookIdFromUrl(href || '') || cleanNb,
            reply: lastText,
            model: activeModel,
            messages: [],
          }
        }
        return { ok: false, error: '等待 Gemini 回复超时（页面未返回内容，请检查网络或配额限制）。' }
      } catch (err) {
        return { ok: false, error: String(err?.message || err) }
      }
    })
  }

  async function saveMedia({ url, kind = 'image' } = {}) {
    return withLock(async () => {
      if (!url || !/^https?:\/\//i.test(String(url))) {
        return { ok: false, error: '无效的媒体链接' }
      }
      const res = await browser.fetchMediaBase64(url)
      if (!res?.ok || !res.base64) {
        return { ok: false, error: res?.error || '下载媒体失败' }
      }
      const dir = join(homedir(), 'Downloads', 'Gemini')
      await mkdir(dir, { recursive: true })
      const ext = extFromMime(res.mimeType, kind)
      const file = join(dir, `gemini-${Date.now()}${ext}`)
      await writeFile(file, Buffer.from(res.base64, 'base64'))
      return { ok: true, savedPath: file, size: res.size, mimeType: res.mimeType }
    })
  }

  async function openInBrowser(target = 'gemini') {
    let url = `${GEMINI_ORIGIN}/app`
    if (target === 'agent') url = GEMINI_AGENT_URL
    else if (target === 'scheduled') url = GEMINI_SCHEDULED_URL
    else if (target === 'customize') url = GEMINI_CUSTOMIZE_URL
    else if (target === 'library') url = GEMINI_LIBRARY_URL
    else if (target === 'notebooklm') url = NOTEBOOKLM_URL
    else if (target === 'notebook-create') url = GEMINI_NOTEBOOKS_CREATE_URL
    else if (String(target).startsWith('notebook:')) url = buildGeminiNotebookUrl(String(target).slice('notebook:'.length))
    return await browser.openExternalUrl(url)
  }

  return {
    checkStatus,
    listModels,
    selectModel,
    listSessions,
    listNotebooks,
    createNotebook,
    addChatToNotebook,
    peekHistory,
    readHistory,
    sendMessage,
    saveMedia,
    openInBrowser,
    openLoginWindow: (opts) => browser.openLoginWindow(opts),
    logout: () => withLock(() => browser.logout()),
    shutdown: () => withLock(() => browser.shutdown()),
  }
}
