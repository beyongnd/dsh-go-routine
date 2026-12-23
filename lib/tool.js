/**
 * Model-facing `routine_reminder` tool.
 *
 * Lets the agent create and manage lightweight reminders that fire without a
 * model call: "每天 09:00 提醒我喝水" becomes a reminder here, while tasks that
 * need the model to act belong to the built-in `schedule_create` tool. The
 * tool is registered as a plain DSH tool definition (no build step, no
 * runtime dependency on `@deepseek-ai/dsh-tools`) and adds a native tool card
 * through `presentationMeta`.
 * @module dsh-go-routine/tool
 */
import { formatDateTime } from './schedule.js'
import { reminderCard, toolCard } from './view.js'

export const REMINDER_TOOL_NAME = 'routine_reminder'

const REPEAT_ZH = { daily: '每天', weekday: '工作日', once: '仅一次' }

const USAGE = '用法：action=add 需要 text（提醒内容）和 time（HH:mm，24 小时制），repeat 可选 daily（默认）/weekday/once；action=list 列出提醒；action=remove 或 done 需要 id（提醒 id 或唯一前缀，done 也可用 all）；action=help 查看说明。'

const ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'text', 'time', 'repeat', 'status', 'nextAt'],
  properties: {
    id: { type: 'string' },
    text: { type: 'string' },
    time: { type: 'string' },
    repeat: { type: 'string', enum: ['daily', 'weekday', 'once'] },
    status: { type: 'string', enum: ['active', 'done'] },
    nextAt: { type: 'string' },
  },
}

export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'message', 'items'],
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    items: { type: 'array', items: ITEM_SCHEMA },
  },
}

export const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['add', 'list', 'remove', 'done', 'help'], description: '要执行的操作。' },
    text: { type: 'string', description: '提醒内容，add 必填，1–60 字。' },
    time: { type: 'string', description: '24 小时制时间 HH:mm，add 必填，例如 08:30。' },
    repeat: { type: 'string', enum: ['daily', 'weekday', 'once'], description: '重复方式：daily 每天（默认）、weekday 工作日、once 仅一次。' },
    id: { type: 'string', description: '提醒 id 或唯一前缀；remove / done 使用，done 可传 all。' },
  },
}

const DESCRIPTION = [
  '管理本机 DSH 的轻提醒（到点只提醒、不调用模型、不消耗 token）：add 添加、list 列出、remove 删除、done 确认到点提醒、help 查看用法。',
  '何时使用：用户说「每天 09:00 提醒我喝水」「10 分钟后提醒我拿快递」这类只想被提醒、不需要你执行任务时。',
  '何时不要用：需要模型在到点执行任务（总结日报、巡检、出题等）时，改用内置的 schedule_create 定时任务工具；本工具的提醒到点只显示在状态条/面板，若用户配置了推送通道则同时推到手机通知栏。',
  '提醒时间按运行引擎的主机本地时区解释；引擎未运行或手机挂起时到点不会触发。',
].join('')

/**
 * @param {{ runtime: ReturnType<import('./runtime.js').createRuntime> }} deps
 */
export function createReminderTool(deps) {
  const runtime = deps.runtime

  function activeItems() {
    return runtime.snapshot().reminders.map(reminder => ({
      id: reminder.id,
      text: reminder.text,
      time: reminder.time,
      repeat: reminder.repeat,
      status: 'active',
      nextAt: Number.isFinite(reminder.nextAt) ? formatDateTime(reminder.nextAt) : '',
    }))
  }

  function result(ok, message) {
    return { ok, message, items: activeItems() }
  }

  return {
    name: REMINDER_TOOL_NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => {
        const lines = [value.message]
        for (const item of value.items) {
          const suffix = item.nextAt === '' ? '' : `（下次 ${item.nextAt}）`
          lines.push(`- [${item.id.slice(0, 8)}] ${item.time} ${REPEAT_ZH[item.repeat] ?? item.repeat} ${item.text}${suffix}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
      presentationMeta: toolCard((_args, value) => reminderCard(value)),
    },
    isConcurrencySafe: () => true,
    execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : ''
      if (action === 'add') {
        const added = runtime.add({
          text: input.text,
          time: input.time,
          repeat: typeof input.repeat === 'string' && input.repeat !== '' ? input.repeat : 'daily',
        })
        if (!added.ok) return result(false, added.message)
        const reminder = added.reminder
        const when = Number.isFinite(reminder.nextAt) ? formatDateTime(reminder.nextAt) : ''
        return result(true, `已添加提醒：${reminder.time} ${REPEAT_ZH[reminder.repeat]} ${reminder.text}${when === '' ? '' : `（下次 ${when}）`}`)
      }
      if (action === 'list') {
        const items = activeItems()
        return result(true, items.length === 0 ? '还没有进行中的轻提醒。' : `共 ${items.length} 个进行中的轻提醒。`)
      }
      if (action === 'remove') {
        const id = typeof input.id === 'string' ? input.id : ''
        const removed = runtime.removeByKey(id)
        if (!removed.ok) return result(false, removed.error)
        return result(true, `已删除提醒：${removed.reminder.time} ${removed.reminder.text}`)
      }
      if (action === 'done') {
        const id = typeof input.id === 'string' ? input.id.trim() : ''
        if (id === 'all') {
          const count = runtime.ackAll()
          return result(true, count === 0 ? '当前没有到点待确认的提醒。' : `已确认 ${count} 条到点提醒。`)
        }
        const acked = runtime.ackByKey(id)
        if (!acked.ok) return result(false, `${acked.error}；到点提醒可用 list 里的 id 或 all 确认。`)
        return result(true, `已确认到点提醒：${acked.reminder.text}`)
      }
      if (action === 'help' || action === '') return result(true, USAGE)
      return result(false, `未知 action：${action}。${USAGE}`)
    },
  }
}
