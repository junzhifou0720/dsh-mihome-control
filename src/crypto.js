// 米家云端请求的加密与签名实现。
// 协议研究参考自 MiHomeHub（Services/MijiaCrypto.cs，GPL-3.0）与其上游 Do1e/mijia-api。
// 本文件为独立 JavaScript 重写：RC4-drop1024 + SHA1 参数签名 + SHA256 signedNonce。

import crypto from 'node:crypto'

const RANDOM_HEX = '0123456789abcdef'
const RANDOM_B64URL = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-'

export function randomHex(n) {
  const bytes = crypto.randomBytes(n)
  let out = ''
  for (let i = 0; i < n; i++) out += RANDOM_HEX[bytes[i] & 0x0f]
  return out
}

export function randomBase64Url(n) {
  const bytes = crypto.randomBytes(n)
  let out = ''
  for (let i = 0; i < n; i++) out += RANDOM_B64URL[bytes[i] % RANDOM_B64URL.length]
  return out
}

/**
 * 生成请求 nonce：8 字节随机 + floor(millis / 60000) 的最小大端字节表示。
 */
export function genNonce(nowMs = Date.now()) {
  const random = crypto.randomBytes(8)
  const part2 = Math.floor(nowMs / 60000)
  let n = 1
  let limit = 256
  while (part2 >= limit) {
    n++
    limit *= 256
  }
  const out = Buffer.alloc(8 + n)
  random.copy(out, 0)
  let v = part2
  for (let i = n - 1; i >= 0; i--) {
    out[8 + i] = v % 256
    v = Math.floor(v / 256)
  }
  return out.toString('base64')
}

/** SHA256(base64decode(ssecurity) || base64decode(nonce))，返回 Base64。 */
export function signedNonce(ssecurityB64, nonceB64) {
  const ss = Buffer.from(ssecurityB64, 'base64')
  const nc = Buffer.from(nonceB64, 'base64')
  return crypto.createHash('sha256').update(Buffer.concat([ss, nc])).digest('base64')
}

/** 简易 RC4，drop 前 1024 字节。 */
export function rc4Transform(key, data, discard = 1024) {
  const s = new Uint8Array(256)
  for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff
    const t = s[i]
    s[i] = s[j]
    s[j] = t
  }
  let i = 0
  j = 0
  const next = () => {
    i = (i + 1) & 0xff
    j = (j + s[i]) & 0xff
    const t = s[i]
    s[i] = s[j]
    s[j] = t
    return s[(s[i] + s[j]) & 0xff]
  }
  for (let k = 0; k < discard; k++) next()
  const out = Buffer.alloc(data.length)
  for (let k = 0; k < data.length; k++) out[k] = data[k] ^ next()
  return out
}

export function rc4Encrypt(keyB64, plainText) {
  const key = Buffer.from(keyB64, 'base64')
  return rc4Transform(key, Buffer.from(String(plainText), 'utf8')).toString('base64')
}

export function rc4Decrypt(keyB64, cipherB64) {
  const key = Buffer.from(keyB64, 'base64')
  const data = Buffer.from(String(cipherB64).trim(), 'base64')
  return rc4Transform(key, data)
}

function sign(method, uri, signedNonceB64, params) {
  const parts = [String(method).toUpperCase(), uri]
  for (const k of Object.keys(params).sort()) parts.push(`${k}=${params[k]}`)
  parts.push(signedNonceB64)
  const s = parts.join('&')
  return crypto.createHash('sha1').update(s, 'utf8').digest('base64')
}

/**
 * 生成最终 POST 表单参数。
 * @param {string} uri 例如 /miotspec/prop/get
 * @param {string} method 通常 POST
 * @param {string} ssecurity
 * @param {string} nonce
 * @param {Record<string,string>} paramsPlain 未加密参数（含 data）
 */
export function buildEncParams(uri, method, ssecurity, nonce, paramsPlain) {
  const sn = signedNonce(ssecurity, nonce)

  const step1 = { ...paramsPlain }
  step1.rc4_hash__ = sign(method, uri, sn, step1)

  const step2 = {}
  for (const k of Object.keys(step1).sort()) step2[k] = rc4Encrypt(sn, step1[k])

  const result = {
    signature: sign(method, uri, sn, step2),
    ssecurity,
    _nonce: nonce,
  }
  for (const k of Object.keys(step2)) result[k] = step2[k]
  return result
}
