// 插件内的扫码登录状态机：生成二维码 PNG，后台长轮询等待扫码，状态只留在内存。

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { dataDir } from './mijia-auth.js'

const require = createRequire(import.meta.url)
const QRCode = require('qrcode')

export class LoginManager {
  constructor(auth) {
    this.auth = auth
    this.state = { status: 'idle' }
    this.generation = 0
  }

  publicState() {
    const s = this.state
    if (s.status === 'waiting') {
      const left = Math.max(0, Math.round((s.expiresAt - Date.now()) / 1000))
      return {
        ok: true,
        status: 'waiting',
        qr_path: s.qrPath,
        expires_in_seconds: left,
        message: '等待用户用米家 App 扫码登录',
      }
    }
    if (s.status === 'ok') {
      return { ok: true, status: 'logged_in', message: s.message || '登录成功，凭证已保存' }
    }
    if (s.status === 'error') {
      return { ok: false, status: 'error', message: s.message || '登录失败', hint: '可在「设置 → 米家设备」面板重新获取二维码。' }
    }
    if (this.auth.hasValidAuth()) {
      return { ok: true, status: 'logged_in', message: '米家账号已登录' }
    }
    return { ok: true, status: 'idle', message: '尚未登录，请在「设置 → 米家设备」面板扫码登录。' }
  }

  async start() {
    if (this.auth.hasValidAuth() && this.state.status !== 'waiting') {
      return { ok: true, status: 'logged_in', message: '米家账号已登录，无需扫码。如需换号，请先在「设置 → 米家设备」面板退出登录。' }
    }
    if (this.state.status === 'waiting' && Date.now() < this.state.expiresAt) {
      return this.publicState()
    }

    const gen = ++this.generation
    const { loginUrl, lp, session } = await this.auth.startQrLogin()
    const dir = dataDir()
    fs.mkdirSync(dir, { recursive: true })
    const qrPath = path.join(dir, 'login-qr.png')
    await QRCode.toFile(qrPath, loginUrl, { width: 560, margin: 2, errorCorrectionLevel: 'M' })

    const timeoutMs = 125000
    this.state = {
      status: 'waiting',
      generation: gen,
      qrPath,
      expiresAt: Date.now() + timeoutMs,
    }

    // 后台等待扫码；所有异常就地吞掉并转成状态，绝不让未处理的 rejection 冒泡到 Host。
    this.pending = this.auth.waitForScan({ lp, session }, { timeoutMs }).then(() => {
      if (gen !== this.generation) return
      this.auth.reload()
      this.state = { status: 'ok', generation: gen, message: '登录成功，凭证已保存' }
    }).catch((e) => {
      if (gen !== this.generation) return
      const raw = String(e?.message || e)
      const msg = e?.name === 'TimeoutError' || /timeout/i.test(raw)
        ? '二维码已过期（约 2 分钟），请重新获取。'
        : raw
      this.state = { status: 'error', generation: gen, message: msg }
    })
    // 再加一层保险：任何同步/异步异常都不外泄
    this.pending.catch(() => {})

    return this.publicState()
  }

  async check() {
    if (this.state.status === 'ok' || !this.auth.hasValidAuth()) this.auth.reload()
    if (this.auth.hasValidAuth() && this.state.status === 'idle') {
      return { ok: true, status: 'logged_in', message: '米家账号已登录' }
    }
    return this.publicState()
  }

  cancel() {
    this.generation++
    this.state = { status: 'idle' }
  }
}
