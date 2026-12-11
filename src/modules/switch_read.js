/**
 * 设置页和夜里/读口共用的开关读法。
 * 某个代理在 agent_params 里写过，就以那一档为准；
 * 没写过才看 flags（旧档，全库一份）；都没有就交给调用方的默认。
 * 不引 kernel，避免和参数目录绕成环。
 */

const ALLOW = {
  'motive.four': ['off', 'shadow', 'on'],
  'motive.four.read': ['off', 'on'],
  'motive.read.twoLine': ['off', 'on'],
  'motive.anchor.check': ['off', 'shadow', 'on'],
}

function parseLoose(raw) {
  if (raw == null) return undefined
  const s = String(raw)
  if (!s) return undefined
  try {
    const v = JSON.parse(s)
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  } catch { /* 纯文本 */ }
  return s
}

function rowValue(db, sql, args) {
  try {
    const row = db.prepare(sql).get(...args)
    if (!row || row.value == null || row.value === '') return undefined
    return parseLoose(row.value)
  } catch { return undefined }
}

/** 这个代理有没有亲手改过。没有返回 undefined。 */
export function paramValue(db, aid, key) {
  if (!db || !aid || !key) return undefined
  return rowValue(db, 'SELECT value FROM agent_params WHERE agent_id=? AND key=?', [aid, key])
}

/**
 * flags 里的旧档。键不在表里、值不在三档里，都当没有。
 * 只给 getParam「没写过参数」时用，免得页面显示的默认和夜里实际跑的档对不上。
 */
export function flagValue(db, key) {
  const allow = ALLOW[key]
  if (!allow || !db) return undefined
  const v = rowValue(db, 'SELECT value FROM flags WHERE key=?', [key])
  if (v == null) return undefined
  const s = String(v)
  return allow.includes(s) ? s : undefined
}

/** 设置优先，其次 flags，最后 fallback。 */
export function resolveSwitch(db, aid, key, allowed, fallback) {
  const list = allowed || ALLOW[key] || []
  const over = paramValue(db, aid, key)
  if (over != null && list.includes(String(over))) return String(over)
  const flag = flagValue(db, key)
  if (flag != null && list.includes(String(flag))) return flag
  return fallback
}
