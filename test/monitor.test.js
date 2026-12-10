import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { Config, apply } from '../host.js'
import { parseStatus, readStatus, startMonitor, statusUrl } from '../monitor.js'
import { notificationCommand, TEST_MESSAGE } from '../notify.js'

const base = 'https://strata.example.com/v1'
const testKey = 'test-only-value'

async function withServer(handler, use) {
  const server = createServer(handler)
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    await use(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

async function until(condition) {
  const limit = Date.now() + 2_000
  while (!condition()) {
    assert.ok(Date.now() < limit, 'condition did not become true')
    await delay(5)
  }
}

test('builds the endpoint and disallows plaintext network URLs and embedded secrets', () => {
  assert.equal(statusUrl(`${base}/`), `${base}/status`)
  assert.equal(statusUrl('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080/v1/status')
  assert.equal(statusUrl(''), undefined)
  for (const invalid of ['http://strata.example.com/v1', 'https://user:pass@example.com/v1', `${base}?access_key=test`, `${base}#foo`, 'https://strata.example.com', `${base}/status`]) {
    assert.throws(() => statusUrl(invalid))
  }
})

test('requires the Strata status fields and recognizes loading, busy, idle', () => {
  assert.deepEqual(parseStatus({ loaded: false, activity: { in_flight: 1 } }), { kind: 'loading' })
  assert.deepEqual(parseStatus({ loaded: true, activity: { in_flight: 2 } }), { kind: 'busy', inFlight: 2 })
  assert.deepEqual(parseStatus({ loaded: true, activity: { in_flight: 0 } }), { kind: 'idle' })
  for (const payload of [null, {}, ...[true, 0.5, '0', -1].map((value) => ({ loaded: true, activity: { in_flight: value } }))]) {
    assert.deepEqual(parseStatus(payload), { kind: 'invalid-response' })
  }
})

test('checks authenticated status, refuses redirects and rejects oversized or malformed replies', async () => {
  const paths = []
  const authorizations = []
  await withServer((request, response) => {
    paths.push(request.url)
    authorizations.push(request.headers.authorization)
    switch (request.url) {
      case '/v1/status': return response.end('{"loaded":true,"activity":{"in_flight":0}}')
      case '/moved': response.writeHead(302, { Location: '/leak' }); return response.end()
      case '/auth': response.writeHead(403); return response.end()
      case '/large': return response.end('x'.repeat(65_537))
      default: return response.end('{malformed')
    }
  }, async (origin) => {
    const check = (path) => readStatus(`${origin}${path}`, testKey, new AbortController().signal)
    assert.deepEqual(await check('/v1/status'), { kind: 'idle' })
    assert.deepEqual(await check('/moved'), { kind: 'redirect', code: 302 })
    assert.deepEqual(await check('/auth'), { kind: 'auth', code: 403 })
    assert.deepEqual(await check('/large'), { kind: 'invalid-response' })
    assert.deepEqual(await check('/invalid'), { kind: 'invalid-response' })
    assert.deepEqual(paths, ['/v1/status', '/moved', '/auth', '/large', '/invalid'])
    assert.ok(authorizations.every((value) => value === `Bearer ${testKey}`))
  })
})

test('notifies once per busy cycle, ignoring initial idle and transient status failure', async () => {
  const samples = ['idle', 'busy', 'unreachable', 'loading', 'idle', 'idle', 'busy', 'idle']
  let checks = 0
  const notifications = []
  const monitor = startMonitor({
    url: base,
    delay: 5,
    readKey: async () => testKey,
    check: async () => ({ kind: samples[checks++] ?? 'idle' }),
    onIdle: () => notifications.push(checks),
  })
  try {
    await until(() => checks >= samples.length)
    assert.deepEqual(notifications, [5, 8])
  } finally {
    monitor.dispose()
  }
})

test('resolves a credential again after an authorization rejection without sending the rejected key again', async () => {
  const keysUsed = []
  let lookups = 0
  let key = testKey
  const monitor = startMonitor({
    url: base,
    delay: 5,
    readKey: async () => { lookups++; return key },
    check: async (url, candidate) => {
      keysUsed.push(candidate)
      return candidate === testKey ? { kind: 'auth', code: 401 } : { kind: 'idle' }
    },
    onIdle: () => assert.fail('initial idle should not notify'),
  })
  try {
    await until(() => lookups >= 3)
    assert.deepEqual(keysUsed, [testKey])
    assert.equal(monitor.snapshot().kind, 'auth')
    key = 'rotated-test-value'
    await until(() => monitor.snapshot().kind === 'idle')
    assert.ok(keysUsed.slice(1).every((value) => value === key))
    assert.ok(keysUsed.includes(key))
  } finally {
    monitor.dispose()
  }
})

test('unloading aborts an active poll and discards a late result', async () => {
  let signal, resolveCheck
  const monitor = startMonitor({
    url: base,
    delay: 5,
    readKey: async () => testKey,
    check: async (url, key, requestSignal) => {
      signal = requestSignal
      return new Promise((resolve) => { resolveCheck = resolve })
    },
    onIdle: () => assert.fail('disposed monitor sent a notification'),
  })
  await until(() => resolveCheck)
  monitor.dispose()
  assert.ok(signal.aborted)
  resolveCheck({ kind: 'idle' })
  await delay(15)
  assert.equal(monitor.snapshot().kind, 'checking')
})

test('registers the human command without polling before configuration and cleans up on disposal', async () => {
  let definition, cleanup
  let unregistered = false
  apply({
    effect: (register) => { cleanup = register() },
    credentials: { resolve: () => assert.fail('unconfigured plugin read credentials') },
    commands: { register: (command) => {
      definition = command
      return () => { unregistered = true }
    } },
  }, Config({}))
  assert.equal(definition.name, 'strata-idle')
  assert.equal(definition.recordInput, false)
  assert.match((await definition.handler({ rawInput: '' })).text, /cordis\.patch\.yml.*baseUrl/)
  assert.equal((await definition.handler({ rawInput: 'unknown' })).kind, 'error')
  cleanup()
  assert.ok(unregistered)
})

test('registers an exact, read-only status route and unregisters on disposal', async () => {
  let route, cleanup, released = false
  apply({
    effect: (register) => { cleanup = register() },
    credentials: { resolve: () => assert.fail('unconfigured plugin read credentials') },
    commands: { register: () => () => {} },
    get: (name) => name === 'connection' ? { fetch: { register(value) {
      route = value
      return async () => { released = true }
    } } } : undefined,
  }, Config({}))
  assert.equal(route.path, '/api/strata-idle-notifier/status')
  assert.deepEqual(route.methods, ['GET'])
  const response = await route.fetch()
  assert.deepEqual(await response.json(), { kind: 'unconfigured' })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  await cleanup()
  assert.ok(released)
})

test('reads the configured credential reference and exposes the polled state', async () => {
  const refs = []
  let authorization, route, cleanup
  await withServer((request, response) => {
    authorization = request.headers.authorization
    response.end('{"loaded":true,"activity":{"in_flight":0}}')
  }, async (origin) => {
    apply({
      effect: (register) => { cleanup = register() },
      credentials: { resolve: async (ref) => { refs.push(ref); return { value: testKey } } },
      commands: { register: () => () => {} },
      get: () => ({ fetch: { register(value) { route = value; return () => {} } } }),
    }, Config({ baseUrl: `${origin}/v1`, apiKeyRef: 'SAVED_STRATA_KEY' }))
    try {
      const end = Date.now() + 2_000
      let state = await (await route.fetch()).json()
      while (state.kind === 'checking' && Date.now() < end) {
        await delay(5)
        state = await (await route.fetch()).json()
      }
      assert.equal(state.kind, 'idle')
      assert.deepEqual(refs, ['SAVED_STRATA_KEY'])
      assert.equal(authorization, `Bearer ${testKey}`)
    } finally {
      await cleanup()
    }
  })
})

test('builds local notification commands for each supported platform', () => {
  assert.deepEqual(notificationCommand(TEST_MESSAGE, 'linux'), ['notify-send', '--app-name=Strata', '--', 'Strata', TEST_MESSAGE])
  assert.equal(notificationCommand(TEST_MESSAGE, 'darwin')[0], '/usr/bin/osascript')
  const windows = notificationCommand(TEST_MESSAGE, 'win32', 'C:\\Windows')
  assert.match(windows[0], /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/)
  assert.ok(Buffer.from(windows.at(-1), 'base64').toString('utf16le').includes(TEST_MESSAGE))
  assert.equal(notificationCommand(TEST_MESSAGE, 'unknown'), undefined)
})
