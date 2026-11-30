/**
 * 宿主事件 / 会话对象上我们要读的字段。业务不再自己拆 payload.agent.session.id 这种路径。
 */

export function preStepView(payload) {
  const agent = payload && payload.agent ? payload.agent : null
  const session = agent && agent.session ? agent.session : null
  const sid = session && session.id ? String(session.id) : ''
  const messages = payload && Array.isArray(payload.messages) ? payload.messages : []
  let keys = []
  try { keys = payload && typeof payload === 'object' ? Object.keys(payload) : [] } catch { keys = [] }
  return { agent, session, sid, messages, keys }
}

export function contextWindowOf(session) {
  try {
    const rc = session && typeof session.requestContext === 'function' ? session.requestContext() : null
    return rc ? Math.max(0, Number(rc.contextWindow) || 0) : 0
  } catch { return 0 }
}

export function measureTokens(meter, session) {
  try {
    if (!meter || typeof meter.measure !== 'function') return 0
    const mm = meter.measure(session)
    return Math.max(0, Number(mm && mm.totalTokens) || 0)
  } catch { return 0 }
}

export function snapshotEvents(session) {
  try {
    const evs = session && typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    return Array.isArray(evs) ? evs : []
  } catch { return [] }
}

export function assistantUsage(event) {
  if (!event || event.type !== 'assistant/message') return null
  const u = event.data && event.data.usage
  return u || null
}

export function isTurnEnd(event) {
  return !!(event && event.type === 'turn/end')
}

/**
 * subagents.rootOf(agent)。root 的会话 id 等于自己就是主会话。
 * 返回 { rootSid, err }。err 的文案跟原来 sessionKindJudge 里写的一样。
 */
export function subagentRoot(sub, agent) {
  if (!sub) return { rootSid: '', err: 'no-subagents-service' }
  if (typeof sub.rootOf !== 'function') return { rootSid: '', err: 'no-rootOf' }
  if (!agent) return { rootSid: '', err: 'no-agent' }
  try {
    const root = sub.rootOf(agent)
    const rootSid = root && root.session && root.session.id ? String(root.session.id) : ''
    if (!rootSid) return { rootSid: '', err: 'root-empty' }
    return { rootSid, err: '' }
  } catch (e) {
    return { rootSid: '', err: String((e && e.message) || e).slice(0, 80) }
  }
}
