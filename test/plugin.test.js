import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../lib/index.js'

const V1_COMPONENTS = ['stack', 'row', 'text', 'callout', 'steps', 'compare', 'metric', 'chart', 'progress', 'list', 'keyValue', 'table', 'actions', 'image', 'options', 'confirm']
const CAPS_ZH = { locale: 'zh-CN', components: [...V1_COMPONENTS, 'form', 'textField', 'time', 'segmented'] }

function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

function createFakeCtx(options = {}) {
  const tools = []
  const commands = []
  const logs = []
  const listeners = new Map()
  const effects = []
  const bridge = { strips: new Map(), panels: new Map(), refreshCalls: [] }
  const dshGo = {
    strip(id, dataFn) { bridge.strips.set(id, dataFn); return () => bridge.strips.delete(id) },
    panel(id, def) { bridge.panels.set(id, def); return () => bridge.panels.delete(id) },
    refresh(id) { bridge.refreshCalls.push(id) },
  }
  const services = {
    tools: { register(definition) { tools.push(definition); return () => {} } },
    commands: { register(definition) { commands.push(definition); return () => {} } },
  }
  const ctx = {
    ...services,
    logger: {
      info: message => logs.push(['info', message]),
      warn: message => logs.push(['warn', message]),
      error: message => logs.push(['error', message]),
    },
    get(name) {
      if (name === 'schedule') return options.schedule
      return undefined
    },
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : Object.keys(deps)
      const available = { dshGo, ...services }
      if (names.every(name => name in available)) callback({ ...ctx, ...available })
      return () => {}
    },
    on(name, listener) {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return () => set.delete(listener)
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') effects.push(disposer)
      return disposer
    },
  }
  return {
    ctx, tools, commands, logs, listeners, bridge, effects,
    emit(name, ...args) { for (const listener of listeners.get(name) ?? []) listener(...args) },
    dispose() {
      for (const disposer of effects.splice(0)) disposer()
    },
  }
}

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-go-routine-plugin-'))
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  return {
    dir,
    restore() {
      if (saved === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = saved
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

function setup(config = {}, options = {}) {
  const home = makeHome()
  const fake = createFakeCtx(options)
  plugin.apply(fake.ctx, plugin.Config(config))
  return { home, fake, restore() { fake.dispose(); home.restore() } }
}

function assertToolResult(value) {
  assert.equal(typeof value.ok, 'boolean')
  assert.equal(typeof value.message, 'string')
  assert.ok(Array.isArray(value.items))
  for (const item of value.items) {
    assert.equal(typeof item.id, 'string')
    assert.equal(typeof item.text, 'string')
    assert.equal(typeof item.time, 'string')
    assert.ok(['daily', 'weekday', 'once'].includes(item.repeat))
    assert.ok(['active', 'done'].includes(item.status))
    assert.equal(typeof item.nextAt, 'string')
  }
}

test('plugin exports, Config defaults and resolveConfig', () => {
  assert.equal(plugin.name, 'dsh-go-routine')
  assert.deepEqual(plugin.inject, ['tools'])
  assert.equal(plugin.VERSION, '0.1.0')
  assert.equal(typeof plugin.Config, 'function')
  assert.equal(typeof plugin.apply, 'function')
  assert.equal('default' in plugin, false)
  assert.deepEqual(plugin.Config({}), plugin.DEFAULT_CONFIG)
  assert.equal(plugin.DEFAULT_CONFIG.pushProvider, 'off')
  assert.equal(plugin.DEFAULT_CONFIG.pushUrl, '')
  assert.equal(plugin.Config({ pushProvider: 'ntfy', pushUrl: 'https://ntfy.sh/demo' }).pushProvider, 'ntfy')
  assert.equal(plugin.Config({ pushProvider: 'ntfy', pushUrl: 'https://ntfy.sh/demo' }).pushUrl, 'https://ntfy.sh/demo')
  assert.throws(() => plugin.Config({ pushProvider: 'smtp' }))
  assert.equal(plugin.resolveConfig({ pushProvider: 'smtp', pushUrl: '  https://x.test  ' }).pushProvider, 'off')
  assert.equal(plugin.resolveConfig({ pushProvider: 'smtp', pushUrl: '  https://x.test  ' }).pushUrl, 'https://x.test')
})

test('apply wires the tool, command, strip and panel; files stay under DSH_HOME', () => {
  const fx = setup()
  try {
    assert.deepEqual(fx.fake.tools.map(tool => tool.name), ['routine_reminder'])
    assert.deepEqual(fx.fake.commands.map(command => command.name), ['remind'])
    assert.deepEqual([...fx.fake.bridge.strips.keys()], ['next'])
    assert.deepEqual([...fx.fake.bridge.panels.keys()], ['agenda'])
    assert.equal(fx.fake.effects.length, 1)
    assert.match(fx.fake.logs[0][1], /\[dsh-go-routine\] loaded/)
    assert.match(fx.fake.logs[0][1], /push=off/)
    assert.equal(fx.fake.listeners.get('schedule/changed')?.size, 1)
    assert.ok(fx.fake.logs[0][1].includes(path.join(fx.home.dir, 'dsh-go-routine')), 'data dir resolved from DSH_HOME')
    fx.fake.tools[0].execute({ action: 'add', text: '喝水', time: '08:30', repeat: 'daily' })
    assert.equal(fs.existsSync(path.join(fx.home.dir, 'dsh-go-routine', 'reminders.json')), true)
  } finally {
    fx.restore()
  }
})

test('tool: add, list, remove, done failure and help produce schema-shaped results', () => {
  const fx = setup()
  try {
    const tool = fx.fake.tools[0]
    assert.equal(typeof tool.description, 'string')
    assert.deepEqual(tool.parameters.required, ['action'])
    assert.deepEqual(tool.parameters.properties.action.enum, ['add', 'list', 'remove', 'done', 'help'])

    const help = tool.execute({ action: 'help' })
    assertToolResult(help)
    assert.equal(help.ok, true)
    assert.match(help.message, /action=add/)
    assert.deepEqual(tool.execute({ action: 'help' }).items, [])

    const bad = tool.execute({ action: 'add', text: '喝水', time: '25:99' })
    assertToolResult(bad)
    assert.equal(bad.ok, false)
    assert.match(bad.message, /HH:mm/)
    assert.equal(tool.execute({ action: 'add', text: '', time: '08:30' }).ok, false)
    assert.equal(tool.execute({ action: 'add', text: '喝水', time: '08:30', repeat: 'weekly' }).ok, false)
    assert.equal(tool.execute({ action: 'bogus' }).ok, false)

    const added = tool.execute({ action: 'add', text: '喝水', time: '8:30', repeat: 'daily' })
    assertToolResult(added)
    assert.equal(added.ok, true)
    assert.match(added.message, /已添加提醒：08:30 每天 喝水/)
    assert.equal(added.items.length, 1)
    assert.equal(added.items[0].text, '喝水')
    assert.equal(added.items[0].repeat, 'daily')
    assert.equal(added.items[0].status, 'active')
    assert.match(added.items[0].nextAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)

    const second = tool.execute({ action: 'add', text: '吃药', time: '22:00', repeat: 'once' })
    assert.equal(second.ok, true)
    assert.equal(second.items.length, 2, 'default repeat is daily when omitted')
    const third = tool.execute({ action: 'add', text: '站会', time: '09:00' })
    assert.equal(third.items.find(item => item.text === '站会').repeat, 'daily')

    const listed = tool.execute({ action: 'list' })
    assert.equal(listed.items.length, 3)
    const rendered = tool.output.render({}, listed)
    assert.equal(rendered[0].type, 'text')
    assert.match(rendered[0].text, /共 3 个进行中的轻提醒/)
    assert.match(rendered[0].text, /- \[[0-9a-f]{8}\] 08:30 每天 喝水（下次 /)

    const meta = tool.output.presentationMeta({}, listed)
    const view = meta['dsh-go/view']
    assert.equal(view.type, 'stack')
    assert.equal(view.title, '定时提醒 · 3 个')
    assert.ok(Buffer.byteLength(JSON.stringify(meta), 'utf8') < 8 * 1024)

    const doneNothing = tool.execute({ action: 'done', id: 'all' })
    assert.equal(doneNothing.ok, true)
    assert.match(doneNothing.message, /当前没有到点待确认/)
    const doneMissing = tool.execute({ action: 'done', id: 'nope' })
    assert.equal(doneMissing.ok, false)

    const id = listed.items.find(item => item.text === '喝水').id
    const removed = tool.execute({ action: 'remove', id: id.slice(0, 8) })
    assertToolResult(removed)
    assert.equal(removed.ok, true)
    assert.match(removed.message, /已删除提醒：08:30 喝水/)
    assert.equal(removed.items.length, 2)
    assert.equal(tool.execute({ action: 'remove', id: 'nope' }).ok, false)
  } finally {
    fx.restore()
  }
})

test('/remind command adds, lists, deletes and explains usage', () => {
  const fx = setup()
  try {
    const handler = fx.fake.commands[0].handler
    const run = rawInput => handler({ rawInput, agent: null, signal: undefined })

    assert.match(run('').text, /还没有轻提醒/)
    assert.equal(run('help').kind, 'success')
    assert.match(run('help').text, /用法: \/remind/)

    const daily = run('每天 08:30 喝水')
    assert.equal(daily.kind, 'success')
    assert.match(daily.text, /已添加提醒：08:30 每天 喝水/)
    assert.equal(run('工作日 09:00 准备站会').kind, 'success')
    assert.equal(run('一次 22:00 吃药').kind, 'success')
    assert.equal(run('每天 08:30').kind, 'error')
    assert.equal(run('每周 08:30 喝水').kind, 'error')
    assert.equal(run('每天 25:00 喝水').kind, 'error')

    const listed = run('list')
    assert.match(listed.text, /进行中的轻提醒 \(3\):/)
    assert.match(listed.text, /08:30 每天 喝水 · 下次 /)
    const id = /- \[([0-9a-f]{8})\] 08:30 每天 喝水/.exec(listed.text)?.[1]
    assert.equal(typeof id, 'string')

    assert.equal(run('done').kind, 'error')
    assert.equal(run('done all').kind, 'success')
    assert.equal(run('done nope').kind, 'error')
    assert.equal(run('del').kind, 'error')
    assert.equal(run('del nope').kind, 'error')
    const removed = run(`del ${id}`)
    assert.equal(removed.kind, 'success')
    assert.match(removed.text, /已删除提醒：08:30 喝水/)
    assert.match(run('list').text, /进行中的轻提醒 \(2\):/)
  } finally {
    fx.restore()
  }
})

test('panel: view, form data, add/remove/template actions and strip refresh', async () => {
  const fx = setup()
  try {
    const panel = fx.fake.bridge.panels.get('agenda')
    const stripDataFn = fx.fake.bridge.strips.get('next')

    const emissions = []
    const stop = stripDataFn({}, data => emissions.push(data), CAPS_ZH)
    assert.equal(typeof stop, 'function')
    assert.deepEqual(emissions[0], { text: '定时提醒 · 未设置', icon: 'alarm' })

    const initialView = panel.view({}, CAPS_ZH)
    assert.equal(initialView.v, 2)
    assert.ok(initialView.children.some(child => child.type === 'form'))

    const formEmissions = []
    const cancel = panel.data({}, data => formEmissions.push(data), CAPS_ZH)
    assert.deepEqual(formEmissions, [{ form: { text: '', time: '08:30', repeat: 'daily' } }])
    assert.equal(typeof cancel, 'function')

    // Add through the form submit handler with the exact shape the app sends.
    const effects = panel.actions.add({}, { locale: 'zh-CN', action: 'add', value: { values: { 'data.form.text': ' 喝水 ', 'data.form.time': '08:30', 'data.form.repeat': 'daily' } } })
    assert.ok(Array.isArray(effects))
    assert.deepEqual(effects[0], { type: 'patch', data: { form: { text: '', time: '08:30', repeat: 'daily' } } })
    assert.deepEqual(effects[1], { type: 'refresh', id: 'agenda' })
    assert.equal(effects[2].type, 'toast')
    assert.ok(fx.fake.bridge.refreshCalls.includes('agenda'))
    assert.ok(emissions.length >= 2, 'strip is re-emitted after adding')
    assert.match(emissions[emissions.length - 1].text, /08:30 喝水$/)

    // Host-side validation still rejects bad input.
    assert.throws(() => panel.actions.add({}, { locale: 'zh-CN', value: { values: { 'data.form.text': '喝水', 'data.form.time': '25:00', 'data.form.repeat': 'daily' } } }), /HH:mm/)

    const viewWithReminder = panel.view({}, CAPS_ZH)
    const options = viewWithReminder.children.find(child => child.type === 'options')
    assert.equal(options.options.length, 1)
    const reminderId = options.options[0].value

    const template = panel.actions.template({}, { locale: 'zh-CN', value: { key: 'morning' } })
    assert.match(template.insert, /schedule_create/)
    assert.match(template.insert, /每日早报/)
    assert.equal(panel.actions.template({}, { locale: 'zh-CN', value: { key: 'nope' } }), undefined)

    const removed = panel.actions.remove({}, { locale: 'zh-CN', value: { value: reminderId } })
    assert.equal(removed.toast, '已删除提醒')
    assert.equal(panel.view({}, CAPS_ZH).children.some(child => child.type === 'options'), false)
    assert.throws(() => panel.actions.remove({}, { locale: 'zh-CN', value: { value: 'missing' } }), /未找到提醒/)

    const acked = panel.actions.ackAll({}, { locale: 'en-US' })
    assert.equal(acked.toast, 'Acknowledged')

    stop()
    const countBefore = emissions.length
    panel.actions.add({}, { locale: 'zh-CN', value: { values: { 'data.form.text': '站会', 'data.form.time': '09:00', 'data.form.repeat': 'weekday' } } })
    assert.equal(emissions.length, countBefore, 'no strip emissions after unsubscribe')
  } finally {
    fx.restore()
  }
})

test('built-in schedule service: tasks appear in the panel and run now calls schedule.run', async () => {
  const nextAt = new Date(Date.now() + 3 * 3600 * 1000)
  const schedule = {
    listCalls: 0,
    runs: [],
    async list() {
      schedule.listCalls += 1
      return {
        items: [
          { id: 't-1', title: '每日早报', status: 'active', scheduledAt: nextAt.toISOString() },
          { id: 't-2', title: '已结束任务', status: 'ended', scheduledAt: nextAt.toISOString() },
        ],
        total: 2, shown: 2, limit: 8, offset: 0,
      }
    },
    async run(request) {
      schedule.runs.push(request.id)
      return { id: request.id, status: 'active' }
    },
  }
  const fx = setup({}, { schedule })
  try {
    await flush()
    const panel = fx.fake.bridge.panels.get('agenda')
    const view = panel.view({}, CAPS_ZH)
    const taskList = view.children.filter(child => child.type === 'list')[0]
    assert.equal(taskList.items.length, 2)
    assert.equal(taskList.items[0].title, '每日早报')
    assert.deepEqual(taskList.items[0].action, { id: 'runTask', args: { id: 't-1' } })
    assert.equal(taskList.items[1].action, undefined)

    const strip = fx.fake.bridge.strips.get('next')
    const emissions = []
    strip({}, data => emissions.push(data), CAPS_ZH)
    assert.match(emissions[0].text, /^定时 \d{2}:\d{2} 每日早报$/)

    const toast = panel.actions.runTask({}, { locale: 'zh-CN', value: { id: 't-1' } })
    assert.equal(toast.toast, '已触发运行')
    assert.deepEqual(schedule.runs, ['t-1'])
    await flush()
    assert.ok(schedule.listCalls >= 2, 'task list refreshes after run')

    const callsBefore = schedule.listCalls
    fx.fake.emit('schedule/changed', {})
    await flush()
    assert.equal(schedule.listCalls, callsBefore + 1)

    assert.throws(() => panel.actions.runTask({}, { locale: 'zh-CN', value: { id: '' } }), /触发失败/)
  } finally {
    fx.restore()
  }
})

test('schedule service failures fall back to the light-reminder-only view', async () => {
  const fx = setup({}, { schedule: { async list() { throw new Error('schedule offline') } } })
  try {
    await flush()
    const view = fx.fake.bridge.panels.get('agenda').view({}, CAPS_ZH)
    assert.ok(view.children.some(child => child.type === 'callout' && child.text.includes('没有内置自动化任务服务')))
    assert.ok(fx.fake.logs.some(([level, message]) => level === 'warn' && /schedule list failed: schedule offline/.test(message)))
    const panel = fx.fake.bridge.panels.get('agenda')
    assert.throws(() => panel.actions.runTask({}, { locale: 'zh-CN', value: { id: 't-1' } }), /触发失败/)
  } finally {
    fx.restore()
  }
})

test('push configuration is reported in logs and the panel footer', () => {
  const enabled = setup({ pushProvider: 'ntfy', pushUrl: 'https://ntfy.sh/demo' })
  try {
    assert.match(enabled.fake.logs[0][1], /push=ntfy/)
    const view = enabled.fake.bridge.panels.get('agenda').view({}, CAPS_ZH)
    assert.ok(view.children.some(child => child.type === 'text' && child.text.includes('到点同时推送到 ntfy')))
  } finally {
    enabled.restore()
  }
  const invalid = setup({ pushProvider: 'ntfy', pushUrl: 'ftp://bad' })
  try {
    assert.match(invalid.fake.logs[0][1], /push=off \(pushUrl 必须是 http\(s\) 地址\)/)
    const view = invalid.fake.bridge.panels.get('agenda').view({}, CAPS_ZH)
    assert.ok(view.children.some(child => child.type === 'text' && child.text.includes('推送通道未生效')))
  } finally {
    invalid.restore()
  }
})
