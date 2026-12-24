// Minimal persistent Chrome DevTools Protocol (CDP) client built on Node 24's
// native global WebSocket (zero external dependencies).

export class CdpSession {
  constructor(wsUrl, options = {}) {
    this.wsUrl = wsUrl
    this.idleCloseMs = options.idleCloseMs ?? 60_000
    this.ws = null
    this.opening = null
    this.nextId = 1
    this.pending = new Map()
    this.idleTimer = null
  }

  #armIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.idleCloseMs > 0 && this.ws && this.pending.size === 0) {
      this.idleTimer = setTimeout(() => {
        if (this.pending.size === 0) this.close()
      }, this.idleCloseMs)
      if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref()
    }
  }

  #failAll(reason) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    this.pending.clear()
  }

  async open(connectTimeoutMs = 10_000) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return
    if (this.opening) return this.opening
    this.opening = new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { ws.close() } catch {}
        reject(new Error(`CDP connect timeout: ${this.wsUrl}`))
      }, connectTimeoutMs)

      ws.onopen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.ws = ws
        this.#armIdle()
        resolve()
      }

      ws.onmessage = (ev) => {
        let msg
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
        } catch {
          return
        }
        if (msg.id == null) return
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) {
          p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        } else {
          p.resolve(msg.result)
        }
        if (this.pending.size === 0) this.#armIdle()
      }

      ws.onerror = () => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error('CDP WebSocket error'))
        }
        if (this.ws === ws) this.ws = null
        this.#failAll('CDP WebSocket error')
      }

      ws.onclose = () => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error('CDP WebSocket closed before open'))
        }
        if (this.ws === ws) this.ws = null
        this.#failAll('CDP WebSocket closed')
      }
    }).finally(() => {
      this.opening = null
    })
    return this.opening
  }

  async call(method, params = {}, timeoutMs = 20_000) {
    await this.open()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
        if (this.pending.size === 0) this.#armIdle()
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  async evalValue(expression, timeoutMs = 20_000) {
    const res = await this.call(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      },
      timeoutMs,
    )
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Page evaluation error'
      throw new Error(desc)
    }
    return res?.result?.value
  }

  async insertText(text, timeoutMs = 15_000) {
    await this.call('Input.insertText', { text: String(text ?? '') }, timeoutMs)
  }

  async pressEnter(timeoutMs = 5_000) {
    await this.call(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
      timeoutMs,
    )
    await this.call(
      'Input.dispatchKeyEvent',
      { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
      timeoutMs,
    )
  }

  close() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const ws = this.ws
    this.ws = null
    if (ws) {
      try { ws.close() } catch {}
    }
    this.#failAll('CDP session closed')
  }
}

export async function cdpOnce(wsUrl, method, params = {}, timeoutMs = 5_000) {
  const s = new CdpSession(wsUrl, { idleCloseMs: 0 })
  try {
    return await s.call(method, params, timeoutMs)
  } finally {
    s.close()
  }
}
