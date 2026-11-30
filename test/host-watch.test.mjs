/**
 * 宿主收口预警：冷启动只记不报；版本变了、接口没了、契约换了各报一次；
 * 没落定的 pending 不动基线；工具个数变了不算宿主换接口。
 *
 * 运行：node test/host-watch.test.mjs
 */
import { createHost } from '../src/host/dsh.js'
import {
  diffHostWatch, noteHostWatch, takeHostWatch, resetHostWatch, watchLineOf, fingerprintOf, createHostWatch,
} from '../src/host/watch.js'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS', name) }
  else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)) }
}

function fp(version, seams) {
  return fingerprintOf({
    version,
    seams: Object.entries(seams).map(([seam, s]) => ({ seam, ...s })),
  })
}

const cold = diffHostWatch(null, fp('0.2.1', {
  systemPrompt: { level: 'ok', contract: 'ctx.systemPrompt · disposable=true', reason: '' },
}))
check('冷启动不报', cold.alerts.length === 0, cold.alerts)
check('冷启动记下版本', cold.baseline.version === '0.2.1', cold.baseline.version)

const same = diffHostWatch(cold.baseline, fp('0.2.1', {
  systemPrompt: { level: 'ok', contract: 'ctx.systemPrompt · disposable=true', reason: '' },
}))
check('没变不报', same.alerts.length === 0, same.alerts)

const ver = diffHostWatch(cold.baseline, fp('0.2.2', {
  systemPrompt: { level: 'ok', contract: 'ctx.systemPrompt · disposable=true', reason: '' },
}))
check('版本变了要报', ver.alerts.length === 1 && ver.alerts[0].id === 'version' && /0\.2\.1/.test(ver.alerts[0].reason) && /0\.2\.2/.test(ver.alerts[0].reason), ver.alerts)
const verAgain = diffHostWatch(ver.baseline, fp('0.2.2', {
  systemPrompt: { level: 'ok', contract: 'ctx.systemPrompt · disposable=true', reason: '' },
}))
check('同一版本不连报', verAgain.alerts.length === 0, verAgain.alerts)

const learned = diffHostWatch({ version: null, seams: {} }, fp('0.2.1', {}))
check('第一次认出版本不报', learned.alerts.length === 0 && learned.baseline.version === '0.2.1', learned)

const lost = diffHostWatch(learned.baseline, fp(null, {}))
check('版本读不到了要报', lost.alerts.length === 1 && lost.alerts[0].level === 'missing', lost.alerts)

const pending = diffHostWatch(cold.baseline, fp('0.2.1', {
  systemPrompt: { level: 'pending', contract: '', reason: '等待' },
}))
check('还没落定不报，基线仍是上一回的 ok', pending.alerts.length === 0 && pending.baseline.seams.systemPrompt.level === 'ok', pending)

const gone = diffHostWatch(pending.baseline, fp('0.2.1', {
  'session/event': { level: 'ok', contract: "ctx.on('session/event')", reason: '' },
  systemPrompt: { level: 'absent', contract: '', reason: '没有 section()' },
}))
check('上一回还在、这回没了要报', gone.alerts.some((a) => a.id === 'seam.systemPrompt' && a.level === 'absent' && /没有 section/.test(a.reason)), gone.alerts)
check('新接缝第一次出现不报', !gone.alerts.some((a) => a.id === 'seam.session.event'), gone.alerts)

const swapped = diffHostWatch(cold.baseline, fp('0.2.1', {
  systemPrompt: { level: 'ok', contract: 'inject(systemPrompt) · disposable=false', reason: '' },
}))
check('还挂得上但契约换了要报', swapped.alerts.length === 1 && swapped.alerts[0].level === 'replaced', swapped.alerts)

const toolsPrev = diffHostWatch(null, fp('0.2.1', {
  tools: { level: 'ok', contract: 'register x13 · disposable=true', reason: '' },
})).baseline
const toolsNext = diffHostWatch(toolsPrev, fp('0.2.1', {
  tools: { level: 'ok', contract: 'register x14 · disposable=true', reason: '' },
}))
check('工具个数变了不算接口被换', toolsNext.alerts.length === 0, toolsNext.alerts)
const toolsShape = diffHostWatch(toolsPrev, fp('0.2.1', {
  tools: { level: 'ok', contract: 'register x13 · disposable=false', reason: '' },
}))
check('disposable 变了算契约换了', toolsShape.alerts.length === 1 && toolsShape.alerts[0].level === 'replaced', toolsShape.alerts)

check('没预警一句都不加', watchLineOf([]) === '' && watchLineOf(null) === '')
const line = watchLineOf(ver.alerts)
check('有预警带版本和要去查', /0\.2\.2/.test(line) && /跟主人说/.test(line), line)

resetHostWatch()
let box = null
const load = () => box
const save = (v) => { box = v }
const first = {
  version: '0.2.1',
  seams: [{ seam: 'systemPrompt', level: 'ok', contract: 'ctx.systemPrompt', reason: '' }],
}
noteHostWatch(load, save, first)
check('记进基线后嘴里是空的', takeHostWatch().length === 0 && box && box.includes('0.2.1'), box)
const bad = {
  version: '0.2.2',
  seams: [{ seam: 'systemPrompt', level: 'degraded', contract: '', reason: 'section() 没了' }],
}
noteHostWatch(load, save, bad)
noteHostWatch(load, save, bad)
check('没说出口时基线仍是上一回', box.includes('0.2.1') && !box.includes('0.2.2'), box)
const said = takeHostWatch()
check('版本和接口各一条，连着记两次也不翻倍', said.length === 2 && said.filter((a) => a.id === 'version').length === 1 && said.some((a) => a.id === 'seam.systemPrompt'), said)
check('说完就把基线推进去', box.includes('0.2.2'), box)
check('说完就清空', takeHostWatch().length === 0)
resetHostWatch()
noteHostWatch(load, save, bad)
check('说出口之后重启不再报', takeHostWatch().length === 0, box)

const held = createHostWatch()
let heldBox = null
held.note(() => heldBox, (v) => { heldBox = v }, first)
held.note(() => heldBox, (v) => { heldBox = v }, bad)
const restarted = createHostWatch()
restarted.note(() => heldBox, (v) => { heldBox = v }, bad)
const again = restarted.take()
check('没说出口就重启，预警还在', again.length === 2 && again.some((a) => a.id === 'version'), again)

resetHostWatch()
let saved = null
let writes = 0
function bind(report) {
  noteHostWatch(() => saved, (v) => { saved = v; writes++ }, report)
}
createHost({ onReport: bind }).install({ version: '1.0.0' }, {})
check('装上一回不预警', takeHostWatch().length === 0, saved)
check('装上只写一次基线', writes === 1, writes)
createHost({ onReport: bind }).install({ version: '1.0.1' }, {})
check('有预警时不先写新基线', writes === 1, writes)
const fromHost = takeHostWatch()
check('再装一回、版本变了要报', fromHost.some((a) => a.id === 'version' && /1\.0\.0/.test(a.reason) && /1\.0\.1/.test(a.reason)), fromHost)
check('版本只报一次', fromHost.filter((a) => a.id === 'version').length === 1, fromHost)
check('说出口才写下新版本', writes === 2 && saved.includes('1.0.1'), writes)

console.log(pass + '/' + (pass + fail))
process.exit(fail ? 1 : 0)
