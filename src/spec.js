// MIoT 规格拉取与归一化：设备用 did 标识，能力由 siid / piid / aiid 描述。
// 云端 /miotspec/device/getspec 优先，失败回退 miot-spec.org 公开规格。

export const INTERNAL_SERVICES = new Set(['device-information', 'scene', 'misc', 'switch-ext', 'default'])
export const PUBLIC_SPEC_BASE = 'https://miot-spec.org/miot-spec-v2'

function partOfType(type, kind) {
  const parts = String(type ?? '').split(':')
  if (parts.length < 5 || parts[0] !== 'urn' || parts[2] !== kind) return ''
  return parts[3] ?? ''
}

function serviceNameOf(type) {
  return partOfType(type, 'service')
}

function labelOf(obj, fallback) {
  const c = typeof obj.comment === 'string' ? obj.comment.trim() : ''
  const d = typeof obj.description === 'string' ? obj.description.trim() : ''
  return c || d || fallback
}

export function normalizeSpec(root) {
  const services = []
  const rawServices = Array.isArray(root?.services) ? root.services : []
  for (const svc of rawServices) {
    if (!svc || typeof svc !== 'object') continue
    const name = serviceNameOf(svc.type)
    if (!name) continue
    const siid = Number(svc.iid ?? 0)
    if (siid <= 0) continue
    const properties = []
    for (const p of Array.isArray(svc.properties) ? svc.properties : []) {
      if (!p || typeof p !== 'object') continue
      const pname = partOfType(p.type, 'property')
      if (!pname) continue
      const piid = Number(p.iid ?? 0)
      if (piid <= 0) continue
      const access = Array.isArray(p.access) ? p.access.map(String) : []
      const readable = access.length === 0 || access.includes('read')
      const writable = access.includes('write')
      let range = null
      const vr = p['value-range']
      if (Array.isArray(vr) && vr.length >= 2) {
        const min = Number(vr[0])
        const max = Number(vr[1])
        const step = Number(vr[2] ?? 1)
        if (Number.isFinite(min) && Number.isFinite(max) && max >= min) range = { min, max, step: Number.isFinite(step) && step > 0 ? step : 1 }
      } else if (vr && typeof vr === 'object') {
        const min = Number(vr.min ?? NaN)
        const max = Number(vr.max ?? NaN)
        const step = Number(vr.step ?? 1)
        if (Number.isFinite(min) && Number.isFinite(max) && max >= min) range = { min, max, step: Number.isFinite(step) && step > 0 ? step : 1 }
      }
      const values = Array.isArray(p['value-list'])
        ? p['value-list']
            .filter((v) => v && typeof v === 'object' && v.value !== undefined)
            .map((v) => ({ value: typeof v.value === 'number' ? v.value : Number(v.value), label: labelOf(v, String(v.value)) }))
        : []
      properties.push({
        siid,
        piid,
        name: pname,
        label: labelOf(p, pname),
        format: String(p.format ?? ''),
        unit: String(p.unit ?? ''),
        readable,
        writable,
        range,
        values,
      })
    }
    const actions = []
    for (const a of Array.isArray(svc.actions) ? svc.actions : []) {
      if (!a || typeof a !== 'object') continue
      const aname = partOfType(a.type, 'action')
      if (!aname) continue
      const aiid = Number(a.iid ?? 0)
      if (aiid <= 0) continue
      const args = []
      for (const inp of Array.isArray(a.in) ? a.in : []) {
        if (!inp || typeof inp !== 'object') continue
        if (Number(inp.piid ?? inp.iid ?? 0) > 0) args.push(Number(inp.piid ?? inp.iid))
      }
      actions.push({ siid, aiid, name: aname, label: labelOf(a, aname), inputs: args })
    }
    services.push({ siid, type: String(svc.type ?? ''), name, label: labelOf(svc, name), properties, actions })
  }
  return {
    services,
    properties: services.flatMap((s) => s.properties.map((p) => ({ ...p, service: s.name, serviceLabel: s.label }))),
    actions: services.flatMap((s) => s.actions.map((a) => ({ ...a, service: s.name, serviceLabel: s.label }))),
  }
}

function deviceCategory(specType) {
  const parts = String(specType ?? '').split(':')
  return parts.length > 3 && parts[2] === 'device' ? parts[3] : ''
}

function publicTypeCandidates(device) {
  const out = []
  const add = (t) => { if (t && !out.includes(t)) out.push(t) }
  const st = String(device.specType ?? '').trim()
  add(st)
  const parts = st.split(':')
  if (parts.length >= 8) add(parts.slice(0, -1).join(':'))
  return out
}

async function fetchJson(url, timeoutMs = 12000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json()
}

let publicIndex = null
let publicIndexAt = 0
async function getPublicIndex() {
  if (publicIndex && Date.now() - publicIndexAt < 24 * 3600 * 1000) return publicIndex
  try {
    const data = await fetchJson(`${PUBLIC_SPEC_BASE}/instances?status=released`, 20000)
    const map = new Map()
    for (const row of Array.isArray(data?.instances) ? data.instances : []) {
      if (row?.model && row?.type) map.set(String(row.model).trim().toLowerCase(), String(row.type))
    }
    if (map.size > 0) {
      publicIndex = map
      publicIndexAt = Date.now()
    }
    return map
  } catch {
    return publicIndex ?? new Map()
  }
}

export async function fetchDeviceSpec(client, device) {
  let lastError = null
  const did = device.targetDid || device.did
  // 1) 云端设备级规格
  try {
    let root = await client.request('/miotspec/device/getspec', { did, force: false, language: 'zh_CN' })
    if (typeof root === 'string') {
      try { root = JSON.parse(root) } catch { /* not JSON */ }
    }
    if (root && Array.isArray(root.services) && root.services.length > 0) {
      const spec = normalizeSpec(root)
      spec.source = 'cloud'
      return spec
    }
  } catch (e) {
    lastError = e
  }

  // 2) miot-spec.org 公开规格：先按 spec_type 候选
  const tryTypes = publicTypeCandidates(device)
  for (const type of tryTypes) {
    try {
      const root = await fetchJson(`${PUBLIC_SPEC_BASE}/instance?type=${encodeURIComponent(type)}`)
      if (root && Array.isArray(root.services) && root.services.length > 0) {
        const spec = normalizeSpec(root)
        spec.source = 'miot-spec.org'
        return spec
      }
    } catch (e) {
      lastError = e
    }
  }

  // 3) 按型号查公开索引
  if (device.model) {
    try {
      const index = await getPublicIndex()
      const type = index.get(String(device.model).trim().toLowerCase())
      if (type) {
        const root = await fetchJson(`${PUBLIC_SPEC_BASE}/instance?type=${encodeURIComponent(type)}`)
        if (root && Array.isArray(root.services) && root.services.length > 0) {
          const spec = normalizeSpec(root)
          spec.source = 'miot-spec.org-index'
          return spec
        }
      }
    } catch (e) {
      lastError = e
    }
  }

  const spec = normalizeSpec(null)
  spec.source = 'none'
  spec.category = deviceCategory(device.specType)
  spec.error = lastError ? String(lastError.message || lastError) : '没有可用规格'
  return spec
}

export { deviceCategory }
