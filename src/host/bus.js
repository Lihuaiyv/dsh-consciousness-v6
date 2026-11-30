/**
 * cordis 的听 / 等 / 挂提示段。调用方仍传原来的事件名和段落名。
 * handler 原样交进去，不用箭头函数包，这样 agent/created 的 this 还绑在会话 ctx 上。
 */
export function listen(ctx, name, handler) {
  return ctx.on(name, handler)
}

export function canInject(ctx) {
  return !!(ctx && typeof ctx.inject === 'function')
}

export function injectOne(ctx, name, cb) {
  return ctx.inject([name], cb)
}

export function canEffect(ctx) {
  return !!(ctx && typeof ctx.effect === 'function')
}

export function runEffect(ctx, run) {
  return ctx.effect(run)
}

export function hasSection(owner) {
  return !!(owner && owner.systemPrompt && typeof owner.systemPrompt.section === 'function')
}

export function mountSection(owner, spec) {
  return owner.systemPrompt.section(spec)
}
