// dsh-mihome：DSH Host 插件，把米家普通设备（灯、开关/插座、空调、窗帘、电热毯等）
// 的云端控制能力注册成模型可调用的工具。
//
// 协议来自 MiHomeHub（GPL-3.0）的 MijiaAuth / MijiaCrypto / MijiaClient 的独立 JS 重写。
// 仅使用米家云端私有接口；不包含摄像头等特殊设备。

import { MijiaAuth } from './src/mijia-auth.js'
import { MijiaClient } from './src/mijia-client.js'
import { deviceCategory } from './src/spec.js'
import {
  QueryError,
  deviceSummary,
  getDeviceState,
  ordinaryDevices,
  resolveDevice,
  resolveScene,
  setDeviceProperty,
} from './src/service.js'
import { LoginManager } from './src/login-manager.js'
import { registerMihomeUiRoutes } from './src/ui-routes.js'

export const name = 'dsh-mihome'
export const inject = ['tools']

const OUTPUT = {
  schema: { type: 'object' },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value ?? null) }],
}

/** DSH 要求工具返回值是 lossless JSON：去掉 undefined 字段，非有限数字归一为 null。 */
export function lossless(v, seen = new WeakSet()) {
  if (v === undefined) return undefined
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'bigint') return Number(v)
  if (v === null || typeof v !== 'object') return v
  if (seen.has(v)) return null
  seen.add(v)
  if (Array.isArray(v)) return v.map((x) => { const y = lossless(x, seen); return y === undefined ? null : y })
  const out = {}
  for (const [k, val] of Object.entries(v)) {
    const y = lossless(val, seen)
    if (y !== undefined) out[k] = y
  }
  return out
}

function fail(e) {
  const out = { ok: false, error: String(e?.message || e) }
  if (e instanceof QueryError && Array.isArray(e.candidates) && e.candidates.length > 0) out.candidates = e.candidates
  return out
}

export function apply(ctx) {
  const auth = new MijiaAuth()
  const client = new MijiaClient(auth)
  const login = new LoginManager(auth)

  const tools = []
  const add = (tool) => tools.push(tool)

  add({
    name: 'mihome_list_devices',
    description: '列出米家账号下可通过云端控制的普通设备（灯、开关/插座、空调、窗帘、电热毯、风扇、传感器等）。不包含摄像头、音箱、穿戴、路由器等特殊设备。返回每台设备的 id、名称、房间、家庭、型号、在线状态、类型。',
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: '是否强制跳过 45 秒缓存，重新向米家云拉取设备列表，默认 false' },
        room: { type: 'string', description: '可选：只保留房间名包含该文字的设备' },
        home: { type: 'string', description: '可选：只保留家庭名包含该文字的设备' },
        online_only: { type: 'boolean', description: '可选：只列出在线设备' },
      },
      additionalProperties: false,
    },
    output: OUTPUT,
    async execute(args) {
      try {
        const [all, homes] = await Promise.all([client.getAllDevices(Boolean(args?.refresh)), client.getHomes()])
        let list = ordinaryDevices(all)
        if (args?.room) list = list.filter((d) => d.roomName.includes(String(args.room)))
        if (args?.home) list = list.filter((d) => d.homeName.includes(String(args.home)))
        if (args?.online_only) list = list.filter((d) => d.isOnline)
        return {
          ok: true,
          count: list.length,
          homes: homes.map((h) => h.name),
          devices: list.map((d) => ({ ...deviceSummary(d), category: deviceCategory(d.specType) })),
        }
      } catch (e) { return fail(e) }
    },
  })

  add({
    name: 'mihome_get_device',
    description: '读取一台米家普通设备的当前状态。device 可以是设备名称（如 客厅灯）或 id。返回常用属性及其当前值：on（开关）、brightness（亮度）、color-temperature（色温，开尔文）、heat-level（电热毯档位）等；带 range 的范围和 options 的枚举可写值。verbose=true 时返回该设备规格里的全部可读属性（含厂商自定义设置）和动作清单。',
    parameters: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备名称或 id；名称需能唯一匹配' },
        verbose: { type: 'boolean', description: '可选：显示全部可读属性和动作，默认 false 只看常用控制属性' },
        refresh: { type: 'boolean', description: '可选：强制刷新设备列表缓存' },
      },
      required: ['device'],
      additionalProperties: false,
    },
    output: OUTPUT,
    async execute(args) {
      try {
        let device
        try {
          device = resolveDevice(ordinaryDevices(await client.getAllDevices(Boolean(args?.refresh))), args.device)
        } catch (e) {
          if (e instanceof QueryError && e.candidates.length === 0) {
            device = resolveDevice(ordinaryDevices(await client.getAllDevices(true)), args.device)
          } else throw e
        }
        return await getDeviceState(client, device, { verbose: Boolean(args?.verbose) })
      } catch (e) { return fail(e) }
    },
  })

  add({
    name: 'mihome_set_property',
    description: '控制一台米家普通设备：向米家云写入一个属性（如 on=true 开灯、brightness=60 调亮度、color-temperature=4000 调色温、heat-level=2 调电热毯档位）。先调用 mihome_get_device 查看可写属性名、取值范围和枚举选项。值类型按属性来：开关布尔值传 true/false，数值直接传数字，枚举可传数字或中文标签。返回云端受理 code（0 表示云端受理）以及稍后回读到的实际值。注意米家云端回读有约 0.5~2 秒延迟，本工具会自动等待并回读。',
    parameters: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备名称或 id；名称需能唯一匹配' },
        property: { type: 'string', description: '要写入的属性 name（英文，如 on、brightness、color-temperature、heat-level）或规格里的中文 label' },
        value: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }], description: '目标值：布尔/数字/字符串，或枚举的中文标签' },
      },
      required: ['device', 'property', 'value'],
      additionalProperties: false,
    },
    output: OUTPUT,
    async execute(args) {
      try {
        let device
        try {
          device = resolveDevice(ordinaryDevices(await client.getAllDevices()), args.device)
        } catch (e) {
          if (e instanceof QueryError && e.candidates.length === 0) {
            device = resolveDevice(ordinaryDevices(await client.getAllDevices(true)), args.device)
          } else throw e
        }
        return await setDeviceProperty(client, device, args.property, args.value)
      } catch (e) { return fail(e) }
    },
  })

  add({
    name: 'mihome_list_scenes',
    description: '列出米家账号下的手动场景（一键执行的场景，可由 mihome_run_scene 运行；不含自动化）。',
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: '可选：强制重新拉取场景列表' },
      },
      additionalProperties: false,
    },
    output: OUTPUT,
    async execute(args) {
      try {
        const scenes = await client.getScenes(Boolean(args?.refresh))
        return {
          ok: true,
          count: scenes.length,
          scenes: scenes.map((s) => ({ name: s.name, id: s.sceneId, home: s.homeName, enabled: s.enable })),
        }
      } catch (e) { return fail(e) }
    },
  })

  add({
    name: 'mihome_run_scene',
    description: '执行一个米家手动场景（按场景名称匹配，需唯一）。这是会实际改变多台设备状态的批量动作，执行前确认场景名与用户意图一致。',
    parameters: {
      type: 'object',
      properties: {
        scene: { type: 'string', description: '手动场景名称（唯一匹配），可先调用 mihome_list_scenes 查看' },
      },
      required: ['scene'],
      additionalProperties: false,
    },
    output: OUTPUT,
    async execute(args) {
      try {
        const scenes = await client.getScenes()
        const scene = resolveScene(scenes, args.scene)
        if (scene.enable === false) return { ok: false, error: `场景「${scene.name}」当前处于停用状态` }
        const result = await client.runScene(scene)
        return { ok: true, scene: { name: scene.name, id: scene.sceneId, home: scene.homeName }, accepted: true, cloud_result: result ?? null }
      } catch (e) { return fail(e) }
    },
  })

  let registered = 0
  for (const tool of tools) {
    // 统一做 lossless 清洗：返回值里不能有 undefined / NaN / Infinity
    const originalExecute = tool.execute
    tool.execute = async (args, exec) => lossless(await originalExecute(args, exec))
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => ctx.tools.register(tool))
      } else {
        ctx.tools.register(tool)
      }
      registered++
    } catch (e) {
      console.error(`[dsh-mihome] 注册工具 ${tool.name} 失败：${e?.message || e}`)
    }
  }
  console.log(`[dsh-mihome] 已注册 ${registered}/${tools.length} 个米家工具`)
  // 设置面板的登录路由：登录/退出只由用户在 UI 操作，模型工具里不包含这些能力
  try {
    registerMihomeUiRoutes(ctx, { auth, client, login })
  } catch (e) {
    console.error(`[dsh-mihome] 设置面板路由挂载失败：${e?.message || e}`)
  }
}
