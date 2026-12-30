// 面向模型/CLI 的高层操作：设备名解析、状态读取、属性写入、场景执行。

import { INTERNAL_SERVICES, deviceCategory } from './spec.js'

export class QueryError extends Error {
  constructor(message, candidates = []) {
    super(message)
    this.name = 'QueryError'
    this.candidates = candidates
  }
}

export function deviceSummary(d) {
  return {
    id: d.did,
    name: d.name,
    room: d.roomName,
    home: d.homeName,
    model: d.model,
    online: d.isOnline,
  }
}

/** 只保留能通过 MIoT 规格控制的普通设备；摄像头、音箱、穿戴、路由器等特殊设备不参与。 */
export const EXCLUDED_CATEGORIES = new Set([
  'camera', 'cateye', 'doorbell', 'speaker', 'tv', 'watch', 'band', 'wearable',
  'phone', 'tablet', 'pc', 'scale', 'toothbrush', 'repeater', 'router', 'gateway',
  'hub', 'lock', 'feeder', 'pet', 'frame',
])

export function isOrdinaryDevice(d) {
  if (!String(d.specType || '').startsWith('urn:miot-spec')) return false
  return !EXCLUDED_CATEGORIES.has(deviceCategory(d.specType))
}

export function ordinaryDevices(devices) {
  return devices.filter(isOrdinaryDevice)
}

/** 按 did / 名称查设备；重名时列出候选而不是猜。 */
export function resolveDevice(devices, query) {
  const q = String(query ?? '').trim()
  if (!q) throw new QueryError('请提供设备名称或 id')
  let list = devices.filter((d) => d.did === q)
  if (list.length === 0) {
    const ql = q.toLowerCase()
    list = devices.filter((d) => (d.targetDid && d.targetDid === q))
  }
  if (list.length === 0) {
    const ql = q.toLowerCase()
    list = devices.filter((d) => String(d.name).toLowerCase() === ql)
  }
  if (list.length === 0) {
    const ql = q.toLowerCase()
    list = devices.filter((d) => String(d.name).toLowerCase().includes(ql))
  }
  if (list.length === 0) {
    // 去掉空白再试一次（"客厅 灯" vs "客厅灯"）
    const qs = q.toLowerCase().replace(/\s+/g, '')
    list = devices.filter((d) => String(d.name).toLowerCase().replace(/\s+/g, '').includes(qs))
  }
  if (list.length === 0) throw new QueryError(`没找到设备「${q}」。请调用 mihome_list_devices 查看设备清单。`)
  if (list.length > 1) {
    throw new QueryError(`「${q}」匹配到多台设备，请用更完整的名称或 id 指定：`, list.map(deviceSummary))
  }
  return list[0]
}

/** 日常控制常用的 MIoT 服务；厂商自定义配置服务默认不铺开。 */
export const PRIMARY_SERVICES = new Set([
  'light', 'switch', 'outlet', 'socket', 'air-conditioner', 'fan', 'electric-blanket',
  'curtain', 'curtain-r', 'window-opener', 'heater', 'bath-heater', 'air-purifier',
  'humidifier', 'dehumidifier', 'thermostat', 'environment', 'temperature-humidity-sensor',
  'sensor', 'water-heater', 'kettle', 'rice-cooker', 'cooker', 'microwave', 'oven',
  'coffee-machine', 'airfresh', 'ventilator', 'dryer', 'airer', 'clothes-drying-rack',
  'air-condition-outlet', 'ptc-bath-heater', 'climate',
])

const CORE_PROPERTY_NAMES = new Set(['on', 'brightness', 'color-temperature', 'target-temperature', 'heat-level'])

export function visibleProperties(spec) {
  return spec.properties.filter((p) => !INTERNAL_SERVICES.has(p.service))
}

export function primaryProperties(spec) {
  return visibleProperties(spec).filter((p) => PRIMARY_SERVICES.has(p.service) || CORE_PROPERTY_NAMES.has(p.name))
}

export function visibleActions(spec) {
  return spec.actions.filter((a) => !INTERNAL_SERVICES.has(a.service))
}

export function formatValue(prop, value) {
  if (value === null || value === undefined) return value
  const hit = prop.values?.find((v) => Number(v.value) === Number(value))
  return hit ? `${hit.label}（${value}）` : value
}

/**
 * 读设备当前状态：默认只读常用服务的属性（verbose=true 才铺开全部可读属性）。
 */
export async function getDeviceState(client, device, { verbose = false } = {}) {
  const spec = await client.getSpec(device)
  const allReadable = visibleProperties(spec).filter((p) => p.readable)
  const props = (verbose ? allReadable : primaryProperties(spec).filter((p) => p.readable))
  // 默认视图至少保留设备状态属性；若主服务过滤后为空则回退到全部可读属性
  const effective = props.length > 0 ? props : allReadable
  const out = []
  if (allReadable.length > 0) {
    try {
      const items = await client.getProps(device.targetDid, allReadable.map((p) => [p.siid, p.piid]))
      const byKey = new Map()
      for (const it of items) {
        if (!it || typeof it !== 'object') continue
        byKey.set(`${Number(it.siid)}.${Number(it.piid)}`, it)
      }
      for (const p of effective) {
        const it = byKey.get(`${p.siid}.${p.piid}`)
        if (!it || it.value === undefined) continue
        const row = {
          property: p.name,
          value: it.value,
        }
        if (p.label && p.label !== p.name) row.label = p.label
        if (p.values?.length) {
          const hit = p.values.find((v) => Number(v.value) === Number(it.value))
          if (hit) row.value_label = hit.label
        }
        if (p.unit) row.unit = p.unit
        row.writable = p.writable
        if (p.writable && p.range && !(p.range.min === 0 && p.range.max === 0)) row.range = `${p.range.min}~${p.range.max}`
        if (p.writable && p.values?.length) row.options = p.values.map((v) => `${v.label}=${v.value}`)
        if (verbose) {
          row.siid = p.siid
          row.piid = p.piid
          row.service = p.service
        }
        out.push(row)
      }
    } catch (e) {
      return {
        ok: false,
        device: deviceSummary(device),
        specSource: spec.source,
        error: String(e.message || e),
      }
    }
  }
  return {
    ok: true,
    device: { ...deviceSummary(device), category: deviceCategory(device.specType) },
    specSource: spec.source,
    state: out,
    ...(verbose ? { actions: visibleActions(spec).map((a) => ({ action: a.name, label: a.label })) } : {}),
  }
}

export function findProperty(spec, query, { writableOnly = false } = {}) {
  const q = String(query ?? '').trim()
  if (!q) throw new QueryError('请提供属性名')
  const pool = visibleProperties(spec).filter((p) => (writableOnly ? p.writable : true))
  const ql = q.toLowerCase()
  let list = pool.filter((p) => p.name.toLowerCase() === ql)
  if (list.length === 0) list = pool.filter((p) => String(p.label).toLowerCase() === ql)
  if (list.length === 0) list = pool.filter((p) => p.name.toLowerCase().includes(ql) || String(p.label).toLowerCase().includes(ql))
  if (list.length === 0) {
    const names = pool.map((p) => `${p.name}${p.writable ? '(可写)' : ''}`).join('、') || '（无可用属性）'
    throw new QueryError(`设备规格里没有${writableOnly ? '可写' : ''}属性「${q}」。可用属性：${names}`)
  }
  if (list.length > 1) {
    const exact = list.filter((p) => p.name.toLowerCase() === ql || String(p.label).toLowerCase() === ql)
    if (exact.length === 1) return exact[0]
    throw new QueryError(`属性「${q}」不唯一：${list.map((p) => `${p.service}.${p.name}(${p.label})`).join('、')}`)
  }
  return list[0]
}

export function coerceValue(prop, raw) {
  const fmt = String(prop.format || '').toLowerCase()
  let value = raw
  if (typeof raw === 'string') {
    const t = raw.trim()
    const tl = t.toLowerCase()
    if (fmt === 'bool' || fmt === 'boolean') {
      if (['true', '1', 'on', 'yes', '开', '打开', '开启'].includes(tl)) value = true
      else if (['false', '0', 'off', 'no', '关', '关闭'].includes(tl)) value = false
    } else if (['uint8', 'uint16', 'uint32', 'uint64', 'int8', 'int16', 'int32', 'int64', 'float', 'double'].includes(fmt)) {
      if (t !== '' && Number.isFinite(Number(t))) value = Number(t)
    }
    // 枚举按选项标签匹配
    if (prop.values?.length && typeof value === 'string' && !['bool', 'boolean'].includes(fmt)) {
      const byLabel = prop.values.find((v) => String(v.label) === t) ?? prop.values.find((v) => String(v.label).toLowerCase() === tl)
      if (byLabel) value = byLabel.value
      else if (Number.isFinite(Number(t))) value = Number(t)
    } else if (prop.values?.length && typeof value === 'number') {
      // ok
    }
  }
  if (prop.values?.length) {
    const hit = prop.values.find((v) => Number(v.value) === Number(value))
    if (!hit) throw new QueryError(`属性「${prop.name}」的值无效：${raw}。可选：${prop.values.map((v) => `${v.label}=${v.value}`).join('、')}`)
    value = hit.value
    return value
  }
  if (fmt === 'bool' || fmt === 'boolean') {
    if (typeof value !== 'boolean') throw new QueryError(`属性「${prop.name}」需要布尔值（true/false）`)
    return value
  }
  if (['uint8', 'uint16', 'uint32', 'uint64', 'int8', 'int16', 'int32', 'int64', 'float', 'double'].includes(fmt)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new QueryError(`属性「${prop.name}」需要数字，收到 ${raw}`)
    if (prop.range) {
      if (value < prop.range.min || value > prop.range.max) {
        throw new QueryError(`属性「${prop.name}」超出范围：${prop.range.min}~${prop.range.max}`)
      }
    }
    return value
  }
  if (typeof value !== 'string') return String(value)
  return value
}

/**
 * 设置设备属性：属性可用英文 name 或规格里的中文 label/描述。
 */
export async function setDeviceProperty(client, device, propertyQuery, rawValue) {
  const spec = await client.getSpec(device)
  const prop = findProperty(spec, propertyQuery, { writableOnly: true })
  const value = coerceValue(prop, rawValue)
  const result = await client.setProp(device.targetDid, prop.siid, prop.piid, value)
  let readback = null
  try {
    // 米家云端属性回读有约 0.5~2 秒延迟：短轮询几次，值变成新值就停，避免报出旧缓存
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 550 : 500))
      const items = await client.getProps(device.targetDid, [[prop.siid, prop.piid]])
      if (Array.isArray(items) && items[0] && items[0].value !== undefined) {
        readback = items[0].value
        if (String(readback) === String(value)) break
      }
    }
  } catch { /* 回读失败不影响已下发的结论 */ }
  const out = {
    ok: true,
    device: deviceSummary(device),
    property: prop.name,
    label: prop.label,
    sent: value,
    readback,
    cloud_code: result?.code ?? 0,
  }
  if (prop.values?.length) {
    out.sent_label = formatValue(prop, value)
    if (readback !== null) out.readback_label = formatValue(prop, readback)
  }
  return out
}

export function resolveScene(scenes, query) {
  const q = String(query ?? '').trim()
  if (!q) throw new QueryError('请提供场景名称')
  const ql = q.toLowerCase()
  let list = scenes.filter((s) => s.name.toLowerCase() === ql)
  if (list.length === 0) list = scenes.filter((s) => s.name.toLowerCase().includes(ql))
  if (list.length === 0) throw new QueryError(`没找到手动场景「${q}」。请调用 mihome_list_scenes 查看。`)
  if (list.length > 1) {
    throw new QueryError(`「${q}」匹配到多个场景，请用更完整的名称：`, list.map((s) => ({ name: s.name, id: s.sceneId })))
  }
  return list[0]
}
