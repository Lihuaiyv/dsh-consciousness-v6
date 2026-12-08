/**
 * 补写行的「同文模板」标废与去重闸（W0#2，2026-12-08）
 *
 * 背景：`scratch/fill-real.mjs` 用 14B 补写时，输入贫乏的轮次会复述同一句模板
 * （「希望对话更加有条理和清晰 / 讨论动机权重」这类），一天能写出上百行。
 * 规矩是「标废、不删」：行还在（审计要看得见），但叶池 live-only 读口按标记排除。
 *
 * 标记口径：
 *   - plan.id LIKE 'pln_bf_%' 且同一句 motive 出现 ≥ markN → source='backfill-template'；
 *     其余补写行 source 从写死的 'user' 改成 'backfill'（来源如实）。
 *   - affair_rows.id LIKE 'afr_bf_%' 且同一句 text 出现 ≥ markN → kind='backfill-template'。
 * 去重闸（再跑脚本前）：
 *   - 同一句已在库里出现 ≥ gate 次，就不再写新行（脚本里调 isTemplateRepeat）。
 *
 * 只动标记列：不改正文、不删行、不改表结构。幂等，可重复跑。
 */

export const TEMPLATE_MARK_N = 10
export const TEMPLATE_GATE = 3

/** 标废已有的同文模板行；返回各表标记计数。 */
export function markBackfillTemplates(db, opt = {}) {
  const markN = Math.max(1, Number(opt.markN) || TEMPLATE_MARK_N)
  const out = { planGroups: 0, planRows: 0, planSource: 0, affairGroups: 0, affairRows: 0 }
  const planGroups = db.prepare(`SELECT trim(coalesce(motive,'')) m, COUNT(*) n FROM plan
    WHERE id LIKE 'pln_bf_%' AND trim(coalesce(motive,''))<>'' GROUP BY m HAVING n >= ?`).all(markN)
  const updPlan = db.prepare(`UPDATE plan SET source='backfill-template'
    WHERE id LIKE 'pln_bf_%' AND trim(coalesce(motive,''))=? AND COALESCE(source,'')<>'backfill-template'`)
  for (const g of planGroups) out.planRows += updPlan.run(g.m).changes
  out.planGroups = planGroups.length
  // 来源如实：其余补写行不再冒充 'user'
  out.planSource = db.prepare(`UPDATE plan SET source='backfill' WHERE id LIKE 'pln_bf_%' AND COALESCE(source,'')='user'`).run().changes
  const affairGroups = db.prepare(`SELECT text t, COUNT(*) n FROM affair_rows
    WHERE id LIKE 'afr_bf_%' AND trim(coalesce(text,''))<>'' GROUP BY text HAVING n >= ?`).all(markN)
  const updAfr = db.prepare(`UPDATE affair_rows SET kind='backfill-template'
    WHERE id LIKE 'afr_bf_%' AND text=? AND COALESCE(kind,'')<>'backfill-template'`)
  for (const g of affairGroups) out.affairRows += updAfr.run(g.t).changes
  out.affairGroups = affairGroups.length
  return out
}

/**
 * 去重闸：这一句在库里已经出现 ≥ gate 次，就不再写新行。kind: 'plan' | 'affair'。
 * agentId 传了就只数同一 agent 的（不同 agent 的同一句话不该把这一次的补写闸掉）。
 */
export function isTemplateRepeat(db, kind, text, gate = TEMPLATE_GATE, agentId = null) {
  const t = String(text || '').trim()
  if (!t) return false
  const n = Math.max(1, Number(gate) || TEMPLATE_GATE)
  // 2026-12-08（复查）：kind 只认 plan / affair；传错不再静默按 plan 查（那会把闸开在错的表上）。
  if (kind !== 'plan' && kind !== 'affair') throw new Error('isTemplateRepeat: kind 只能是 plan / affair，收到 ' + String(kind))
  if (kind === 'affair') {
    return Number(db.prepare('SELECT COUNT(*) n FROM affair_rows WHERE text=? AND (? IS NULL OR agent_id=?)').get(t, agentId, agentId).n) >= n
  }
  return Number(db.prepare("SELECT COUNT(*) n FROM plan WHERE trim(coalesce(motive,''))=? AND (? IS NULL OR agent_id=?)").get(t, agentId, agentId).n) >= n
}
