#!/usr/bin/env node
// 米家协议命令行：用于扫码登录与联调测试。
// 用法：
//   node bin/mihome-cli.mjs login [--qr <png路径>]
//   node bin/mihome-cli.mjs status | logout
//   node bin/mihome-cli.mjs devices | scenes
//   node bin/mihome-cli.mjs device <设备名或did>
//   node bin/mihome-cli.mjs set <设备名或did> <属性名> <值>
//   node bin/mihome-cli.mjs run-scene <场景名>

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { MijiaAuth, clearAuth, defaultAuthFile } from '../src/mijia-auth.js'
import { MijiaClient } from '../src/mijia-client.js'
import {
  deviceSummary,
  getDeviceState,
  resolveDevice,
  resolveScene,
  setDeviceProperty,
} from '../src/service.js'

const require = createRequire(import.meta.url)
const QRCode = require('qrcode')

const args = process.argv.slice(2)
const cmd = args[0] ?? 'help'
const positional = args.slice(1).filter((a) => !a.startsWith('--'))

function option(name) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

function emit(event) {
  console.log('MIHOME_EVENT ' + JSON.stringify(event))
}

function print(value) {
  console.log(JSON.stringify(value, null, 2))
}

async function main() {
  if (cmd === 'help' || cmd === '--help') {
    console.log('Commands: login [--qr path] | status | logout | devices | scenes | device <q> | set <q> <prop> <value> | run-scene <q> | raw <uri> [json]')
    return
  }

  if (cmd === 'logout') {
    clearAuth()
    print({ ok: true, message: '已删除本地凭证' })
    return
  }

  const auth = new MijiaAuth()

  if (cmd === 'status') {
    print({
      ok: true,
      authFile: defaultAuthFile(),
      loggedIn: auth.isLoggedIn(),
      hasValidToken: auth.hasValidAuth(),
      canRefresh: auth.canQuickLogin(),
      userId: auth.auth.userId || undefined,
      expiresAt: auth.auth.expireTime ? new Date(auth.auth.expireTime).toISOString() : undefined,
    })
    return
  }

  if (cmd === 'login') {
    const qrPath = path.resolve(option('qr') || path.join(process.cwd(), 'mihome-login-qr.png'))
    const timeoutMs = Math.max(10, Number(option('timeout') || 125)) * 1000
    const { loginUrl, lp, session } = await auth.startQrLogin()
    await QRCode.toFile(qrPath, loginUrl, { width: 560, margin: 2, errorCorrectionLevel: 'M' })
    emit({ event: 'qr', qrPath, loginUrl, expiresAt: Date.now() + timeoutMs, message: '请用米家 App 扫码' })
    try {
      await auth.waitForScan({ lp, session }, { timeoutMs })
      emit({ event: 'login', ok: true, userId: auth.auth.userId, message: '登录成功，凭证已保存' })
    } catch (e) {
      emit({ event: 'error', ok: false, message: String(e?.message || e) })
      process.exitCode = 1
    }
    return
  }

  const client = new MijiaClient(auth)

  if (cmd === 'devices') {
    const devices = await client.getAllDevices(true)
    print(devices.map(deviceSummary))
    return
  }

  if (cmd === 'scenes') {
    const scenes = await client.getScenes(true)
    print(scenes.map((s) => ({ name: s.name, id: s.sceneId, home: s.homeName, enable: s.enable })))
    return
  }

  if (cmd === 'device') {
    const devices = await client.getAllDevices()
    const device = resolveDevice(devices, positional[0])
    const state = await getDeviceState(client, device)
    const spec = await client.getSpec(device)
    print({ ...state, raw_spec_services: spec.services.map((s) => `${s.siid}:${s.name}`) })
    return
  }

  if (cmd === 'set') {
    const devices = await client.getAllDevices()
    const device = resolveDevice(devices, positional[0])
    const result = await setDeviceProperty(client, device, positional[1], positional[2])
    print(result)
    return
  }

  if (cmd === 'run-scene') {
    const scenes = await client.getScenes()
    const scene = resolveScene(scenes, positional[0])
    const result = await client.runScene(scene)
    print({ ok: true, scene: scene.name, result })
    return
  }

  if (cmd === 'raw') {
    const uri = positional[0]
    let payload = {}
    if (positional[1]) payload = JSON.parse(positional[1])
    const ret = await client.requestRaw(uri, payload)
    print(ret)
    return
  }

  throw new Error(`未知命令：${cmd}`)
}

main().catch((e) => {
  if (cmd === 'login') emit({ event: 'error', ok: false, message: String(e?.message || e) })
  else console.error('ERROR:', e?.message || e)
  process.exitCode = 1
})
