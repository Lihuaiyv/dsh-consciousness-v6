/**
 * 宿主 llm 的流式调用。块类型、思考档、provider/model 选择都在这里。
 * 业务只拿到最终文本，或跟以前一样的报错（空、截断、finish error）。
 */
import { getService } from './ctx.js'

export function llmAvailable(ctx) {
  if (!ctx) return false
  try { return typeof getService(ctx, 'llm')?.stream === 'function' } catch { return false }
}

export function hostTalkModelId(ctx) {
  if (!ctx) return ''
  try {
    const sel = getService(ctx, 'agentDefaultModel')?.currentSelection?.()
    return String(sel?.model || sel?.modelId || '')
  } catch { return '' }
}

async function route(ctx, fixed) {
  const llm = getService(ctx, 'llm')
  let provider = ''
  let model = ''
  let sel = null
  try {
    sel = getService(ctx, 'agentDefaultModel')?.currentSelection?.()
    provider = sel?.provider || sel?.route?.provider || ''
    model = sel?.model || sel?.modelId || ''
  } catch { /* 选不中就往下找列表 */ }
  if (fixed && fixed.provider) provider = fixed.provider
  if (fixed && fixed.model) model = fixed.model
  if (!provider) {
    const ps = llm.listProviders?.() || []
    provider = ps[0]?.id || ''
  }
  if (provider && !model) {
    try { const ms = await llm.listModels(provider); model = ms[0]?.id || '' } catch { /* 列表失败就带着空模型往下抛 */ }
  }
  if (!provider || !model) throw new Error('llm route: provider=' + provider + ' model=' + model + ' sel=' + JSON.stringify(sel || null))
  return { llm, provider, model }
}

/**
 * @param {object} ctx 宿主 ctx
 * @param {{ fixed?: {provider?: string, model?: string}, system?: string, text?: string, maxTokens?: number, temperature?: number, history?: Array, reasoningEffort?: string, stats?: object }} req
 */
export async function hostChat(ctx, req = {}) {
  const {
    fixed = null, system, text, maxTokens = 400, temperature = 0.2, history = null,
    reasoningEffort = '', stats = null,
  } = req
  const { llm, provider, model } = await route(ctx, fixed)
  const messages = []
  for (const m of Array.isArray(history) ? history : []) {
    if (!m || !m.text) continue
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: [{ type: 'text', text: String(m.text).slice(0, 300) }] })
  }
  messages.push({ role: 'user', content: [{ type: 'text', text: String(text) }] })
  const wantEffort = String(reasoningEffort || '').trim()
  const box = stats && typeof stats === 'object' ? stats : null
  let out = ''
  let sawDelta = false
  let finishKind = ''
  let reasoningChars = 0
  let usage = null
  let effortUsed = ''
  const blocks = []
  const t0 = Date.now()
  const fill = () => {
    if (!box) return
    box.reasoningChars = reasoningChars
    box.outputChars = out.length
    box.finish = finishKind || ''
    box.effort = effortUsed
    box.blocks = blocks.slice()
    if (usage) box.usage = usage
    if (!box.ms) box.ms = Date.now() - t0
  }
  if (typeof llm.prepareCall === 'function') {
    // 官方档位是小写。宿主库按声明的 id 原样比对，传 LOW 会直接拒。
    // 2026-12-01：这个宿主模型的「不思考」档叫 off（不是 none）；先认它，再认别的。
    const CANON_EFFORT = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const canonEffort = CANON_EFFORT.find((id) => id === wantEffort.toLowerCase()) || wantEffort
    // 档位必须写进 config。手头这份宿主库的 prepareCall 只收 (config, signal)，
    // 第三个回调会被丢掉；不写进 config，宿主就填默认 high。
    const cfg = { provider, model, temperature, maxTokens }
    if (wantEffort) cfg.reasoningEffort = canonEffort
    // 回调仍留着：会调第三个参数的宿主，用它把没声明的档摘掉，避免硬塞被拒。
    let allowEffort = !!wantEffort
    const pickEffort = (controls, info) => {
      const strip = (c) => {
        if (!c || c.reasoningEffort == null) return c
        const next = { ...c }
        delete next.reasoningEffort
        return next
      }
      if (!allowEffort || !wantEffort) return strip(controls)
      const list = info && info.reasoning && Array.isArray(info.reasoning.efforts) ? info.reasoning.efforts : []
      const ids = list.map((e) => String((e && e.id) || '')).filter(Boolean)
      const hit = ids.find((id) => id === wantEffort)
        || ids.find((id) => id.toLowerCase() === wantEffort.toLowerCase())
        || ids.find((id) => id.toLowerCase() === canonEffort.toLowerCase())
      return hit ? { ...controls, reasoningEffort: hit } : strip(controls)
    }
    let call
    try {
      call = await llm.prepareCall(cfg, undefined, pickEffort)
    } catch (e) {
      // 只收两个参数的宿主：没声明的档会在 prepareCall 里直接抛。摘掉再试一次，退回默认档，别让这一轮判断整段失败。
      const msg = String((e && e.message) || e)
      if (wantEffort && /reasoning effort/i.test(msg)) {
        allowEffort = false
        delete cfg.reasoningEffort
        call = await llm.prepareCall(cfg, undefined, pickEffort)
      } else throw e
    }
    effortUsed = String((call.config && call.config.reasoningEffort) || '')
    const streamOpts = { ...call.config, system, messages }
    for await (const ch of call.stream(streamOpts)) {
      if (ch.type === 'text-delta') { out += ch.text; sawDelta = true }
      else if (ch.type === 'reasoning-delta') { reasoningChars += String(ch.text || '').length }
      else if (ch.type === 'block-start') { if (ch.blockType) blocks.push(String(ch.blockType)) }
      else if (ch.type === 'usage') { usage = ch.usage || usage }
      else if (ch.type === 'block-end') {
        if (ch.block?.type === 'text' && !sawDelta) out += ch.block.text || ''
        else if (ch.block?.type === 'reasoning') {
          reasoningChars = Math.max(reasoningChars, String(ch.block.text || '').length)
        }
      } else if (ch.type === 'finish') {
        finishKind = String(ch.reason?.kind || '')
        if (ch.reason?.kind === 'error') {
          fill()
          throw new Error('llm finish error: ' + JSON.stringify(ch.reason).slice(0, 280))
        }
      }
    }
  } else {
    for await (const ch of llm.stream({ provider, model, system, messages, maxTokens, temperature })) {
      if (ch.type === 'text-delta') out += ch.text
      else if (ch.type === 'reasoning-delta') { reasoningChars += String(ch.text || '').length }
      else if (ch.type === 'usage') { usage = ch.usage || usage }
    }
  }
  fill()
  const thinkNote = '（思考 ' + reasoningChars + ' 字'
    + (usage ? '，出 ' + (usage.outputTokens ?? '?') + ' token'
      + (usage.reasoningTokens != null ? '（其中思考 ' + usage.reasoningTokens + '）' : '') : '')
    + (effortUsed ? '，档 ' + effortUsed : '') + '）'
  if (!out.trim() && (finishKind === 'length' || finishKind === 'max-tokens')) {
    const err = new Error('llm truncated: maxTokens=' + maxTokens + ' 用光，正文为空（finish=' + finishKind + '）' + thinkNote)
    err.truncated = true
    err.finishKind = finishKind
    throw err
  }
  if (!out.trim()) {
    const err = new Error('llm empty: finish=' + (finishKind || '(没收到)')
      + ' sawDelta=' + (sawDelta ? 'yes' : 'no') + ' maxTokens=' + maxTokens + thinkNote)
    err.empty = true
    err.finishKind = finishKind || ''
    throw err
  }
  return out
}
