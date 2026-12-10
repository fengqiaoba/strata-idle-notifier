import z from '@deepseek-ai/schemastery'
import { startMonitor, statusUrl } from './monitor.js'
import { notifyDesktop, IDLE_MESSAGE, TEST_MESSAGE } from './notify.js'

export const name = 'strata-idle-notifier'
export const inject = ['commands', 'credentials']
const DEFAULT_KEY_REF = 'STRATA_API_KEY'

export const Config = z.object({
  baseUrl: z.string().default('').description('Strata API Base URL ending in /v1. Leave blank to suspend polling.'),
  apiKeyRef: z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).default(DEFAULT_KEY_REF)
    .description('DSH credential reference name for this Strata endpoint, such as STRATA_API_KEY.'),
})
const USAGE = '用法：/strata-idle 查看状态，/strata-idle test 试发桌面通知。'

function describe({ kind, code, inFlight }) {
  switch (kind) {
    case 'unconfigured': return '请在当前 DSH profile 的 cordis.patch.yml 为插件设置 baseUrl。'
    case 'invalid-url': return 'Strata API Base URL 无效。请使用以 /v1 结尾的 HTTPS 或本机 HTTP 地址。'
    case 'checking': return '正在查询 Strata 状态。'
    case 'missing-key': return '缺少 Strata API 凭据。请检查 DSH 凭据存储和插件的 apiKeyRef。'
    case 'loading': return '模型正在加载。'
    case 'busy': return `模型正在使用，当前有 ${inFlight} 个未完成请求。`
    case 'idle': return IDLE_MESSAGE
    case 'auth': return `状态接口拒绝访问（HTTP ${code}），查询已暂停。更新该 Strata 凭据后会自动恢复。若只改了网关策略，请重新启用插件。`
    case 'redirect': return `状态接口返回重定向（HTTP ${code}）。请检查 API Base URL 和网关访问策略。`
    case 'http-error': return code === 404
      ? '状态接口返回 HTTP 404。请检查 baseUrl 是否指向提供 /v1/status 的 Strata API。'
      : `状态接口暂时不可用（HTTP ${code}），将自动重试。`
    case 'invalid-response': return '状态接口未返回有效的 loaded 和 activity.in_flight，将自动重试。'
    default: return '暂时无法获取 Strata 状态，将自动重试。'
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const lifetime = new AbortController()
    let url
    let invalidUrl = false
    try {
      url = statusUrl(config.baseUrl)
    } catch {
      invalidUrl = true
    }
    let notificationFailed = false
    const monitor = startMonitor({
      url,
      readKey: async () => (await ctx.credentials.resolve(config.apiKeyRef))?.value,
      async onIdle(signal) {
        notificationFailed = !(await notifyDesktop(IDLE_MESSAGE, signal))
      },
    })
    const snapshot = () => invalidUrl ? { kind: 'invalid-url' } : monitor.snapshot()
    let unregister
    let unregisterStatus
    try {
      const connection = ctx.get?.('connection')
      unregisterStatus = connection?.fetch.register({
        path: '/api/strata-idle-notifier/status',
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch() {
          const { kind, inFlight, code, checkedAt } = snapshot()
          return Response.json({ kind, inFlight, code, checkedAt }, {
            headers: { 'Cache-Control': 'no-store' },
          })
        },
      })
      unregister = ctx.commands.register({
        definitionId: '@local/strata-idle-notifier',
        name: 'strata-idle',
        description: '查看 Strata 模型空闲状态并试发通知',
        input: { hint: '留空查看状态，输入 test 试发通知' },
        recordInput: false,
        async handler({ rawInput, signal }) {
          const action = rawInput.trim()
          if (action === 'test') {
            const ok = await notifyDesktop(TEST_MESSAGE, AbortSignal.any([lifetime.signal, signal]))
            if (ok) notificationFailed = false
            return ok
              ? { kind: 'success', text: '已调用 DSH 主机的桌面通知，请查看系统通知。' }
              : { kind: 'error', text: '试发通知失败。请检查 DSH 主机的图形会话和系统通知设置。' }
          }
          if (action && action !== 'status') return { kind: 'error', text: USAGE }
          const state = snapshot()
          const checkedAt = state.checkedAt ? `\n上次查询（UTC）${state.checkedAt}` : ''
          const warning = notificationFailed ? '\n上次空闲通知调用失败。可运行 /strata-idle test 检查。' : ''
          return { kind: 'success', text: `Strata · ${describe(state)}${checkedAt}${warning}` }
        },
      })
    } catch (error) {
      monitor.dispose()
      void unregisterStatus?.()
      throw error
    }
    return async () => {
      lifetime.abort()
      monitor.dispose()
      unregister()
      await unregisterStatus?.()
    }
  })
}
