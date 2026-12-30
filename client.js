// dsh-mihome 设置面板（Client half）：在「设置 → 米家设备」里由用户自己扫码登录、查看状态、退出。
// 遵循 DSH 浏览器模块格式：window.__ModuleLoader__.load({ id, factory })，不要用 module.exports。
window.__ModuleLoader__.load({
  id: 'dsh-mihome-control',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const T = {
      bgBase: 'var(--dsw-alias-bg-base, #111827)',
      layer1: 'var(--dsw-alias-bg-layer-1, #1f2937)',
      layer2: 'var(--dsw-alias-bg-layer-2, #273244)',
      border1: 'var(--dsw-alias-border-l1, rgba(148,163,184,0.18))',
      border2: 'var(--dsw-alias-border-l2, rgba(148,163,184,0.32))',
      primary: 'var(--dsw-alias-label-primary, #f3f4f6)',
      secondary: 'var(--dsw-alias-label-secondary, #cbd5e1)',
      brand: 'var(--dsw-alias-brand-primary, #60a5fa)',
      success: 'var(--dsw-alias-state-success-primary, #22c55e)',
      warn: 'var(--dsw-alias-state-warn-primary, #f59e0b)',
      error: 'var(--dsw-alias-state-error-primary, #ef4444)',
      idle: 'var(--dsw-alias-state-idle-primary, #94a3b8)',
    }

    const page = {
      display: 'flex', flexDirection: 'column', gap: '18px', width: '100%', maxWidth: '680px',
      boxSizing: 'border-box', color: T.primary, fontSize: '13px', lineHeight: 1.65,
    }
    const titleStyle = { fontSize: '18px', fontWeight: 700, color: T.primary, margin: 0 }
    const hintStyle = { fontSize: '12px', color: T.secondary, lineHeight: 1.6 }
    const card = {
      display: 'flex', flexDirection: 'column', gap: '14px', padding: '18px 20px',
      borderRadius: '14px', border: '1px solid ' + T.border1, background: T.layer1,
      boxSizing: 'border-box', width: '100%',
    }
    const row = { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }
    const btnBase = {
      padding: '8px 18px', borderRadius: '10px', fontSize: '13px', fontWeight: 600,
      cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1.4, whiteSpace: 'nowrap',
    }
    const primaryBtn = { ...btnBase, border: '1px solid transparent', background: T.brand, color: T.bgBase }
    const secondaryBtn = { ...btnBase, border: '1px solid ' + T.border2, background: 'transparent', color: T.primary }

    function fmtTime(iso) {
      if (!iso) return '—'
      try {
        const d = new Date(iso)
        if (Number.isNaN(d.getTime())) return String(iso)
        const p = (n) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
      } catch { return String(iso) }
    }
    function fmtCountdown(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0))
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    }

    async function api(path, options) {
      const res = await fetch(path, {
        cache: 'no-store',
        ...options,
        headers: { 'content-type': 'application/json', ...(options && options.headers ? options.headers : {}) },
      })
      let data = null
      try { data = await res.json() } catch { /* 非 JSON 响应 */ }
      if (!res.ok) throw new Error((data && data.error) || `请求失败（HTTP ${res.status}）`)
      if (data && data.ok === false) throw new Error(data.error || data.message || '请求失败')
      return data
    }

    function Panel() {
      const [state, setState] = useState(null)
      const [busy, setBusy] = useState('')
      const [actionError, setActionError] = useState('')
      const [confirmingLogout, setConfirmingLogout] = useState(false)
      const [qrKey, setQrKey] = useState(0)
      const wasWaiting = useRef(false)

      const load = useCallback(async () => {
        try {
          const d = await api('/mihome-plugin/status')
          setState(d)
        } catch (e) {
          // 轮询失败时保留上一次状态，只显示错误提示；避免页面闪回空态
          setActionError(String((e && e.message) || e))
        }
      }, [])

      useEffect(() => {
        let stopped = false
        load()
        const timer = setInterval(() => { if (!stopped) load() }, 2000)
        return () => { stopped = true; clearInterval(timer) }
      }, [load])

      useEffect(() => {
        const waiting = Boolean(state && state.qr_available && !state.logged_in)
        if (waiting && !wasWaiting.current) setQrKey(Date.now())
        wasWaiting.current = waiting
      }, [state && state.qr_available, state && state.logged_in])

      const startLogin = async () => {
        setBusy('start')
        setActionError('')
        try {
          const d = await api('/mihome-plugin/login/start', { method: 'POST', body: '{}' })
          setState(d)
          setQrKey(Date.now())
        } catch (e) {
          setActionError(String((e && e.message) || e))
        } finally { setBusy('') }
      }

      const logout = async () => {
        setBusy('logout')
        setActionError('')
        try {
          const d = await api('/mihome-plugin/logout', { method: 'POST', body: '{}' })
          setState(d)
        } catch (e) {
          setActionError(String((e && e.message) || e))
        } finally { setBusy(''); setConfirmingLogout(false) }
      }

      const loggedIn = Boolean(state && state.logged_in)
      const waiting = Boolean(state && state.qr_available && !loggedIn)
      const failed = Boolean(state && state.login_status === 'error')
      const idle = !state
      const statusColor = loggedIn ? T.success : waiting ? T.warn : failed ? T.error : T.idle
      const statusText = loggedIn ? '已登录' : waiting ? '等待扫码' : failed ? '登录失败' : '未登录'
      const serverMessage = state && state.message ? String(state.message) : ''
      const errorText = actionError || (!loggedIn && failed ? serverMessage : '')

      return h('div', { style: page },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('h2', { style: titleStyle }, '米家设备'),
          h('div', { style: hintStyle }, '用米家 App 扫码登录后，模型即可控制灯、插座、空调、窗帘、电热毯等普通设备。'),
        ),
        h('div', { style: card },
          h('div', { style: row },
            h('span', { style: { width: '9px', height: '9px', borderRadius: '50%', background: statusColor, flex: '0 0 auto' } }),
            h('span', { style: { fontSize: '15px', fontWeight: 700, color: T.primary } }, idle ? '读取中…' : statusText),
            loggedIn && state.account && state.account.user_id
              ? h('span', { style: { ...hintStyle, marginLeft: '4px' } }, '账号 ' + state.account.user_id)
              : null,
          ),
          loggedIn && state.account
            ? h('div', { style: hintStyle },
                `凭证有效期至 ${fmtTime(state.account.expires_at)}${state.account.can_auto_refresh ? '，到期会自动续期。' : '（缺少自动续期凭证，到期后需重新扫码）。'}`)
            : null,
          loggedIn
            ? h('div', { style: hintStyle }, '登录状态由本机共享，所有会话都能使用该米家账号；退出后需要重新扫码。')
            : null,

          waiting
            ? h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', paddingTop: '4px' } },
                h('div', {
                  style: {
                    padding: '10px', borderRadius: '14px', background: '#ffffff', lineHeight: 0,
                    border: '1px solid ' + T.border1,
                  },
                },
                  h('img', {
                    src: `/mihome-plugin/qr?v=${qrKey}`,
                    alt: '米家登录二维码',
                    width: 240, height: 240,
                    style: { display: 'block', width: '240px', height: '240px', borderRadius: '6px' },
                  }),
                ),
                h('div', { style: { fontSize: '13px', fontWeight: 600, color: T.primary } },
                  '请用米家 App 扫描二维码'),
                h('div', { style: hintStyle }, '在手机上确认登录后，本页会自动更新为「已登录」，不需要手动确认。'),
                h('div', { style: { ...hintStyle, fontVariantNumeric: 'tabular-nums' } },
                  `二维码有效期剩余 ${fmtCountdown(state.expires_in_seconds)}`),
              )
            : null,

          !loggedIn && !waiting
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                h('div', { style: hintStyle },
                  '点击下方按钮获取二维码，然后用米家 App 扫码登录。二维码约 2 分钟内有效；登录状态会自动检测。'),
                h('div', { style: hintStyle }, '登录凭证只保存在本机，模型工具不会接触登录过程。'),
              )
            : null,

          confirmingLogout
            ? h('div', { style: { fontSize: '12px', color: T.warn, lineHeight: 1.6 } },
                '退出会删除本机保存的米家凭证，下次使用需要重新扫码。')
            : null,

          errorText
            ? h('div', { style: { fontSize: '12px', color: T.error, lineHeight: 1.6, wordBreak: 'break-word' } }, errorText)
            : null,

          h('div', { style: { ...row, gap: '10px' } },
            !loggedIn && !waiting
              ? h('button', {
                  type: 'button', style: { ...primaryBtn, opacity: busy ? 0.6 : 1 },
                  disabled: Boolean(busy), onClick: startLogin,
                }, busy === 'start' ? '正在获取二维码…' : (failed ? '重新获取二维码' : '获取登录二维码'))
              : null,
            loggedIn
              ? h('button', {
                  type: 'button', style: { ...secondaryBtn, opacity: busy ? 0.6 : 1 },
                  disabled: Boolean(busy), onClick: load,
                }, '刷新状态')
              : null,
            loggedIn && !confirmingLogout
              ? h('button', {
                  type: 'button', style: { ...secondaryBtn, opacity: busy ? 0.6 : 1, color: T.error },
                  disabled: Boolean(busy), onClick: () => setConfirmingLogout(true),
                }, '退出登录')
              : null,
            loggedIn && confirmingLogout
              ? h('button', {
                  type: 'button', style: { ...secondaryBtn, opacity: busy ? 0.6 : 1, color: T.error, borderColor: T.error },
                  disabled: Boolean(busy), onClick: logout,
                }, busy === 'logout' ? '正在退出…' : '确认退出')
              : null,
            loggedIn && confirmingLogout
              ? h('button', {
                  type: 'button', style: { ...secondaryBtn, opacity: busy ? 0.6 : 1 },
                  disabled: Boolean(busy), onClick: () => setConfirmingLogout(false),
                }, '取消')
              : null,
          ),
        ),
        h('div', { style: hintStyle },
          '登录、退出账号都在这个设置页完成；模型只负责控制设备。'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mihome',
          order: 30,
          label: '米家设备',
        }, Panel))
      },
    }
  },
})
