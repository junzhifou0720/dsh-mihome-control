import test from 'node:test'
import assert from 'node:assert/strict'
import { genNonce, signedNonce, rc4Encrypt, rc4Decrypt, buildEncParams } from '../src/crypto.js'
import { normalizeSpec } from '../src/spec.js'
import { coerceValue, resolveDevice, ordinaryDevices, QueryError, deviceSummary, findProperty } from '../src/service.js'

const b64 = (s) => Buffer.from(s).toString('base64')

test('signedNonce 是 32 字节的 SHA256 并随 nonce 变化', () => {
  const ss = b64('ssecurity-1234')
  const a = signedNonce(ss, b64('nonce-aaaa'))
  const b = signedNonce(ss, b64('nonce-bbbb'))
  assert.equal(Buffer.from(a, 'base64').length, 32)
  assert.equal(a, signedNonce(ss, b64('nonce-aaaa')))
  assert.notEqual(a, b)
})

test('genNonce 为 12~13 字节且每次不同', () => {
  const a = genNonce()
  const b = genNonce()
  assert.ok(Buffer.from(a, 'base64').length >= 12 && Buffer.from(a, 'base64').length <= 13)
  assert.notEqual(a, b)
})

test('RC4 加解密中文往返且同输入结果确定', () => {
  const key = b64('0123456789abcdef')
  const plain = '客厅灯 亮度 50% — 温度 26℃'
  const cipher = rc4Encrypt(key, plain)
  assert.notEqual(cipher, plain)
  assert.equal(rc4Decrypt(key, cipher).toString('utf8'), plain)
  assert.equal(cipher, rc4Encrypt(key, plain))
})

test('buildEncParams 含签名且不残留明文', () => {
  const ssecurity = b64('ssecurity-1234')
  const nonce = b64('nonce-abcd')
  const plain = { data: '{"limit":100}', limit: '100' }
  const p = buildEncParams('/app/v2/home/device_list_page', 'POST', ssecurity, nonce, plain)
  assert.equal(p.signature.length, 28)
  assert.equal(p.ssecurity, ssecurity)
  assert.equal(p._nonce, nonce)
  assert.ok(!Object.values(p).includes('{"limit":100}'))
  for (const [k, v] of Object.entries(p)) {
    if (k === 'ssecurity' || k === '_nonce') continue
    assert.doesNotThrow(() => Buffer.from(v, 'base64'))
  }
  assert.equal(p.signature, buildEncParams('/app/v2/home/device_list_page', 'POST', ssecurity, nonce, plain).signature)
  assert.notEqual(p.signature, buildEncParams('/app/v2/home/device_list_page', 'POST', ssecurity, nonce, { data: '{"a":2}' }).signature)
})

test('normalizeSpec 支持数组型 value-range 与枚举', () => {
  const spec = normalizeSpec({
    services: [{
      iid: 2,
      type: 'urn:miot-spec-v2:service:light:00007802:1',
      description: 'Light',
      properties: [
        { iid: 1, type: 'urn:miot-spec-v2:property:on:00000006:1', format: 'bool', access: ['read', 'write'] },
        { iid: 2, type: 'urn:miot-spec-v2:property:brightness:0000000D:1', format: 'uint8', access: ['read', 'write', 'notify'], 'value-range': [1, 100, 1], unit: 'percentage' },
        { iid: 3, type: 'urn:miot-spec-v2:property:mode:00000008:1', format: 'uint8', access: ['read', 'write'], 'value-list': [{ value: 0, description: 'off' }, { value: 1, description: 'on' }] },
      ],
    }],
  })
  assert.equal(spec.properties.length, 3)
  const bright = spec.properties.find((p) => p.name === 'brightness')
  assert.deepEqual(bright.range, { min: 1, max: 100, step: 1 })
  const mode = spec.properties.find((p) => p.name === 'mode')
  assert.equal(mode.values[1].label, 'on')
})

test('coerceValue 校验类型、范围与枚举', () => {
  const prop = { name: 'brightness', format: 'uint8', range: { min: 1, max: 100, step: 1 }, values: [] }
  assert.equal(coerceValue(prop, '60'), 60)
  assert.equal(coerceValue(prop, 100), 100)
  assert.throws(() => coerceValue(prop, 101), /超出范围/)
  const sw = { name: 'on', format: 'bool', values: [] }
  assert.equal(coerceValue(sw, 'true'), true)
  assert.equal(coerceValue(sw, '关'), false)
  const mode = { name: 'heat-level', format: 'uint8', values: [{ value: 1, label: '低' }, { value: 2, label: '中' }] }
  assert.equal(coerceValue(mode, '中'), 2)
  assert.equal(coerceValue(mode, '2'), 2)
  assert.throws(() => coerceValue(mode, '高'), /值无效/)
})

test('resolveDevice 精确优先、重名报候选、找不到报错', () => {
  const devices = [
    { did: '1', targetDid: '1', name: '卧室灯', roomName: '卧室', homeName: '我的家', model: 'x', isOnline: true },
    { did: '2', targetDid: '2', name: '客厅灯', roomName: '客厅', homeName: '我的家', model: 'x', isOnline: true },
    { did: '3', targetDid: '3', name: '灯带', roomName: '客厅', homeName: '我的家', model: 'x', isOnline: true },
  ]
  assert.equal(resolveDevice(devices, '卧室灯').did, '1')
  assert.equal(resolveDevice(devices, '1').did, '1')
  assert.throws(() => resolveDevice(devices, '灯'), QueryError)
  assert.equal(resolveDevice(devices, '客厅灯').did, '2')
})

test('ordinaryDevices 过滤特殊设备', () => {
  const list = [
    { did: 'a', specType: 'urn:miot-spec-v2:device:light:0000A001:x:1' },
    { did: 'b', specType: 'urn:miot-spec-v2:device:camera:0000A01C:x:1' },
    { did: 'c', specType: 'urn:miot-spec-v2:device:speaker:0000A015:x:1' },
    { did: 'd', specType: '' },
    { did: 'e', specType: 'urn:miot-spec-v2:device:electric-blanket:0000A069:x:1' },
  ]
  assert.deepEqual(ordinaryDevices(list).map((d) => d.did), ['a', 'e'])
})

test('findProperty 按英文名与中文标签查找可写属性', () => {
  const spec = normalizeSpec({
    services: [{
      iid: 2, type: 'urn:miot-spec-v2:service:light:00007802:1', description: '灯',
      properties: [
        { iid: 1, type: 'urn:miot-spec-v2:property:on:00000006:1', description: '开关', format: 'bool', access: ['read', 'write'] },
        { iid: 2, type: 'urn:miot-spec-v2:property:brightness:0000000D:1', description: '亮度', format: 'uint8', access: ['read', 'write'], 'value-range': [1, 100, 1] },
      ],
    }],
  })
  assert.equal(findProperty(spec, 'on', { writableOnly: true }).piid, 1)
  assert.equal(findProperty(spec, '亮度', { writableOnly: true }).name, 'brightness')
  assert.throws(() => findProperty(spec, '色温', { writableOnly: true }), QueryError)
})
