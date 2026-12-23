/**
 * `/remind` slash command — the native-for-free entry point that works on
 * every host (local engine, SSH, relay) and on older apps without v2 views.
 *
 *   /remind                           list by default
 *   /remind list
 *   /remind 每天 08:30 喝水
 *   /remind 工作日 09:00 准备站会
 *   /remind 一次 22:00 吃药
 *   /remind done <id 前缀 | all>
 *   /remind del <id 前缀>
 * @module dsh-go-routine/command
 */
import { formatDateTime } from './schedule.js'

export const COMMAND_NAME = 'remind'
const USAGE = '用法: /remind [list | 每天 HH:mm 内容 | 工作日 HH:mm 内容 | 一次 HH:mm 内容 | done <id|all> | del <id>]'

const REPEAT_WORDS = new Map([
  ['每天', 'daily'], ['daily', 'daily'],
  ['工作日', 'weekday'], ['weekday', 'weekday'],
  ['一次', 'once'], ['仅一次', 'once'], ['once', 'once'],
])

const REPEAT_ZH = { daily: '每天', weekday: '工作日', once: '仅一次' }

function formatList(runtime) {
  const snapshot = runtime.snapshot()
  const lines = []
  if (snapshot.pending.length > 0) {
    lines.push(`到点待确认 (${snapshot.pending.length}):`)
    for (const item of snapshot.pending) lines.push(`- ${item.text}（到点 ${formatDateTime(item.firedAt)}）`)
  }
  if (snapshot.reminders.length === 0) {
    if (lines.length === 0) return '还没有轻提醒。发送 /remind 每天 08:30 喝水 即可添加。'
    lines.push('', '没有进行中的提醒。')
    return lines.join('\n')
  }
  lines.push(`进行中的轻提醒 (${snapshot.reminders.length}):`)
  for (const reminder of snapshot.reminders) {
    const next = Number.isFinite(reminder.nextAt) ? formatDateTime(reminder.nextAt) : '—'
    lines.push(`- [${reminder.id.slice(0, 8)}] ${reminder.time} ${REPEAT_ZH[reminder.repeat]} ${reminder.text} · 下次 ${next}`)
  }
  lines.push('', '确认到点提醒: /remind done <id|all> · 删除: /remind del <id>')
  return lines.join('\n')
}

/**
 * @param {{ runtime: ReturnType<import('./runtime.js').createRuntime> }} deps
 */
export function createRemindCommand(deps) {
  const runtime = deps.runtime
  return {
    name: COMMAND_NAME,
    description: '定时提醒：添加/查看/确认/删除轻提醒（到点不调用模型）',
    input: { hint: '每天 08:30 喝水' },
    handler(invocation) {
      const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
      const tokens = raw.split(/\s+/).filter(Boolean)
      const first = (tokens[0] ?? '').toLowerCase()

      if (first === '' || first === 'list') return { kind: 'success', text: formatList(runtime) }
      if (first === 'help') return { kind: 'success', text: USAGE }

      const repeat = REPEAT_WORDS.get(tokens[0] ?? '')
      if (repeat !== undefined) {
        const time = tokens[1] ?? ''
        const text = tokens.slice(2).join(' ').trim()
        if (time === '' || text === '') return { kind: 'error', text: `缺少时间或内容。\n${USAGE}` }
        const added = runtime.add({ text, time, repeat })
        if (!added.ok) return { kind: 'error', text: added.message }
        const reminder = added.reminder
        const next = Number.isFinite(reminder.nextAt) ? formatDateTime(reminder.nextAt) : '—'
        return { kind: 'success', text: `已添加提醒：${reminder.time} ${REPEAT_ZH[reminder.repeat]} ${reminder.text}（下次 ${next}，id ${reminder.id.slice(0, 8)}）` }
      }

      if (first === 'done') {
        const target = tokens[1] ?? ''
        if (target === '') return { kind: 'error', text: `缺少要确认的 id（或 all）。\n${USAGE}` }
        if (target.toLowerCase() === 'all') {
          const count = runtime.ackAll()
          return count === 0
            ? { kind: 'success', text: '当前没有到点待确认的提醒。' }
            : { kind: 'success', text: `已确认 ${count} 条到点提醒。` }
        }
        const acked = runtime.ackByKey(target)
        if (!acked.ok) return { kind: 'error', text: acked.error }
        return { kind: 'success', text: `已确认到点提醒：${acked.reminder.text}` }
      }

      if (first === 'del' || first === 'delete' || first === 'remove') {
        const target = tokens[1] ?? ''
        if (target === '') return { kind: 'error', text: `缺少要删除的 id。\n${USAGE}` }
        const removed = runtime.removeByKey(target)
        if (!removed.ok) return { kind: 'error', text: removed.error }
        return { kind: 'success', text: `已删除提醒：${removed.reminder.time} ${removed.reminder.text}` }
      }

      return { kind: 'error', text: `无法识别这条指令。\n${USAGE}` }
    },
  }
}
