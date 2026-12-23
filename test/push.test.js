import test from 'node:test'
import assert from 'node:assert/strict'
import { createPusher, isPushProvider, normalizeReminder, PUSH_PROVIDERS } from '../lib/push.js'

function fakeFetch(response = { ok: true, status: 200 }) {
  const calls = []
  return {
    calls,
    async fetchImpl(url, init) {
      calls.push({ url, init })
      return response
    },
  }
}

const INFO = { id: 'reminder-1', text: '喝水', time: 1_700_000_000_000 }

test('provider names and payload normalization', () => {
  assert.deepEqual([...PUSH_PROVIDERS], ['off', 'ntfy', 'bark', 'webhook'])
  assert.equal(isPushProvider('bark'), true)
  assert.equal(isPushProvider('smtp'), false)
  assert.equal(isPushProvider(undefined), false)

  const normalized = normalizeReminder({ text: 'x'.repeat(400) })
  assert.ok(normalized.text.length <= 240)
  assert.equal(normalizeReminder({}).text, '提醒时间到了')
})

test('ntfy posts plain text with an ASCII title header', () => {
  const pusher = createPusher({ provider: 'ntfy', url: 'https://ntfy.sh/demo', fetchImpl: fakeFetch().fetchImpl })
  assert.equal(pusher.enabled, true)
  const { url, init } = pusher.build(INFO)
  assert.equal(url, 'https://ntfy.sh/demo')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.Title, 'DSH reminder')
  assert.match(init.headers.Title, /^[\x20-\x7e]+$/)
  assert.equal(init.headers.Priority, 'high')
  assert.equal(init.headers.Tags, 'alarm_clock')
  assert.match(init.headers['content-type'], /text\/plain/)
  assert.match(init.body, /喝水/)
  assert.match(init.body, /DSH 定时提醒/)
})

test('bark and webhook post JSON', () => {
  const bark = createPusher({ provider: 'bark', url: 'https://api.day.app/demo-key/', fetchImpl: fakeFetch().fetchImpl })
  const barkRequest = bark.build(INFO)
  assert.equal(barkRequest.url, 'https://api.day.app/demo-key')
  assert.deepEqual(JSON.parse(barkRequest.init.body), { title: 'DSH 提醒', body: '喝水', group: 'dsh-go-routine' })

  const hook = createPusher({ provider: 'webhook', url: 'https://hook.example.test/r', fetchImpl: fakeFetch().fetchImpl })
  const hookRequest = hook.build(INFO)
  assert.equal(hookRequest.url, 'https://hook.example.test/r')
  assert.deepEqual(JSON.parse(hookRequest.init.body), { source: 'dsh-go-routine', kind: 'reminder', id: 'reminder-1', text: '喝水', time: 1_700_000_000_000 })
})

test('notify sends once and reports success', async () => {
  const fake = fakeFetch({ ok: true, status: 200 })
  const pusher = createPusher({ provider: 'bark', url: 'https://api.day.app/key', fetchImpl: fake.fetchImpl })
  assert.deepEqual(await pusher.notify(INFO), { sent: true })
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].init.method, 'POST')
})

test('off, invalid URLs and missing fetch disable delivery without throwing', async () => {
  const off = createPusher({ provider: 'off', url: 'https://ntfy.sh/demo', fetchImpl: fakeFetch().fetchImpl })
  assert.equal(off.enabled, false)
  assert.deepEqual(await off.notify(INFO), { sent: false, reason: 'off' })

  const invalid = createPusher({ provider: 'ntfy', url: 'ftp://ntfy.sh/demo', fetchImpl: fakeFetch().fetchImpl })
  assert.equal(invalid.enabled, false)
  assert.match(invalid.disabledReason, /http\(s\)/)
  assert.equal((await invalid.notify(INFO)).sent, false)

  const noFetch = createPusher({ provider: 'webhook', url: 'https://hook.example.test/x', fetchImpl: null })
  assert.equal(noFetch.enabled, false)
  const odd = createPusher({ provider: 'carrier-pigeon', url: 'https://x.test' })
  assert.equal(odd.provider, 'off')
  assert.equal(odd.enabled, false)
})

test('network errors and non-2xx responses become sent:false with a logged reason', async () => {
  const warnings = []
  const logger = { warn: message => warnings.push(message) }
  const failing = createPusher({
    provider: 'ntfy',
    url: 'https://ntfy.sh/demo',
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    logger,
  })
  assert.deepEqual(await failing.notify(INFO), { sent: false, reason: 'network' })
  assert.match(warnings[0], /push failed: ECONNREFUSED/)

  const httpError = createPusher({
    provider: 'webhook',
    url: 'https://hook.example.test/x',
    fetchImpl: async () => ({ ok: false, status: 503 }),
    logger,
  })
  assert.deepEqual(await httpError.notify(INFO), { sent: false, reason: 'HTTP 503' })
})
