window.__ModuleLoader__.load({
  id: '@local/strata-idle-notifier',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const slot = 'conversation.input.right'
    const namespace = 'local-strata-idle-notifier'
    const en = {
      opening: 'Checking', unconfigured: 'Set up', 'invalid-url': 'Invalid URL', checking: 'Checking',
      'missing-key': 'Key needed', loading: 'Loading', busy: 'Busy', idle: 'Idle', auth: 'Auth failed',
      redirect: 'Redirected', 'http-error': 'API error', 'invalid-response': 'Invalid response',
      unreachable: 'Unreachable', error: 'Unavailable', offline: 'Disconnected', forbidden: 'Access denied',
      'unconfigured-help': 'Set baseUrl in the DSH profile configuration.',
      'invalid-url-help': 'Set baseUrl to the Strata API address ending in /v1.',
      'missing-key-help': 'Check apiKeyRef and the credential saved on the DSH host.',
      'auth-help': 'Check the API key and gateway permissions.',
      'not-found-help': 'Check that the Strata API offers /v1/status.',
      jobs: '{count} active requests',
    }
    const zh = {
      opening: '查询中', unconfigured: '待配置', 'invalid-url': '地址有误', checking: '查询中',
      'missing-key': '缺少密钥', loading: '加载中', busy: '忙碌', idle: '空闲', auth: '鉴权失败',
      redirect: '接口重定向', 'http-error': '接口异常', 'invalid-response': '响应异常',
      unreachable: '无法连接', error: '暂不可用', offline: '连接断开', forbidden: '无权查看',
      'unconfigured-help': '请在 DSH profile 配置中设置 baseUrl。',
      'invalid-url-help': '请填写以 /v1 结尾的 Strata API 地址。',
      'missing-key-help': '请在 DSH 主机凭据存储中设置 STRATA_API_KEY。',
      'auth-help': '请检查 API Key 和网关权限。',
      'not-found-help': '请确认 Strata API 提供 /v1/status。',
      jobs: '有 {count} 个未完成请求',
    }
    const tones = {
      idle: 'success', busy: 'warn', loading: 'warn', opening: 'idle', checking: 'idle', unconfigured: 'idle',
    }
    const initial = { kind: 'opening' }

    function StatusBadge({ locale }) {
      const [state, setState] = React.useState(initial)
      const subscribe = React.useCallback((listener) => locale.subscribe(listener), [locale])
      const getSnapshot = React.useCallback(() => locale.getSnapshot(), [locale])
      React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const t = locale.bind(namespace)

      React.useEffect(() => {
        const lifetime = new AbortController()
        let timer
        async function refresh() {
          try {
            const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(4000)])
            const send = window.__DSH_TRANSPORT__?.fetch ?? ((path, options) => fetch(path, options))
            const response = await send('api/strata-idle-notifier/status', { signal, cache: 'no-store' })
            const value = response.ok ? await response.json() : undefined
            if (lifetime.signal.aborted) return
            const fallback = response.status === 401 || response.status === 403 ? 'forbidden' : 'offline'
            setState(value && Object.hasOwn(en, value.kind) ? value : { kind: fallback })
          } catch {
            if (!lifetime.signal.aborted) setState({ kind: 'offline' })
          } finally {
            if (!lifetime.signal.aborted) timer = setTimeout(refresh, 2500)
          }
        }
        void refresh()
        return () => {
          lifetime.abort()
          clearTimeout(timer)
        }
      }, [])

      const status = t(state.kind)
      const count = state.kind === 'busy' && Number.isSafeInteger(state.inFlight) ? state.inFlight : undefined
      const setup = ['unconfigured', 'missing-key', 'invalid-url'].includes(state.kind)
      const helpKey = setup || state.kind === 'auth' ? `${state.kind}-help`
        : state.kind === 'http-error' && state.code === 404 ? 'not-found-help' : undefined
      const detail = helpKey ? t(helpKey) : count === undefined ? '' : t('jobs').replace('{count}', String(count))
      const title = `Strata · ${status}${detail ? `\n${detail}` : ''}`
      const tone = tones[state.kind] ?? 'error'
      const link = setup ? {
        href: 'https://github.com/fengqiaoba/strata-idle-notifier#安装和配置',
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': title,
      } : {}
      return h(setup ? 'a' : 'span', {
        ...link,
        className: 'strata-idle-status',
        title,
        style: { '--strata-state': `var(--dsw-alias-state-${tone}-primary)` },
      }, h('span', { className: 'strata-idle-status-dot', 'aria-hidden': true }),
      h('span', { className: 'strata-idle-status-name' }, 'Strata'),
      h('span', { className: 'strata-idle-status-text' }, h('span', { 'aria-live': 'polite' }, status),
        count === undefined ? '' : ` ${count}`),
      h('style', null, `
        .strata-idle-status {
          box-sizing:border-box; display:inline-flex; align-items:center; gap:5px; flex:0 1 auto; min-width:0;
          padding:4px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px;
          background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary);
          font:inherit; font-size:12px; line-height:inherit; font-variant-numeric:tabular-nums;
          white-space:nowrap; text-decoration:none;
        }
        .strata-idle-status-dot { flex:none; width:6px; height:6px; border-radius:50%; background:var(--strata-state); }
        .strata-idle-status-name { color:var(--dsw-alias-label-secondary); }
        .strata-idle-status-text { min-width:0; overflow:hidden; text-overflow:ellipsis; }
        .strata-idle-status:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
      `))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const disposeEn = ctx.locale.register(namespace, 'en', en)
          const disposeZh = ctx.locale.register(namespace, 'zh', zh)
          return () => { disposeZh(); disposeEn() }
        })
        const Status = () => h(StatusBadge, { locale: ctx.locale })
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id: namespace, order: 8 }, Status))
      },
    }
  },
})
