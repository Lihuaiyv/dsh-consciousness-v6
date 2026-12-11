/**
 * 事实结构层与出处（W8-1）
 *
 * 口径：docs/功能/7-记忆统一-v2-主线/设计-事实库-W7W8-地基-2026-12-10.md §4/§6。
 * 边界：只读写 fact_struct / memory_support；**不写 memory_items**——
 *       记忆主体仍由记忆模块负责，这里只挂结构、挂证据。
 */
import { now } from '../db.js'

/** 读一条事实的结构（没有就 null）。 */
export function factOf(db, memoryId) {
  try { return db.prepare('SELECT * FROM fact_struct WHERE memory_id=?').get(String(memoryId)) || null } catch { return null }
}

/** live（未过期 / 未封口）事实的 subject_key|value_key 集合；夜里 review 去重用。 */
export function liveFactKeys(db) {
  const out = new Set()
  try {
    for (const r of db.prepare("SELECT subject_key, value_key FROM fact_struct WHERE (expired_at IS NULL OR expired_at='') AND (valid_to IS NULL OR valid_to='')").all()) {
      out.add(String(r.subject_key || '') + '|' + String(r.value_key || ''))
    }
  } catch { /* fact_struct 没建就按空算 */ }
  return out
}

/** 库里有没有同 subject_key+value_key 的 live 事实（自标写时查重用）。 */
export function hasLiveFact(db, subjectKeyIn, valueKeyIn) {
  try {
    return !!db.prepare("SELECT 1 FROM fact_struct WHERE subject_key=? AND value_key=? AND (expired_at IS NULL OR expired_at='') AND (valid_to IS NULL OR valid_to='') LIMIT 1")
      .get(String(subjectKeyIn), String(valueKeyIn))
  } catch { return false }
}

/** 读一条事实的全部出处（按碎片 id 排序）。 */
export function supportOf(db, memoryId) {
  try {
    return db.prepare('SELECT * FROM memory_support WHERE memory_id=? ORDER BY fragment_id').all(String(memoryId))
  } catch { return [] }
}

/** 从碎片反查它支撑了哪些事实（HIDE 级联用）。 */
export function supportsByFragment(db, fragmentId) {
  try { return db.prepare('SELECT * FROM memory_support WHERE fragment_id=?').all(String(fragmentId)) } catch { return [] }
}

/** 写结构行（同 memory_id 覆盖；W8 升格时调用）。 */
export function putFactStruct(db, rec) {
  db.prepare(`INSERT INTO fact_struct
    (memory_id,subject,subject_key,predicate,value,value_key,kind,polarity,valid_from,valid_to,recorded_at,approx,entity_id,expired_at,future,explicit,entity_type,entity_key,channel,quality,quality_features)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(memory_id) DO UPDATE SET
      subject=excluded.subject, subject_key=excluded.subject_key, predicate=excluded.predicate,
      value=excluded.value, value_key=excluded.value_key, kind=excluded.kind, polarity=excluded.polarity,
      valid_from=excluded.valid_from, valid_to=excluded.valid_to, recorded_at=excluded.recorded_at,
      approx=excluded.approx, entity_id=excluded.entity_id, expired_at=excluded.expired_at,
      future=excluded.future, explicit=excluded.explicit, entity_type=excluded.entity_type,
      entity_key=excluded.entity_key, channel=excluded.channel,
      quality=excluded.quality, quality_features=excluded.quality_features`)
    .run(
      String(rec.memory_id), String(rec.subject), String(rec.subject_key), String(rec.predicate),
      String(rec.value), String(rec.value_key), String(rec.kind), String(rec.polarity || '+'),
      rec.valid_from || null, rec.valid_to || null, rec.recorded_at || now(), Number(rec.approx) || 0,
      rec.entity_id || null, rec.expired_at || null, Number(rec.future) || 0, Number(rec.explicit) || 0,
      rec.entity_type || null, rec.entity_key || null,
      rec.channel || null, Number(rec.quality) || 0, rec.quality_features || null,
    )
  return factOf(db, rec.memory_id)
}

/**
 * 把一条事实标「系统已失效」（Graphiti 的 expired_at / transaction time）。
 * 与 valid_to 分开：valid_to 是「事实何时不再为真」，expired_at 是「我们何时不再拿它当现状」。
 */
export function markFactExpired(db, memoryId, { at = null, validTo = null } = {}) {
  const when = at || now()
  try {
    db.prepare(`UPDATE fact_struct SET expired_at=? WHERE memory_id=?`).run(when, String(memoryId))
    if (validTo) db.prepare(`UPDATE fact_struct SET valid_to=COALESCE(valid_to, ?) WHERE memory_id=?`).run(validTo, String(memoryId))
  } catch { /* 表不在就算了 */ }
  return factOf(db, memoryId)
}

/** 加一条出处（重复自动忽略）。 */
export function addSupport(db, { memory_id, fragment_id, quote, via = 'nightly-candidate' }) {
  db.prepare(`INSERT OR IGNORE INTO memory_support(memory_id,fragment_id,quote,via) VALUES(?,?,?,?)`)
    .run(String(memory_id), String(fragment_id), String(quote), String(via))
  return supportOf(db, memory_id)
}
