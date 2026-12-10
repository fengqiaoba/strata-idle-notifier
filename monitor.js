import { createHash } from 'node:crypto'

export const POLL_MS = 3_000
const TIMEOUT_MS = 8_000
const MAX_STATUS_BYTES = 65_536

export function statusUrl(baseUrl) {
  if (!baseUrl.trim()) return undefined
  const url = new URL(baseUrl.trim())
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new TypeError('Use an HTTPS Strata API base URL, or HTTP on loopback, without credentials, query, or fragment.')
  }
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.endsWith('/v1')) {
    throw new TypeError('Use the Strata API base URL ending in /v1.')
  }
  url.pathname = `${path}/status`
  return url.href
}

export function parseStatus(payload) {
  const loaded = payload?.loaded
  const inFlight = payload?.activity?.in_flight
  if (typeof loaded !== 'boolean' || !Number.isSafeInteger(inFlight) || inFlight < 0) {
    return { kind: 'invalid-response' }
  }
  if (!loaded) return { kind: 'loading' }
  return inFlight === 0 ? { kind: 'idle' } : { kind: 'busy', inFlight }
}

export async function readStatus(url, key, ownerSignal) {
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.any([ownerSignal, AbortSignal.timeout(TIMEOUT_MS)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      const code = response.status
      if (code === 401 || code === 403) return { kind: 'auth', code }
      if (code >= 300 && code < 400) return { kind: 'redirect', code }
      return { kind: 'http-error', code }
    }
    if (!response.body) return { kind: 'invalid-response' }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let raw = ''
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > MAX_STATUS_BYTES) return { kind: 'invalid-response' }
      try {
        raw += decoder.decode(chunk, { stream: true })
      } catch {
        return { kind: 'invalid-response' }
      }
    }
    try {
      return parseStatus(JSON.parse(raw + decoder.decode()))
    } catch {
      return { kind: 'invalid-response' }
    }
  } catch {
    return { kind: 'unreachable' }
  }
}

export function startMonitor({ url, readKey, onIdle, check = readStatus, delay = POLL_MS }) {
  const lifetime = new AbortController()
  let state = { kind: url ? 'checking' : 'unconfigured' }
  let timer
  let wasBusy = false
  let previousFingerprint

  async function poll() {
    try {
      const key = (await readKey())?.trim()
      if (lifetime.signal.aborted) return
      const fingerprint = key ? createHash('sha256').update(key).digest('hex') : undefined
      if (fingerprint !== previousFingerprint) wasBusy = false
      if (!key) {
        state = { kind: 'missing-key' }
      } else if (fingerprint !== previousFingerprint || state.kind !== 'auth') {
        const next = await check(url, key, lifetime.signal)
        if (lifetime.signal.aborted) return
        state = { ...next, checkedAt: new Date().toISOString() }
        if (next.kind === 'busy') wasBusy = true
        if (next.kind === 'idle' && wasBusy) {
          wasBusy = false
          void Promise.resolve().then(() => {
            if (!lifetime.signal.aborted) return onIdle(lifetime.signal)
          }).catch(() => {})
        }
      }
      previousFingerprint = fingerprint
    } catch {
      if (!lifetime.signal.aborted) state = { kind: 'error', checkedAt: new Date().toISOString() }
    } finally {
      if (!lifetime.signal.aborted) {
        timer = setTimeout(poll, delay)
        timer.unref?.()
      }
    }
  }

  if (url) void poll()
  return {
    snapshot: () => state,
    dispose() {
      lifetime.abort()
      clearTimeout(timer)
    },
  }
}
