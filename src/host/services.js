/**
 * 宿主服务名只写在这里。业务要 web / 语音 / 水位 / 子代理 / 会话控制器 / QQ 桥，来这取。
 */
import { getService } from './ctx.js'

export function web(ctx) { return getService(ctx, 'web') || null }
export function speech(ctx) { return getService(ctx, 'speechToText') || null }
export function tokenMeter(ctx) { return getService(ctx, 'tokenMeter') || null }
export function subagents(ctx) { return getService(ctx, 'subagents') || null }
export function agents(ctx) { return getService(ctx, 'agents') || null }

/**
 * 能往会话里推一句的控制器。没有 prompt 方法就当没有。
 * get 有结果就用（哪怕是空）；get 抛了、或根本没有 get，再看 ctx.sessionController。
 */
export function sessionController(ctx) {
  if (!ctx) return null
  let sc = null
  let fromGet = false
  try {
    if (typeof ctx.get === 'function') {
      sc = ctx.get('sessionController')
      fromGet = true
    }
  } catch { fromGet = false }
  if (!fromGet) {
    try { sc = ctx.sessionController || null } catch { sc = null }
  }
  if (!sc || typeof sc.prompt !== 'function') return null
  return sc
}

/**
 * QQ 桥服务。get 拿到空时再看 ctx.qqBridge——桥有时是挂在属性上的。
 */
export function qqBridge(ctx) {
  if (!ctx) return null
  try {
    if (typeof ctx.get === 'function') {
      const a = ctx.get('qqBridge')
      if (a) return a
    }
  } catch { /* 再看属性 */ }
  try { return ctx.qqBridge || null } catch { return null }
}

/** 启动时记一次：子代理 / agents 上实际有哪些方法。形状跟原来写进 flags 的一样。 */
export function probeAgentServices(ctx) {
  const sub = subagents(ctx)
  const ag = agents(ctx)
  return {
    hasSub: !!sub,
    subMethods: sub ? ['rootOf', 'listDescendants', 'resolveName', 'namesOf', 'sendMessage'].filter((m) => typeof sub[m] === 'function') : [],
    hasAgents: !!ag,
    agentMethods: ag ? ['get', 'list'].filter((m) => typeof ag[m] === 'function') : [],
    at: new Date().toISOString(),
  }
}
