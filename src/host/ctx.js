/**
 * 从宿主 ctx 上取一个可选服务。
 * cordis 没声明过的名字，读 ctx.foo 会抛，不是 undefined。
 * get 有就用 get 的结果（哪怕是空）；get 抛了才退回属性。
 */
export function getService(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') return ctx.get(name)
  } catch { /* 没声明，试属性 */ }
  try { return ctx[name] } catch { return undefined }
}
