/**
 * Native view builders for dsh-go-routine: the status strip, the "agenda"
 * panel (v2 with a form on current apps, v1 fallback without one) and the
 * tool card. Pure functions of runtime snapshots, the cached built-in task
 * list and `caps`.
 *
 * No I/O, no timers: everything here is deterministic and unit-testable.
 * @module dsh-go-routine/view
 */
import { clipChars, formatWhen } from './schedule.js'

const TEMPLATES = Object.freeze([
  {
    key: 'morning',
    label: { zh: '每日早报', en: 'Morning' },
    prompt: {
      zh: '请调用 schedule_create 创建一个定时任务：标题「每日早报」，指令「用三条要点总结我昨天未完成的事项和今天最重要的三件事，控制在 150 字以内。」，rrule 使用 RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=30（DTSTART 取本机时区的下一个 08:30），target 用 this_session。创建前先把规则和投递目标告诉我确认。',
      en: 'Create a scheduled task with schedule_create: title "Morning brief", prompt "Summarize in three bullets what I left unfinished yesterday and the three most important things for today, within 150 words.", rrule RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=30 with DTSTART at the next 08:30 in the host time zone, target this_session. Confirm the rule and destination with me before creating.',
    },
  },
  {
    key: 'standup',
    label: { zh: '工作日站会', en: 'Standup' },
    prompt: {
      zh: '请调用 schedule_create 创建一个定时任务：标题「工作日站会提醒」，指令「提醒我准备今天的站会：列出昨天完成、今天计划和当前阻塞项，各一条。」，rrule 使用 RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0（DTSTART 取本机时区的下一个工作日 09:00），target 用 this_session。创建前先把规则和投递目标告诉我确认。',
      en: 'Create a scheduled task with schedule_create: title "Weekday standup", prompt "Help me prepare today\'s standup: one line each for what I finished yesterday, what I plan today, and current blockers.", rrule RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0 with DTSTART at the next weekday 09:00 in the host time zone, target this_session. Confirm the rule and destination with me before creating.',
    },
  },
  {
    key: 'weekly',
    label: { zh: '每周复盘', en: 'Weekly' },
    prompt: {
      zh: '请调用 schedule_create 创建一个定时任务：标题「每周复盘」，指令「回顾本周完成与未完成的事项，给出下周三个优先事项，控制在 200 字以内。」，rrule 使用 RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=20;BYMINUTE=0（DTSTART 取本机时区的下一个周日 20:00），target 用 this_session。创建前先把规则和投递目标告诉我确认。',
      en: 'Create a scheduled task with schedule_create: title "Weekly review", prompt "Review what I finished and left open this week, then give me three priorities for next week, within 200 words.", rrule RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=20;BYMINUTE=0 with DTSTART at the next Sunday 20:00 in the host time zone, target this_session. Confirm the rule and destination with me before creating.',
    },
  },
  {
    key: 'study',
    label: { zh: '学习打卡', en: 'Study' },
    prompt: {
      zh: '请调用 schedule_create 创建一个定时任务：标题「学习打卡」，指令「用我最近学习的内容出一道小题考我，等我回答后指出对错和原因。」，rrule 使用 RRULE:FREQ=DAILY;BYHOUR=20;BYMINUTE=30（DTSTART 取本机时区的下一个 20:30），target 用 this_session。创建前先把规则和投递目标告诉我确认。',
      en: 'Create a scheduled task with schedule_create: title "Study check-in", prompt "Quiz me with one short question on what I have been studying lately, then check my answer and explain.", rrule RRULE:FREQ=DAILY;BYHOUR=20;BYMINUTE=30 with DTSTART at the next 20:30 in the host time zone, target this_session. Confirm the rule and destination with me before creating.',
    },
  },
])

const WORDS = {
  zh: {
    title: '定时与提醒',
    stripDue: text => `到点: ${clipChars(text, 18)}`,
    stripNext: (clock, text) => `${clock} ${clipChars(text, 14)}`,
    stripTask: (clock, title) => `定时 ${clock} ${clipChars(title, 10)}`,
    stripEmpty: '定时提醒 · 未设置',
    duePrefix: '到点：',
    dueMore: n => `另有 ${n} 条到点提醒待确认`,
    ackAll: '知道了',
    metricReminders: '进行中提醒',
    metricPending: '到点待确认',
    metricTasks: '内置定时任务',
    remindersTitle: '轻提醒（到点不调用模型）',
    noReminders: '还没有轻提醒。用下面的表单，或在输入框发送 /remind 每天 08:30 喝水 添加。',
    removeHint: '点选一条即可删除：',
    formText: '提醒内容',
    formTextPlaceholder: '喝水 / 吃药 / 站会',
    formTime: '时间',
    formRepeat: '重复',
    addSubmit: '添加提醒',
    repeatDaily: '每天',
    repeatWeekday: '工作日',
    repeatOnce: '仅一次',
    nextLabel: when => `下次 ${when}`,
    tasksTitle: '内置自动化任务（到点向会话发送指令，由 DSH Go 的通知提醒）',
    noScheduleService: '当前主机没有内置自动化任务服务，这里只显示轻提醒。',
    noTasks: '还没有自动化任务，可以用下面的模板快速创建一个。',
    taskRunHint: '点按立即运行',
    taskPaused: '已暂停',
    taskEnded: '已结束',
    templatesTitle: '快捷创建自动化任务（填入输入框，发送后由内置 schedule_create 创建并弹出授权确认）',
    historyTitle: '最近记录',
    historyFired: '已触发',
    historyMissed: '错过未响',
    pushOff: '提醒到点只在 DSH Go 内显示（状态条 / 面板）。在插件配置里设置推送通道可同时发到手机通知栏。',
    pushOn: provider => `到点同时推送到 ${provider}；发送结果见最近记录下方。`,
    pushInvalid: reason => `推送通道未生效：${reason}`,
    pushFailed: reason => `上次推送失败：${reason || '未知原因'}`,
    added: '已添加提醒',
    acked: '已确认',
    removed: '已删除提醒',
    runNow: '已触发运行',
    runFailed: '触发失败，请稍后再试',
    v1FormHint: '更新 App 后可用原生表单；现在可在输入框发送 /remind 每天 08:30 喝水 添加。',
    cardTitle: n => `定时提醒 · ${n} 个`,
    cardDone: '已完成',
    toolNext: when => `下次 ${when}`,
  },
  en: {
    title: 'Routine',
    stripDue: text => `Due: ${clipChars(text, 18)}`,
    stripNext: (clock, text) => `${clock} ${clipChars(text, 14)}`,
    stripTask: (clock, title) => `Task ${clock} ${clipChars(title, 10)}`,
    stripEmpty: 'Routine · none',
    duePrefix: 'Due: ',
    dueMore: n => `${n} more due reminders waiting`,
    ackAll: 'Got it',
    metricReminders: 'Active reminders',
    metricPending: 'Due now',
    metricTasks: 'Scheduled tasks',
    remindersTitle: 'Light reminders (no model call when they fire)',
    noReminders: 'No reminders yet. Use the form below, or send /remind 每天 08:30 喝水 in the composer.',
    removeHint: 'Tap one to delete it:',
    formText: 'Reminder',
    formTextPlaceholder: 'water / medicine / standup',
    formTime: 'Time',
    formRepeat: 'Repeat',
    addSubmit: 'Add reminder',
    repeatDaily: 'Daily',
    repeatWeekday: 'Weekdays',
    repeatOnce: 'Once',
    nextLabel: when => `next ${when}`,
    tasksTitle: 'Built-in scheduled tasks (send an instruction to a chat; DSH Go notifies you)',
    noScheduleService: 'This host has no built-in schedule service; only light reminders are shown here.',
    noTasks: 'No scheduled tasks yet. Use a template below to create one quickly.',
    taskRunHint: 'tap to run now',
    taskPaused: 'paused',
    taskEnded: 'ended',
    templatesTitle: 'Quick scheduled tasks (inserted into the composer; the model calls schedule_create and the app asks you to authorize)',
    historyTitle: 'Recent',
    historyFired: 'fired',
    historyMissed: 'missed',
    pushOff: 'Reminders appear inside DSH Go only (strip / panel). Set a push channel in the plugin config to also deliver them to the phone notification bar.',
    pushOn: provider => `Also delivered through ${provider}; delivery result is shown under Recent.`,
    pushInvalid: reason => `Push channel inactive: ${reason}`,
    pushFailed: reason => `Last push failed: ${reason || 'unknown'}`,
    added: 'Reminder added',
    acked: 'Acknowledged',
    removed: 'Reminder deleted',
    runNow: 'Run triggered',
    runFailed: 'Could not trigger the task. Try again later.',
    v1FormHint: 'Update the app to use the native form; for now send /remind 每天 08:30 喝水 in the composer.',
    cardTitle: n => `Routine · ${n}`,
    cardDone: 'done',
    toolNext: when => `next ${when}`,
  },
}

/** zh unless the app locale says otherwise. */
export function words(locale) {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? WORDS.en : WORDS.zh
}

/** Template prompt for `insert`, or undefined for an unknown key. */
export function templatePrompt(key, locale) {
  const template = TEMPLATES.find(item => item.key === key)
  if (template === undefined) return undefined
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? template.prompt.en : template.prompt.zh
}

/** Whether the app can draw the v2 form (form + textField + time + segmented). */
export function supportsV2(caps) {
  const components = Array.isArray(caps?.components) ? caps.components : null
  if (components === null) return false
  return ['form', 'textField', 'time', 'segmented'].every(name => components.includes(name))
}

/** Initial data model for the panel's v2 form fields. */
export function defaultForm() {
  return { text: '', time: '08:30', repeat: 'daily' }
}

function repeatLabel(w, repeat) {
  if (repeat === 'weekday') return w.repeatWeekday
  if (repeat === 'once') return w.repeatOnce
  return w.repeatDaily
}

function nextTimeOfTask(task) {
  if (typeof task?.scheduledAt !== 'string' || task.scheduledAt === '') return null
  const ms = Date.parse(task.scheduledAt)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Status-strip data (≤ 24 characters). Priority: pending fired reminder →
 * earliest active reminder or built-in task → empty hint.
 * @param {object} snapshot runtime.snapshot()
 * @param {{available: boolean, items: Array}} tasks cached built-in tasks
 * @param {string} [locale]
 */
export function stripData(snapshot, tasks, locale) {
  const w = words(locale)
  const pending = Array.isArray(snapshot?.pending) ? snapshot.pending[0] : undefined
  if (pending !== undefined) return { text: w.stripDue(pending.text), icon: 'alarm' }
  const reminders = Array.isArray(snapshot?.reminders) ? snapshot.reminders : []
  const nextReminder = reminders.length > 0 && Number.isFinite(reminders[0].nextAt)
    ? { at: reminders[0].nextAt, kind: 'reminder', reminder: reminders[0] }
    : null
  let nextTask = null
  if (tasks?.available === true && Array.isArray(tasks.items)) {
    for (const task of tasks.items) {
      if (task.status !== 'active') continue
      const at = nextTimeOfTask(task)
      if (at === null) continue
      if (nextTask === null || at < nextTask.at) nextTask = { at, kind: 'task', task }
    }
  }
  if (nextReminder !== null && (nextTask === null || nextReminder.at <= nextTask.at)) {
    return { text: w.stripNext(clockOf(nextReminder.at), nextReminder.reminder.text), icon: 'alarm' }
  }
  if (nextTask !== null) return { text: w.stripTask(clockOf(nextTask.at), nextTask.task.title), icon: 'alarm' }
  return { text: w.stripEmpty, icon: 'alarm' }
}

function clockOf(ms) {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * Build the "agenda" panel view.
 * @param {{ snapshot: object, tasks: {available: boolean, items: Array}, caps?: object }} input
 */
export function agendaView(input) {
  const snapshot = input.snapshot
  const tasks = input.tasks ?? { available: false, items: [] }
  const caps = input.caps
  const locale = caps?.locale
  const w = words(locale)
  const v2 = supportsV2(caps)
  const nowMs = Number.isFinite(snapshot?.now) ? snapshot.now : Date.now()
  const pending = Array.isArray(snapshot?.pending) ? snapshot.pending : []
  const reminders = Array.isArray(snapshot?.reminders) ? snapshot.reminders : []
  const history = Array.isArray(snapshot?.history) ? snapshot.history : []
  const taskItems = tasks.available === true && Array.isArray(tasks.items) ? tasks.items : []
  const children = []

  if (pending.length > 0) {
    const first = pending[0]
    const lines = [`${w.duePrefix}${clipChars(first.text, 80)}`]
    if (pending.length > 1) lines.push(w.dueMore(pending.length - 1))
    children.push({ type: 'callout', tone: 'warn', text: lines.join('\n') })
    children.push({ type: 'actions', items: [{ label: w.ackAll, action: 'ackAll', icon: 'check' }] })
  }

  children.push({
    type: 'row',
    children: [
      { type: 'metric', label: w.metricReminders, value: String(reminders.length) },
      { type: 'metric', label: w.metricPending, value: String(pending.length) },
      { type: 'metric', label: w.metricTasks, value: tasks.available === true ? String(taskItems.length) : '—' },
    ],
  })

  children.push({ type: 'text', text: w.remindersTitle })
  if (reminders.length === 0) {
    children.push({ type: 'text', text: w.noReminders, tone: 'muted' })
  } else {
    children.push({
      type: 'list',
      items: reminders.slice(0, 8).map(reminder => ({
        title: `${reminder.time} ${clipChars(reminder.text, 16)}`,
        subtitle: `${repeatLabel(w, reminder.repeat)} · ${w.nextLabel(formatWhen(reminder.nextAt, nowMs, locale))}`,
        icon: 'reminder',
      })),
    })
    children.push({ type: 'text', text: w.removeHint, tone: 'muted' })
    children.push({
      type: 'options',
      id: 'remove',
      options: reminders.slice(0, 8).map(reminder => ({
        label: `${clipChars(reminder.text, 12)} · ${repeatLabel(w, reminder.repeat)} ${reminder.time}`,
        value: reminder.id,
      })),
    })
  }

  if (v2) {
    children.push({
      type: 'form',
      submit: 'add',
      submitLabel: w.addSubmit,
      children: [
        { type: 'textField', label: w.formText, bind: 'data.form.text', placeholder: w.formTextPlaceholder, required: true, maxLength: 60 },
        { type: 'time', label: w.formTime, bind: 'data.form.time' },
        {
          type: 'segmented',
          label: w.formRepeat,
          bind: 'data.form.repeat',
          options: [
            { label: w.repeatDaily, value: 'daily' },
            { label: w.repeatWeekday, value: 'weekday' },
            { label: w.repeatOnce, value: 'once' },
          ],
        },
      ],
    })
  } else {
    children.push({ type: 'text', text: w.v1FormHint, tone: 'muted' })
  }

  children.push({ type: 'text', text: w.tasksTitle, tone: 'muted' })
  if (tasks.available !== true) {
    children.push({ type: 'callout', tone: 'info', text: w.noScheduleService })
  } else if (taskItems.length === 0) {
    children.push({ type: 'text', text: w.noTasks, tone: 'muted' })
  } else {
    children.push({
      type: 'list',
      items: taskItems.slice(0, 5).map(task => {
        const at = nextTimeOfTask(task)
        const active = task.status === 'active'
        const parts = []
        if (at !== null) parts.push(active ? w.nextLabel(formatWhen(at, nowMs, locale)) : formatWhen(at, nowMs, locale))
        if (task.status === 'paused') parts.push(w.taskPaused)
        if (task.status === 'ended') parts.push(w.taskEnded)
        if (active) parts.push(w.taskRunHint)
        const row = { title: clipChars(task.title || 'schedule', 24), subtitle: parts.join(' · '), icon: 'schedule' }
        if (active) row.action = { id: 'runTask', args: { id: task.id } }
        return row
      }),
    })
  }

  children.push({ type: 'text', text: w.templatesTitle, tone: 'muted' })
  children.push({
    type: 'actions',
    items: TEMPLATES.map(template => ({
      label: typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? template.label.en : template.label.zh,
      action: { id: 'template', args: { key: template.key } },
      icon: 'bolt',
    })),
  })

  if (history.length > 0) {
    const lines = history.slice(0, 4).map(entry => `${formatWhen(entry.at, nowMs, locale)} ${entry.kind === 'missed' ? w.historyMissed : w.historyFired} · ${clipChars(entry.text, 16)}`)
    if (snapshot?.lastPush && snapshot.lastPush.ok === false) lines.push(w.pushFailed(snapshot.lastPush.reason))
    children.push({ type: 'text', text: `${w.historyTitle}\n${lines.join('\n')}`, tone: 'muted' })
  }

  const push = snapshot?.push ?? { enabled: false, provider: 'off', reason: '' }
  const pushLine = push.enabled === true
    ? w.pushOn(push.provider)
    : (push.provider !== 'off' && typeof push.reason === 'string' && push.reason !== '' ? w.pushInvalid(push.reason) : w.pushOff)
  children.push({ type: 'text', text: pushLine, tone: 'muted' })

  const view = { type: 'stack', title: w.title, children }
  if (v2) view.v = 2
  return view
}

/**
 * Tool card view for the `routine_reminder` tool result.
 * Accepts the tool's output value: `{ ok, message, items: [{id,text,time,repeat,status,nextAt}] }`.
 */
export function reminderCard(value) {
  const w = WORDS.zh
  const items = Array.isArray(value?.items) ? value.items : []
  const children = [{ type: 'text', text: clipChars(value?.message ?? '', 120) }]
  if (items.length > 0) {
    children.push({
      type: 'list',
      items: items.slice(0, 10).map(item => {
        const subtitle = item.status === 'done' ? w.cardDone : (item.nextAt ? w.toolNext(item.nextAt) : '')
        const row = { title: `${item.time} ${clipChars(item.text, 16)}`, icon: 'reminder' }
        if (subtitle !== '') row.subtitle = subtitle
        return row
      }),
    })
  }
  return { type: 'stack', title: value?.ok === false ? '定时提醒' : w.cardTitle(items.length), children }
}

/** Wrap a view builder for `presentationMeta`: never throws, lossless JSON, ≤ maxBytes. */
export function toolCard(build, maxBytes = 8 * 1024) {
  return (args, value) => {
    try {
      const text = JSON.stringify(build(args, value))
      if (text === undefined || Buffer.byteLength(text, 'utf8') > maxBytes) return {}
      return { 'dsh-go/view': JSON.parse(text) }
    } catch {
      return {}
    }
  }
}

export { TEMPLATES }
