// 米家云端 API 客户端（https://api.mijia.tech/app）。
// 所有请求经 buildEncParams 做 RC4 + SHA1 签名；接口是非官方私有接口。
// 协议移植自 MiHomeHub（Services/MijiaClient.cs，GPL-3.0）。

import zlib from 'node:zlib'
import { buildEncParams, genNonce, rc4Decrypt, signedNonce } from './crypto.js'

export const API_BASE = 'https://api.mijia.tech/app'
export const SCENE_LIST_URI = '/appgateway/miot/appsceneservice/AppSceneService/GetSimpleSceneList'
export const RUN_SCENE_URI = '/appgateway/miot/appsceneservice/AppSceneService/NewRunScene'
export const SCENE_APP_VERSION = 14

export class MijiaApiError extends Error {
  constructor(message, code, uri) {
    super(message)
    this.name = 'MijiaApiError'
    this.code = code
    this.uri = uri
  }
}

function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
}

function decodeResponse(bytes, sn) {
  const raw = bytes.toString('utf8')
  try { return JSON.parse(stripBom(raw)) } catch { /* 可能是 RC4 密文 */ }
  let dec
  try {
    dec = rc4Decrypt(sn, raw.trim())
  } catch (e) {
    throw new Error(`响应不是 JSON，且 RC4 解密失败：${e.message}`)
  }
  try { return JSON.parse(stripBom(dec.toString('utf8'))) } catch { /* 可能 gzip */ }
  try { return JSON.parse(stripBom(zlib.gunzipSync(dec).toString('utf8'))) } catch { /* 可能 deflate */ }
  try { return JSON.parse(stripBom(zlib.inflateSync(dec).toString('utf8'))) } catch { /* fallthrough */ }
  throw new Error('响应解密后无法解析为 JSON')
}

export class MijiaClient {
  constructor(auth, { baseUrl = API_BASE, timeoutMs = 20000 } = {}) {
    this.auth = auth
    this.baseUrl = baseUrl
    this.timeoutMs = timeoutMs
    this._homes = null
    this._devices = null
    this._devicesAt = 0
    this._scenes = null
    this._specs = new Map()
    this._refreshPromise = null
  }

  async _ensureAuth() {
    if (this.auth.hasValidAuth()) return
    this.auth.reload()
    if (this.auth.hasValidAuth()) return
    if (!this.auth.canQuickLogin()) {
      throw new Error('米家账号未登录。请用户打开 DSH 的「设置 → 米家设备」面板，用米家 App 扫码登录后再试。')
    }
    if (!this._refreshPromise) {
      this._refreshPromise = this.auth.refresh().finally(() => { this._refreshPromise = null })
    }
    await this._refreshPromise
  }

  _headers() {
    const a = this.auth.auth
    return {
      'user-agent': this.auth.ua,
      'accept-encoding': 'identity',
      'miot-accept-encoding': 'GZIP',
      'miot-encrypt-algorithm': 'ENCRYPT-RC4',
      'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
      cookie:
        `cUserId=${a.cUserId}; yetAnotherServiceToken=${a.serviceToken}; serviceToken=${a.serviceToken}; ` +
        `channel=MI_APP_STORE; countryCode=CN; PassportDeviceId=${a.deviceId}; locale=zh_CN`,
    }
  }

  async _postOnce(uri, dataObj, extraHeaders = {}) {
    await this._ensureAuth()
    const a = this.auth.auth
    const nonce = genNonce()
    const plain = { data: JSON.stringify(dataObj ?? {}) }
    const form = buildEncParams(uri, 'POST', a.ssecurity, nonce, plain)
    const body = new URLSearchParams(form).toString()
    const res = await fetch(this.baseUrl + uri, {
      method: 'POST',
      headers: { ...this._headers(), 'content-type': 'application/x-www-form-urlencoded', ...extraHeaders },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    const bytes = Buffer.from(await res.arrayBuffer())
    const sn = signedNonce(a.ssecurity, nonce)
    let parsed
    try {
      parsed = decodeResponse(bytes, sn)
    } catch (e) {
      throw new Error(`${uri}: HTTP ${res.status}，${e.message}；${bytes.toString('utf8').slice(0, 120)}`)
    }
    if (res.status === 401 || res.status === 403) {
      const err = new MijiaApiError(`米家 API 鉴权失败 HTTP ${res.status}`, parsed?.code ?? res.status, uri)
      err.httpStatus = res.status
      throw err
    }
    if (parsed && typeof parsed === 'object' && parsed.code !== undefined && Number(parsed.code) !== 0) {
      throw new MijiaApiError(`米家 API 错误 ${parsed.code}: ${parsed.message ?? ''}（${uri}）`, parsed.code, uri)
    }
    return parsed
  }

  /** 返回完整响应信封 {code,message,result}。 */
  async requestRaw(uri, dataObj) {
    try {
      return await this._postOnce(uri, dataObj)
    } catch (e) {
      // 常见鉴权失效：code=4（auth error）或 HTTP 401。续期后重试一次。
      if ((e instanceof MijiaApiError && (e.code === 4 || e.httpStatus === 401)) && this.auth.canQuickLogin()) {
        this.auth.reload()
        try {
          await this.auth.refresh()
        } catch (re) {
          throw new Error(`米家登录已过期且自动续期失败：${re.message}`)
        }
        return await this._postOnce(uri, dataObj)
      }
      throw e
    }
  }

  /** 去掉外层信封，只返回 result。 */
  async request(uri, dataObj) {
    const ret = await this.requestRaw(uri, dataObj)
    if (ret && typeof ret === 'object' && 'result' in ret) return ret.result
    return ret
  }

  invalidateDevices() {
    this._homes = null
    this._devices = null
    this._devicesAt = 0
    this._scenes = null
  }

  async getHomes(force = false) {
    if (!force && this._homes) return this._homes
    const result = await this.request('/v2/homeroom/gethome_merged', {
      fg: true,
      fetch_share: true,
      fetch_share_dev: true,
      fetch_cariot: true,
      limit: 300,
      app_ver: 7,
      plat_form: 0,
    })
    const rawHomes = Array.isArray(result?.homelist) ? result.homelist : []
    this._homes = rawHomes.map((h) => ({
      id: String(h.id ?? ''),
      name: String(h.name ?? ''),
      uid: Number(h.uid ?? 0),
      roomlist: Array.isArray(h.roomlist)
        ? h.roomlist.map((r) => ({
            id: String(r.id ?? ''),
            name: String(r.name ?? ''),
            dids: Array.isArray(r.dids) ? r.dids.map(String) : [],
          }))
        : [],
    }))
    return this._homes
  }

  async _getHomeDevices(home) {
    const list = []
    const seen = new Set()
    let startDid = ''
    for (let page = 0; page < 20; page++) {
      const result = await this.request('/home/home_device_list', {
        home_owner: home.uid,
        home_id: Number(home.id),
        limit: 200,
        start_did: startDid,
        get_split_device: true,
        support_smart_home: true,
        get_cariot_device: true,
        get_third_device: true,
      })
      const arr = Array.isArray(result?.device_info) ? result.device_info : []
      let lastDid = ''
      let added = 0
      for (const el of arr) {
        if (!el || typeof el !== 'object') continue
        const did = String(el.did ?? '')
        if (did) lastDid = did
        if (!did || seen.has(did)) continue
        seen.add(did)
        added++
        list.push(this._normalizeDevice(el, home))
      }
      const more = Boolean(result?.has_more) || added >= 200
      if (!more || !lastDid || lastDid === startDid) break
      startDid = lastDid
    }
    return list
  }

  _normalizeDevice(el, home) {
    const did = String(el.did ?? '')
    return {
      did,
      targetDid: targetDidOf(did),
      name: String(el.name ?? ''),
      model: String(el.model ?? ''),
      specType: String(el.spec_type ?? ''),
      isOnline: Boolean(el.isOnline ?? el.is_online ?? false),
      pid: Number(el.pid ?? 0),
      localip: String(el.localip ?? ''),
      homeId: home.id,
      homeName: home.name,
      roomName: roomNameOf(home, did),
      raw: undefined,
    }
  }

  /** 全部家庭的设备（家庭房间里的设备），带短缓存。 */
  async getAllDevices(force = false) {
    const ttl = 45_000
    if (!force && this._devices && Date.now() - this._devicesAt < ttl) return this._devices
    const homes = await this.getHomes(force)
    const perHome = await Promise.all(homes.map(async (h) => {
      try { return await this._getHomeDevices(h) } catch (e) {
        // 单个家庭失败不拖垮全部
        return []
      }
    }))
    this._devices = perHome.flat()
    this._devicesAt = Date.now()
    return this._devices
  }

  async getScenes(force = false) {
    if (!force && this._scenes) return this._scenes
    const homes = await this.getHomes(force)
    const out = []
    for (const home of homes) {
      try {
        const result = await this.request(SCENE_LIST_URI, {
          app_version: SCENE_APP_VERSION,
          get_type: 2,
          home_id: home.id,
          owner_uid: home.uid,
        })
        const arr = Array.isArray(result?.manual_scene_info_list) ? result.manual_scene_info_list : []
        for (const s of arr) {
          if (!s || typeof s !== 'object') continue
          const sceneId = String(s.scene_id ?? s.sceneId ?? '')
          if (!sceneId) continue
          out.push({
            sceneId,
            name: String(s.name ?? ''),
            enable: Boolean(s.enable ?? true),
            homeId: home.id,
            homeName: home.name,
            ownerUid: home.uid,
          })
        }
      } catch { /* 单家庭失败忽略 */ }
    }
    this._scenes = out
    return out
  }

  async runScene(scene) {
    const owner = Number(scene.ownerUid ?? 0)
    const result = await this.request(RUN_SCENE_URI, {
      scene_id: scene.sceneId,
      scene_type: 2,
      phone_id: 'null',
      home_id: scene.homeId,
      owner_uid: owner,
    })
    return result
  }

  /**
   * 拉取 MIoT 规格（云端 getspec，失败回退 miot-spec.org 公开规格）。
   * 返回归一化结构，见 spec.js。
   */
  async getSpec(device, { force = false } = {}) {
    const key = device.specType || device.did
    if (!force && this._specs.has(key)) return this._specs.get(key)
    const { fetchDeviceSpec } = await import('./spec.js')
    const spec = await fetchDeviceSpec(this, device)
    this._specs.set(key, spec)
    return spec
  }

  async getProps(did, pairs, datasource = 1) {
    const out = []
    for (let i = 0; i < pairs.length; i += 40) {
      const chunk = pairs.slice(i, i + 40)
      const r = await this.request('/miotspec/prop/get', {
        params: chunk.map(([siid, piid]) => ({ did, siid, piid })),
        datasource,
      })
      if (Array.isArray(r)) out.push(...r)
    }
    return out
  }

  async setProp(did, siid, piid, value) {
    const result = await this.request('/miotspec/prop/set', {
      params: [{ did, siid, piid, value }],
    })
    const items = Array.isArray(result) ? result : [result]
    for (const item of items) {
      if (item && typeof item === 'object' && typeof item.code === 'number' && item.code < 0) {
        throw new MijiaApiError(`设备拒绝了控制 ${did} siid=${siid} piid=${piid}：code=${item.code} ${item.message ?? ''}`, item.code, '/miotspec/prop/set')
      }
    }
    return result
  }

  async runAction(did, siid, aiid, input) {
    const payload = input === undefined ? { did, siid, aiid } : { did, siid, aiid, in: input }
    const result = await this.request('/miotspec/action', { params: payload })
    const items = Array.isArray(result) ? result : [result]
    for (const item of items) {
      if (item && typeof item === 'object' && typeof item.code === 'number' && item.code < 0) {
        throw new MijiaApiError(`设备拒绝了动作 ${did} siid=${siid} aiid=${aiid}：code=${item.code} ${item.message ?? ''}`, item.code, '/miotspec/action')
      }
    }
    return result
  }
}

/** <parent>.sN（N 是正整数）→ 父 did；group.xxx、blt.3.x 等原样返回。 */
export function targetDidOf(did) {
  const m = /^(.*)\.s(\d+)$/.exec(String(did))
  if (m && m[1] && Number(m[2]) > 0) return m[1]
  return String(did)
}

export function roomNameOf(home, did) {
  const base = targetDidOf(did)
  const room = home.roomlist.find((r) => r.dids.some((d) => d === did || targetDidOf(d) === base))
  return room ? room.name : '未分配房间'
}
