import test from 'node:test'
import assert from 'node:assert/strict'
import { agendaView, defaultForm, reminderCard, stripData, supportsV2, TEMPLATES, templatePrompt, toolCard, words } from '../lib/view.js'

const V1_COMPONENTS = ['stack', 'row', 'text', 'callout', 'steps', 'compare', 'metric', 'chart', 'progress', 'list', 'keyValue', 'table', 'actions', 'image', 'options', 'confirm']
const V2_CAPS_ZH = { locale: 'zh-CN', components: [...V1_COMPONENTS, 'form', 'textField', 'time', 'segmented'] }
const V2_CAPS_EN = { locale: 'en-US', components: V2_CAPS_ZH.components }
const V1_CAPS_ZH = { locale: 'zh-CN', components: V1_COMPONENTS }

const NOW = new Date(2026, 11, 23, 17, 0, 0).getTime()

function sampleSnapshot(overrides = {}) {
  return {
    now: NOW,
    reminders: [
      { id: 'r-1', text: '喝水', time: '08:30', repeat: 'daily', done: false, nextAt: new Date(2026, 11, 24, 8, 30).getTime(), lastFiredAt: null },
      { id: 'r-2', text: '准备站会材料', time: '09:00', repeat: 'weekday', done: false, nextAt: new Date(2026, 11, 24, 9, 0).getTime(), lastFiredAt: null },
    ],
    pending: [{ id: 'r-1', text: '喝水', firedAt: NOW - 60_000 }],
    history: [{ id: 'r-1', text: '喝水', at: NOW - 60_000, kind: 'fired', time: '08:30' }],
    push: { enabled: false, provider: 'off', reason: '' },
    lastPush: null,
    saveError: '',
    ...overrides,
  }
}

const SAMPLE_TASKS = {
  available: true,
  items: [
    { id: 't-1', title: '每日早报', status: 'active', scheduledAt: new Date(2026, 11, 24, 8, 30).toISOString() },
    { id: 't-2', title: '站会', status: 'paused', scheduledAt: new Date(2026, 11, 24, 9, 0).toISOString() },
  ],
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (node === null || typeof node !== 'object') return
  visit(node)
  for (const value of Object.values(node)) walk(value, visit)
}

test('supportsV2 requires the form components to be advertised', () => {
  assert.equal(supportsV2(V2_CAPS_ZH), true)
  assert.equal(supportsV2(V1_CAPS_ZH), false)
  assert.equal(supportsV2({}), false)
  assert.equal(supportsV2(undefined), false)
  assert.equal(supportsV2({ components: ['form', 'textField', 'time'] }), false)
})

test('stripData priority and 24-character limit in Chinese and English', () => {
  const cases = [
    [sampleSnapshot(), SAMPLE_TASKS],
    [sampleSnapshot({ pending: [] }), SAMPLE_TASKS],
    [sampleSnapshot({ pending: [], reminders: [] }), SAMPLE_TASKS],
    [sampleSnapshot({ pending: [], reminders: [] }), { available: true, items: [] }],
    [sampleSnapshot({ pending: [], reminders: [] }), { available: false, items: [] }],
    [sampleSnapshot({ pending: [{ id: 'x', text: '这是一条非常非常非常非常长的提醒内容需要被截断', firedAt: NOW }] }), SAMPLE_TASKS],
  ]
  for (const locale of ['zh-CN', 'en-US']) {
    for (const [snapshot, tasks] of cases) {
      const data = stripData(snapshot, tasks, locale)
      assert.equal(data.icon, 'alarm')
      assert.ok([...data.text].length <= 24, `strip text too long: ${data.text} (${[...data.text].length})`)
      assert.equal([...data.text].includes('\n'), false)
    }
  }
  assert.equal(stripData(sampleSnapshot(), SAMPLE_TASKS, 'zh-CN').text, '到点: 喝水')
  assert.equal(stripData(sampleSnapshot({ pending: [] }), SAMPLE_TASKS, 'zh-CN').text, '08:30 喝水')
  assert.equal(stripData(sampleSnapshot({ pending: [] }), SAMPLE_TASKS, 'en-US').text, '08:30 喝水')
  assert.equal(stripData(sampleSnapshot({ pending: [], reminders: [] }), SAMPLE_TASKS, 'zh-CN').text, '定时 08:30 每日早报')
  assert.equal(stripData(sampleSnapshot({ pending: [], reminders: [] }), SAMPLE_TASKS, 'en-US').text, 'Task 08:30 每日早报')
  assert.equal(stripData(sampleSnapshot({ pending: [], reminders: [] }), { available: true, items: [] }, 'zh-CN').text, '定时提醒 · 未设置')
  assert.equal(stripData(sampleSnapshot({ pending: [], reminders: [] }), { available: false, items: [] }, 'en-US').text, 'Routine · none')
  // A reminder earlier than the next task wins.
  const early = sampleSnapshot({ pending: [], reminders: [{ id: 'e', text: '先喝水', time: '08:00', repeat: 'daily', done: false, nextAt: new Date(2026, 11, 24, 8, 0).getTime() }] })
  assert.equal(stripData(early, SAMPLE_TASKS, 'zh-CN').text, '08:00 先喝水')
})

test('agendaView v2 renders pending card, reminders, form, tasks, templates and footer', () => {
  const view = agendaView({ snapshot: sampleSnapshot(), tasks: SAMPLE_TASKS, caps: V2_CAPS_ZH })
  assert.equal(view.v, 2)
  assert.equal(view.type, 'stack')
  assert.equal(view.title, '定时与提醒')

  const callout = view.children.find(child => child.type === 'callout')
  assert.equal(callout.tone, 'warn')
  assert.match(callout.text, /到点：喝水/)
  const ack = view.children.find(child => child.type === 'actions' && child.items.some(item => item.action === 'ackAll'))
  assert.ok(ack, 'pending card has an acknowledge button')

  const row = view.children.find(child => child.type === 'row')
  assert.deepEqual(row.children.map(metric => metric.value), ['2', '1', '2'])

  const list = view.children.find(child => child.type === 'list')
  assert.equal(list.items.length, 2)
  assert.match(list.items[0].title, /^08:30 喝水$/)
  assert.match(list.items[0].subtitle, /每天 · 下次 明天 08:30/)

  const options = view.children.find(child => child.type === 'options')
  assert.equal(options.id, 'remove')
  assert.deepEqual(options.options.map(option => option.value), ['r-1', 'r-2'])

  const form = view.children.find(child => child.type === 'form')
  assert.equal(form.submit, 'add')
  assert.equal(form.submitLabel, '添加提醒')
  assert.deepEqual(form.children.map(field => [field.type, field.bind, field.label]), [
    ['textField', 'data.form.text', '提醒内容'],
    ['time', 'data.form.time', '时间'],
    ['segmented', 'data.form.repeat', '重复'],
  ])
  const textField = form.children[0]
  assert.equal(textField.required, true)
  assert.equal(textField.maxLength, 60)
  assert.deepEqual(form.children[2].options.map(option => option.value), ['daily', 'weekday', 'once'])

  const taskList = view.children.filter(child => child.type === 'list')[1]
  assert.equal(taskList.items.length, 2)
  assert.equal(taskList.items[0].title, '每日早报')
  assert.deepEqual(taskList.items[0].action, { id: 'runTask', args: { id: 't-1' } })
  assert.match(taskList.items[0].subtitle, /下次 明天 08:30 · 点按立即运行/)
  assert.equal(taskList.items[1].action, undefined, 'paused tasks are not tappable')
  assert.match(taskList.items[1].subtitle, /已暂停/)

  const templates = view.children.find(child => child.type === 'actions' && child.items.some(item => item.action?.id === 'template'))
  assert.equal(templates.items.length, 4)
  assert.deepEqual(templates.items.map(item => item.action.args.key), TEMPLATES.map(template => template.key))

  const texts = view.children.filter(child => child.type === 'text').map(child => child.text)
  assert.ok(texts.some(text => text.includes('最近记录') && text.includes('已触发 · 喝水')))
  assert.ok(texts.some(text => text.includes('只在 DSH Go 内显示')))
})

test('agendaView v2 degrades gracefully without schedule service or reminders', () => {
  const empty = agendaView({ snapshot: sampleSnapshot({ pending: [], reminders: [], history: [] }), tasks: { available: false, items: [] }, caps: V2_CAPS_EN })
  assert.equal(empty.v, 2)
  assert.equal(empty.title, 'Routine')
  const callouts = empty.children.filter(child => child.type === 'callout')
  assert.equal(callouts.length, 1)
  assert.match(callouts[0].text, /no built-in schedule service/)
  const row = empty.children.find(child => child.type === 'row')
  assert.deepEqual(row.children.map(metric => metric.value), ['0', '0', '—'])
  assert.ok(empty.children.some(child => child.type === 'text' && child.text.includes('/remind')))
  assert.ok(empty.children.some(child => child.type === 'text' && child.text.includes('No reminders yet')))
  assert.ok(empty.children.some(child => child.type === 'form'))
  assert.equal(empty.children.some(child => child.type === 'list'), false)
})

test('agendaView falls back to v1 components without a form on older apps', () => {
  const view = agendaView({ snapshot: sampleSnapshot(), tasks: SAMPLE_TASKS, caps: V1_CAPS_ZH })
  assert.equal(view.v, undefined)
  const types = new Set()
  walk(view, node => { if (typeof node.type === 'string') types.add(node.type) })
  for (const forbidden of ['form', 'textField', 'time', 'segmented']) assert.equal(types.has(forbidden), false)
  assert.equal(types.has('stack'), true)
  assert.ok(view.children.some(child => child.type === 'text' && child.text.includes('/remind')))
  assert.ok(view.children.some(child => child.type === 'list'))
})

test('push and push-failure lines reflect the snapshot', () => {
  const enabled = agendaView({ snapshot: sampleSnapshot({ push: { enabled: true, provider: 'ntfy', reason: '' } }), tasks: SAMPLE_TASKS, caps: V2_CAPS_ZH })
  assert.ok(enabled.children.some(child => child.type === 'text' && child.text.includes('推送到 ntfy')))
  const failed = agendaView({
    snapshot: sampleSnapshot({ push: { enabled: true, provider: 'ntfy', reason: '' }, lastPush: { at: NOW, ok: false, reason: 'HTTP 503', text: '喝水' } }),
    tasks: SAMPLE_TASKS,
    caps: V2_CAPS_ZH,
  })
  assert.ok(failed.children.some(child => child.type === 'text' && child.text.includes('上次推送失败：HTTP 503')))
  const invalid = agendaView({ snapshot: sampleSnapshot({ push: { enabled: false, provider: 'ntfy', reason: 'pushUrl 必须是 http(s) 地址' } }), tasks: SAMPLE_TASKS, caps: V2_CAPS_ZH })
  assert.ok(invalid.children.some(child => child.type === 'text' && child.text.includes('推送通道未生效')))
})

test('templates insert a schedule_create request and fit the insert effect limit', () => {
  for (const template of TEMPLATES) {
    for (const locale of ['zh-CN', 'en-US']) {
      const prompt = templatePrompt(template.key, locale)
      assert.equal(typeof prompt, 'string')
      assert.match(prompt, /schedule_create/)
      assert.ok(prompt.length > 40 && prompt.length < 2000)
    }
  }
  assert.equal(templatePrompt('missing', 'zh-CN'), undefined)
  assert.deepEqual(defaultForm(), { text: '', time: '08:30', repeat: 'daily' })
  assert.match(words('en-US').title, /Routine/)
  assert.equal(words('zh-CN').title, '定时与提醒')
})

test('reminderCard stays small and toolCard never throws', () => {
  const value = {
    ok: true,
    message: '共 2 个进行中的轻提醒。',
    items: [
      { id: 'r-1', text: '喝水', time: '08:30', repeat: 'daily', status: 'active', nextAt: '2026-12-24 08:30' },
      { id: 'r-2', text: '吃药', time: '22:00', repeat: 'once', status: 'done', nextAt: '' },
    ],
  }
  const card = reminderCard(value)
  assert.equal(card.type, 'stack')
  assert.equal(card.title, '定时提醒 · 2 个')
  assert.equal(card.children[1].items.length, 2)
  assert.equal(card.children[1].items[0].subtitle, '下次 2026-12-24 08:30')
  assert.equal(card.children[1].items[1].subtitle, '已完成')

  const wrapped = toolCard((_args, result) => reminderCard(result))({}, value)
  assert.deepEqual(wrapped['dsh-go/view'], card)
  assert.ok(Buffer.byteLength(JSON.stringify(wrapped), 'utf8') < 8 * 1024)
  assert.deepEqual(toolCard(() => { throw new Error('boom') })({}, value), {})
  assert.deepEqual(toolCard(() => undefined)({}, value), {})
  assert.deepEqual(toolCard(() => ({ text: 'x'.repeat(9000) }))({}, value), {})
  assert.equal(reminderCard({ ok: false, message: '出错了', items: [] }).title, '定时提醒')
})
