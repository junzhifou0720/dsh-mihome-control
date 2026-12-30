// 小米账号 Passport 登录（sid=mijia）：
// 扫码登录 → serviceToken / passToken / ssecurity / userId / cUserId / deviceId。
// 流程移植自 MiHomeHub（Services/MijiaAuth.cs，GPL-3.0）与其上游 Do1e/mijia-api。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBase64Url, randomHex } from './crypto.js'

export const SERVICE_LOGIN_URL = 'https://account.xiaomi.com/pass/serviceLogin?_json=true&sid=mijia&_locale=zh_CN'
export const LOGIN_URL_BASE = 'https://account.xiaomi.com/longPolling/loginUrl'

export function defaultAuthFile() {
  if (process.env.DSH_MIHOME_AUTH_FILE) return process.env.DSH_MIHOME_AUTH_FILE
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'mihome', 'auth.json')
}

export function dataDir() {
  return path.dirname(defaultAuthFile())
}

export function newAuth() {
  return {
    ssecurity: '',
    userId: '',
    cUserId: '',
    serviceToken: '',
    passToken: '',
    deviceId: '',
    ua: '',
    pass_o: '',
    expireTime: 0,
  }
}

export function loadAuth(file = defaultAuthFile()) {
  try {
    if (!fs.existsSync(file)) return newAuth()
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { ...newAuth(), ...(data && typeof data === 'object' ? data : {}) }
  } catch {
    return newAuth()
  }
}

export function saveAuth(auth, file = defaultAuthFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(auth, null, 2), { encoding: 'utf8', mode: 0o600 })
  try { fs.chmodSync(file, 0o600) } catch { /* Windows 上忽略 */ }
}

export function clearAuth(file = defaultAuthFile()) {
  try { fs.unlinkSync(file) } catch { /* ignore */ }
}

function text(v) {
  if (v === undefined || v === null) return ''
  return typeof v === 'string' ? v : String(v)
}

function stripStart(s) {
  return String(s).replace(/&&&START&&&/g, '')
}

function getSetCookies(res) {
  try {
    if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie()
  } catch { /* ignore */ }
  const raw = res.headers.get('set-cookie')
  if (!raw) return []
  return raw.split(/,\s*(?=[A-Za-z0-9_.-]+=)/)
}

function parseCookies(res) {
  const map = new Map()
  for (const line of getSetCookies(res)) {
    const first = String(line).split(';')[0]
    const idx = first.indexOf('=')
    if (idx <= 0) continue
    map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim())
  }
  return map
}

export class MijiaAuth {
  constructor(file = defaultAuthFile()) {
    this.file = file
    this.auth = loadAuth(file)
  }

  reload() {
    this.auth = loadAuth(this.file)
    return this.auth
  }

  save() {
    saveAuth(this.auth, this.file)
  }

  ensureDeviceId() {
    if (!this.auth.deviceId) this.auth.deviceId = randomBase64Url(16)
    if (!this.auth.pass_o) this.auth.pass_o = randomHex(16)
    if (!this.auth.ua) this.ua // 触发 UA 生成
  }

  /** 米家 Android 客户端的 UA（伪装成米家 App）。 */
  get ua() {
    if (!this.auth.ua) {
      const passO = this.auth.pass_o || (this.auth.pass_o = randomHex(16))
      this.auth.ua =
        `Android-15-11.0.701-Xiaomi-23046RP50C-OS2.0-` +
        `${randomHex(40)}-CN-${randomHex(32)}-${randomHex(32)}-SmartHome-MI_APP_STORE-${randomHex(40)}|${randomHex(40)}|${passO}-64`
    }
    return this.auth.ua
  }

  hasValidAuth() {
    return Boolean(this.auth.serviceToken && this.auth.ssecurity && Date.now() < Number(this.auth.expireTime || 0))
  }

  canQuickLogin() {
    return Boolean(this.auth.passToken)
  }

  isLoggedIn() {
    return Boolean(this.auth.serviceToken && this.auth.ssecurity)
  }

  passportCookie(jar) {
    const merged = new Map()
    const a = this.auth
    const base = {
      deviceId: a.deviceId || '',
      pass_o: a.pass_o || '',
      passToken: a.passToken || '',
      userId: a.userId || '',
      cUserId: a.cUserId || '',
      uLocale: 'zh_CN',
    }
    for (const [k, v] of Object.entries(base)) merged.set(k, v)
    if (jar) for (const [k, v] of jar) merged.set(k, v)
    return [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  /**
   * 用已存的 passToken 换新的 serviceToken + ssecurity（不重新扫码）。
   * 每个请求独立建连，不共享扫码会话 Cookie。
   */
  async refresh({ timeoutMs = 30000 } = {}) {
    if (!this.auth.passToken) throw new Error('没有 passToken，无法自动续期，请重新扫码登录')
    this.ensureDeviceId()
    this.save()
    const headers = {
      'user-agent': this.ua,
      cookie: this.passportCookie(),
    }
    const get = (url) => fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })

    const resp = await get(SERVICE_LOGIN_URL)
    const raw = await resp.text()
    let root
    try { root = JSON.parse(stripStart(raw)) } catch { throw new Error(`serviceLogin 返回无法解析（HTTP ${resp.status}）`) }
    if (root.code !== undefined && Number(root.code) !== 0) {
      throw new Error(`serviceLogin code=${root.code} ${text(root.description)}`)
    }
    const ssecurity = text(root.ssecurity)
    const location = text(root.location)
    if (!ssecurity || !location) throw new Error('serviceLogin 未返回 ssecurity/location')

    const locResp = await get(location)
    try { await locResp.arrayBuffer() } catch { /* drain */ }
    if (locResp.status !== 200) throw new Error(`location HTTP ${locResp.status}`)
    let token = ''
    for (const line of getSetCookies(locResp)) {
      const kv = String(line).split(';')[0]
      const idx = kv.indexOf('=')
      if (idx <= 0) continue
      if (kv.slice(0, idx).trim() === 'serviceToken') token = kv.slice(idx + 1).trim()
    }
    if (!token) throw new Error('location 未下发 serviceToken')

    this.auth.ssecurity = ssecurity
    this.auth.serviceToken = token
    this.auth.expireTime = Date.now() + 30 * 24 * 3600 * 1000
    this.save()
    return true
  }

  async ensureFresh() {
    if (this.hasValidAuth()) return
    if (this.canQuickLogin()) {
      await this.refresh()
      return
    }
    throw new Error('米家账号未登录，请用户打开 DSH 的「设置 → 米家设备」面板，用米家 App 扫码登录后再试')
  }

  /**
   * 第一步：获取扫码所需数据。
   * 返回 { loginUrl, lp, session }，session 用于第二步等待扫码。
   */
  async startQrLogin({ timeoutMs = 30000 } = {}) {
    this.reload()
    this.ensureDeviceId()
    this.save()
    const session = new QrSession(this)
    const raw1 = await session.get(SERVICE_LOGIN_URL, { timeoutMs })
    let root1
    try { root1 = JSON.parse(stripStart(raw1.text)) } catch { throw new Error(`serviceLogin 返回无法解析（HTTP ${raw1.status}）`) }
    const location = text(root1.location)
    if (!location) throw new Error(`serviceLogin 未返回 location（code=${root1.code} ${text(root1.description)}）`)

    const uri = new URL(location)
    const qs = []
    for (const [k, v] of uri.searchParams.entries()) qs.push([k, v])
    qs.push(['theme', ''], ['bizDeviceType', ''], ['_hasLogo', 'false'], ['_qrsize', '240'], ['_dc', String(Date.now())])
    const q = qs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
    const raw2 = await session.get(`${LOGIN_URL_BASE}?${q}`, { timeoutMs })
    let root2
    try { root2 = JSON.parse(stripStart(raw2.text)) } catch { throw new Error(`loginUrl 返回无法解析（HTTP ${raw2.status}）`) }
    if (root2.code !== undefined && Number(root2.code) !== 0) {
      throw new Error(`loginUrl code=${root2.code} ${text(root2.description)}`)
    }
    const loginUrl = text(root2.loginUrl)
    const lp = text(root2.lp)
    if (!loginUrl || !lp) throw new Error('loginUrl 响应缺少 loginUrl/lp')
    return { loginUrl, lp, session }
  }

  /**
   * 第二步：等待扫码（最长约 120 秒的长轮询），成功后保存凭证。
   */
  async waitForScan({ lp, session }, { timeoutMs = 150000 } = {}) {
    const raw = await session.get(lp, { timeoutMs })
    let root
    try { root = JSON.parse(stripStart(raw.text)) } catch {
      throw new Error(`扫码长轮询返回无法解析（HTTP ${raw.status}）：${String(raw.text).slice(0, 120)}`)
    }
    if (root.code !== undefined && Number(root.code) !== 0) {
      throw new Error(`扫码失败 code=${root.code} ${text(root.description)}`)
    }
    const ssecurity = text(root.ssecurity)
    const userId = text(root.userId)
    const cUserId = text(root.cUserId)
    const passToken = text(root.passToken)
    const callback = text(root.location)
    if (!ssecurity || !userId || !passToken || !callback) {
      throw new Error('扫码响应字段不完整（可能二维码已过期或用户取消）')
    }

    const cb = await session.get(callback, { timeoutMs: 30000 })
    let serviceToken = ''
    for (const line of getSetCookies(cb.response)) {
      const kv = String(line).split(';')[0]
      const idx = kv.indexOf('=')
      if (idx <= 0) continue
      if (kv.slice(0, idx).trim() === 'serviceToken') serviceToken = kv.slice(idx + 1).trim()
    }
    if (!serviceToken) throw new Error(`回调 HTTP ${cb.status} 未下发 serviceToken`)

    this.auth.ssecurity = ssecurity
    this.auth.userId = userId
    this.auth.cUserId = cUserId
    this.auth.passToken = passToken
    this.auth.serviceToken = serviceToken
    this.auth.expireTime = Date.now() + 30 * 24 * 3600 * 1000
    this.save()
    return true
  }
}

class QrSession {
  constructor(owner) {
    this.owner = owner
    this.jar = new Map()
  }

  async get(url, { timeoutMs = 30000 } = {}) {
    const headers = {
      'user-agent': this.owner.ua,
      cookie: this.owner.passportCookie(this.jar),
    }
    const response = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    for (const [k, v] of parseCookies(response)) this.jar.set(k, v)
    const textBody = await response.text()
    return { status: response.status, text: textBody, response }
  }
}
