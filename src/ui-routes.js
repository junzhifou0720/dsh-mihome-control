// 设置面板（Client half）使用的 Host HTTP 路由：状态、启动扫码、退出、二维码图片。
// 登录只由用户在面板里操作，模型工具不再暴露登录/退出能力。

import fs from 'node:fs'
import path from 'node:path'
import { clearAuth, dataDir } from './mijia-auth.js'

function sendJson(res, status, body) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  } catch { /* 响应已关闭 */ }
}

function sameOrigin(req) {
  const origin = req.headers?.origin
  const host = String(req.headers?.host ?? '')
  if (!origin) return true
  try { return new URL(origin).host === host } catch { return false }
}

function readSmallBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (c) => {
      total += c.length
      if (total > limit) { reject(new Error('body too large')); try { req.destroy() } catch {} return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function registerMihomeUiRoutes(ctx, { auth, client, login }) {
  const qrFile = () => path.join(dataDir(), 'login-qr.png')

  const statusPayload = async () => {
    let s
    try { s = await login.check() } catch { s = login.publicState() }
    const loggedIn = auth.hasValidAuth()
    const waiting = !loggedIn && s.status === 'waiting'
    return {
      ok: true,
      logged_in: loggedIn,
      login_status: loggedIn ? 'logged_in' : s.status,
      message: loggedIn ? '已登录' : (s.message || ''),
      qr_available: waiting,
      expires_in_seconds: waiting ? Math.max(0, Number(s.expires_in_seconds ?? 0)) : undefined,
      account: loggedIn ? {
        user_id: auth.auth.userId,
        expires_at: auth.auth.expireTime ? new Date(Number(auth.auth.expireTime)).toISOString() : null,
        can_auto_refresh: auth.canQuickLogin(),
      } : null,
    }
  }

  ctx.inject(['webServer'], (scope) => {
    try {
      const guard = (req, res, methods) => {
        if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'cross-origin refused' }); return false }
        if (!methods.includes(req.method)) { res.writeHead(405, { allow: methods.join(', ') }).end(); return false }
        return true
      }

      scope.webServer.register({
        name: 'mihome-plugin-status',
        kind: 'exact',
        path: '/mihome-plugin/status',
        handler: async (req, res) => {
          if (!guard(req, res, ['GET'])) return
          try { sendJson(res, 200, await statusPayload()) } catch (e) { sendJson(res, 500, { ok: false, error: String(e?.message || e) }) }
        },
      })

      scope.webServer.register({
        name: 'mihome-plugin-qr',
        kind: 'exact',
        path: '/mihome-plugin/qr',
        handler: async (req, res) => {
          if (!guard(req, res, ['GET'])) return
          try {
            const png = await fs.promises.readFile(qrFile())
            res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
            res.end(png)
          } catch {
            sendJson(res, 404, { ok: false, error: '还没有可用的登录二维码' })
          }
        },
      })

      scope.webServer.register({
        name: 'mihome-plugin-login-start',
        kind: 'exact',
        path: '/mihome-plugin/login/start',
        handler: async (req, res) => {
          if (!guard(req, res, ['POST'])) return
          try {
            await readSmallBody(req)
            if (auth.hasValidAuth()) { sendJson(res, 200, await statusPayload()); return }
            await login.start()
            sendJson(res, 200, await statusPayload())
          } catch (e) { sendJson(res, 500, { ok: false, error: String(e?.message || e) }) }
        },
      })

      scope.webServer.register({
        name: 'mihome-plugin-logout',
        kind: 'exact',
        path: '/mihome-plugin/logout',
        handler: async (req, res) => {
          if (!guard(req, res, ['POST'])) return
          try {
            await readSmallBody(req)
            login.cancel()
            clearAuth()
            auth.reload()
            client.invalidateDevices()
            try { fs.rmSync(qrFile(), { force: true }) } catch {}
            sendJson(res, 200, await statusPayload())
          } catch (e) { sendJson(res, 500, { ok: false, error: String(e?.message || e) }) }
        },
      })
    } catch (e) {
      try { console.error('[dsh-mihome] 设置面板路由挂载失败：' + (e?.message || e)) } catch {}
    }
  })
}
