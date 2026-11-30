/**
 * 宿主收口预警 —— 对上一回记下的版本和接口契约。
 *
 * 文件读口（fs.js）只管「昨天还读得到的文件今天坏了」。
 * 这边管另外三件：Harness 版本变了、某个接缝上一回还在这回没了、还挂得上但契约字符串换了。
 *
 * 冷启动没有基线 = 只记不下报。pending / unknown 还没落定，不动基线、不报。
 * 有预警时基线停在上一回：没说出口就重启，下一回还能再报。说出口（take）之后才写成这回的样子。
 */
export const HOST_WATCH_FLAG = 'host.watch.baseline'

const BAD = new Set(['absent', 'degraded', 'error', 'missing'])
const SOFT = new Set(['pending', 'unknown'])

function clip(s, n = 80) {
  const t = String(s || '')
  return t.length <= n ? t : t.slice(0, n) + '…'
}

function seamKey(id) {
  return 'seam.' + String(id || '?').replaceAll('/', '.')
}

/** 工具个数是我们自己的清单，不算宿主把接口换了。 */
function shapeOf(s) {
  return String(s.contract || '').replace(/register x\d+/g, 'register xN')
}

/** 从 install/report 的结果收成可存的指纹。 */
export function fingerprintOf(report) {
  const seams = {}
  for (const s of (report && report.seams) || []) {
    if (!s || !s.seam) continue
    seams[s.seam] = {
      level: s.level || 'unknown',
      contract: s.contract || '',
      reason: s.reason || '',
    }
  }
  return {
    version: report && report.version ? String(report.version) : null,
    seams,
  }
}

function normalize(fp) {
  const seams = {}
  const src = (fp && fp.seams) || {}
  for (const id of Object.keys(src)) {
    const s = src[id] || {}
    seams[id] = {
      level: String(s.level || 'unknown'),
      contract: String(s.contract || ''),
      reason: String(s.reason || ''),
    }
  }
  return {
    version: fp && fp.version ? String(fp.version) : null,
    seams,
  }
}

/**
 * @param {object | null} prev 上一回的指纹；没有就是冷启动
 * @param {object} next fingerprintOf 的结果
 * @returns {{ alerts: Array<{id: string, level: string, reason: string}>, baseline: object }}
 */
export function diffHostWatch(prev, next) {
  const fresh = normalize(next)
  if (!prev || typeof prev !== 'object' || !prev.seams || typeof prev.seams !== 'object') {
    return { alerts: [], baseline: fresh }
  }
  const baseline = normalize(prev)
  const alerts = []
  const pv = baseline.version
  const nv = fresh.version
  if (pv && nv && pv !== nv) {
    alerts.push({
      id: 'version',
      level: 'changed',
      reason: 'DeepSeek Harness 从 ' + pv + ' 换成 ' + nv,
    })
    baseline.version = nv
  } else if (pv && !nv) {
    alerts.push({
      id: 'version',
      level: 'missing',
      reason: '上一回 Harness 版本是 ' + pv + '，这回版本读不到了',
    })
    baseline.version = null
  } else if (!pv && nv) {
    baseline.version = nv
  }

  for (const id of Object.keys(fresh.seams)) {
    const cur = fresh.seams[id]
    const old = baseline.seams[id]
    if (!old || SOFT.has(old.level)) {
      if (!SOFT.has(cur.level) || !old) baseline.seams[id] = { ...cur }
      continue
    }
    if (SOFT.has(cur.level) || cur.level === 'skipped') continue
    if (old.level === 'ok' && BAD.has(cur.level)) {
      alerts.push({
        id: seamKey(id),
        level: cur.level,
        reason: id + ' 上一回还在，这回 ' + cur.level + (cur.reason ? '：' + clip(cur.reason) : ''),
      })
    } else if (old.level === 'ok' && cur.level === 'ok' && shapeOf(old) !== shapeOf(cur)) {
      alerts.push({
        id: seamKey(id),
        level: 'replaced',
        reason: id + ' 还挂得上，契约换了：旧「' + clip(old.contract) + '」→ 新「' + clip(cur.contract) + '」',
      })
    }
    baseline.seams[id] = { ...cur }
  }
  return { alerts, baseline }
}

/**
 * 一个预警通道。和文件读口一样，各用各的，不靠进程里的全局变量。
 * 没预警才把基线写成这回的样子；有预警就停在上一回，等 take 说出口再推进。
 */
export function createHostWatch() {
  let acked = undefined
  let latest = null
  let unsaid = []
  let saveFn = () => {}

  function note(load, save, report) {
    if (typeof save === 'function') saveFn = save
    if (acked === undefined) {
      let raw = null
      try { raw = load() } catch { raw = null }
      if (raw) {
        try {
          const parsed = JSON.parse(String(raw))
          acked = parsed && parsed.seams ? parsed : null
        } catch { acked = null }
      } else acked = null
    }
    const next = fingerprintOf(report)
    latest = next
    const { alerts, baseline } = diffHostWatch(acked, next)
    if (alerts.length === 0) {
      unsaid = []
      const prevText = acked ? JSON.stringify(normalize(acked)) : ''
      const text = JSON.stringify(baseline)
      if (text !== prevText) {
        try { saveFn(text) } catch { /* 存不上，下次起来会再比一次 */ }
      }
      acked = baseline
      return []
    }
    unsaid = alerts
    return alerts
  }

  function take() {
    const out = unsaid.slice()
    if (!out.length) return out
    unsaid = []
    if (latest) {
      acked = latest
      try { saveFn(JSON.stringify(normalize(latest))) } catch { /* 说了但没写上，下次起来会再报一次 */ }
    }
    return out
  }

  function status() {
    return {
      pending: unsaid.length,
      version: acked && acked.version ? acked.version : null,
      seen: acked && acked.seams ? Object.keys(acked.seams).length : 0,
    }
  }

  return { note, take, status }
}

let _default = null
function defaultWatch() {
  if (!_default) _default = createHostWatch()
  return _default
}

/** 插件进程里的那一个。load/save 由调用方接 flags。 */
export function noteHostWatch(load, save, report) {
  return defaultWatch().note(load, save, report)
}

/** 取走还没说出口的预警，并把基线推进到这回。 */
export function takeHostWatch() {
  return defaultWatch().take()
}

export function hostWatchStatus() {
  return defaultWatch().status()
}

/** 测试或换库时丢掉进程里的那一个。 */
export function resetHostWatch() {
  _default = null
}

/** 进提示词的那一句。没有预警给空串。 */
export function watchLineOf(alerts) {
  if (!Array.isArray(alerts) || alerts.length === 0) return ''
  const parts = alerts.map((b) => {
    const id = b && b.id ? String(b.id) : '?'
    const why = b && b.reason ? String(b.reason) : '变了'
    return id + ' — ' + why
  })
  return '（宿主预警：' + parts.join('；') + '。收口对过上一回：Harness 版本变了，或接口被换了、没了。跟主人说一句，我去查。）'
}
