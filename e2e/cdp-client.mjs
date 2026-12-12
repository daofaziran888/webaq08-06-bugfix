// 最小 CDP 客户端：用 Node 22 内置 WebSocket 驱动无头 Chromium，无第三方依赖。
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

export class CdpPage {
  constructor(ws, sessionId) {
    this.ws = ws
    this.sessionId = sessionId
    this.nextId = 1
    this.pending = new Map()
    this.eventHandlers = []
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.sessionId !== sessionId) return
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`))
        else resolve(msg.result)
      } else if (msg.method) {
        this.eventHandlers.forEach((h) => h(msg))
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params, sessionId: this.sessionId }))
    })
  }

  onEvent(handler) {
    this.eventHandlers.push(handler)
  }

  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
    }
    return result.value
  }

  async navigate(url) {
    await this.send('Page.enable')
    await this.send('Page.navigate', { url })
    // 等网络空闲（本地 SPA，最多 5 秒）
    for (let i = 0; i < 50; i++) {
      const ready = await this.eval('document.readyState')
      if (ready === 'complete') break
      await sleep(100)
    }
    await sleep(300)
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: true,
    })
  }

  async click(testid) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testid}"]')
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    })()`)
    if (!ok) throw new Error(`元素不存在: ${testid}`)
    await sleep(150)
  }

  async type(testid, value) {
    await this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testid}"]')
      el.focus()
      el.value = ${JSON.stringify(value)}
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
  }

  async text(testid) {
    return this.eval(`document.querySelector('[data-testid="${testid}"]')?.textContent?.trim() ?? null`)
  }

  // 元素相对视口的位置（用于窄屏视口保持验收）
  async rect(testid) {
    return this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testid}"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), inViewport: r.top >= 0 && r.bottom <= window.innerHeight }
    })()`)
  }
}

export async function launchChromium(port = 9333) {
  const proc = spawn('chromium', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${port}`,
    '--user-data-dir=/tmp/chromium-e2e-profile',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'ignore'] })

  const versionUrl = `http://127.0.0.1:${port}/json/version`
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(versionUrl)
      if (res.ok) break
    } catch { /* 等待浏览器启动 */ }
    await sleep(200)
  }
  const version = await (await fetch(versionUrl)).json()
  const wsUrl = version.webSocketDebuggerUrl

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    ws.addEventListener('open', () => {
      let sessionSeq = 1
      const sessions = new Map()
      const rootNext = { value: 1 }
      const rootPending = new Map()
      const attached = new Map()
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data)
        if (msg.id && rootPending.has(msg.id)) {
          const { resolve, reject } = rootPending.get(msg.id)
          rootPending.delete(msg.id)
          if (msg.error) reject(new Error(msg.error.message))
          else resolve(msg.result)
        }
        if (msg.method === 'Target.attachedToTarget') {
          const { sessionId, targetInfo } = msg.params
          if (!sessions.has(sessionId)) {
            sessions.set(sessionId, new CdpPage(ws, sessionId))
            attached.set(targetInfo.targetId, sessionId)
          }
        }
      })
      function rootSend(method, params = {}) {
        const id = rootNext.value++
        return new Promise((res, rej) => {
          rootPending.set(id, { resolve: res, reject: rej })
          ws.send(JSON.stringify({ id, method, params }))
        })
      }
      rootSend('Target.setDiscoverTargets', { discover: true })
      rootSend('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })

      async function newPage(url) {
        const { targetId } = await rootSend('Target.createTarget', { url: 'about:blank' })
        let sessionId = attached.get(targetId)
        for (let i = 0; i < 30 && !sessionId; i++) {
          await sleep(50)
          sessionId = attached.get(targetId)
        }
        const page = sessions.get(sessionId)
        await page.send('Runtime.enable')
        await page.send('Page.enable')
        if (url) await page.navigate(url)
        return page
      }

      resolve({
        newPage,
        close: () => {
          try { ws.close() } catch { /* ignore */ }
          proc.kill('SIGTERM')
        },
      })
    })
    ws.addEventListener('error', reject)
  })
}
