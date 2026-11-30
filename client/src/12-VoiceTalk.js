    /* ============================================================ voice talk
     * 挂在对话标题栏（和名字牌一起），不挂输入框旁那个经常不出现的槽。
     * 按住空格录音，松开转写，再写进输入框发送。
     * 回完念不念，只看设置里的「回完自动念」。
     */

    const VOICE = {
      sid: '',
      aid: '',
      actions: null,
      mic: 'ptt',
      reply: 'auto',
    }

    function voiceSessionId(props) {
      if (!props) return ''
      if (props.sessionId) return String(props.sessionId)
      if (props.session && props.session.id) return String(props.session.id)
      return ''
    }

    /** 输入框右边的槽：交出「发送」接口，顺手挂一颗小光点（就贴在输入框旁边）。 */
    function VoiceMicBridge(props) {
      const sid = voiceSessionId(props)
      if (sid) VOICE.sid = sid
      if (props && props.inputActions) VOICE.actions = props.inputActions
      const glowRef = useRef(null)
      const breathRef = useRef(null)
      useEffect(() => {
        const el = glowRef.current
        if (!el) return
        let last = 0
        let alive = true
        const poll = async () => {
          if (!alive) return
          try {
            const j = await fetch('/dsh-consciousness/voice-flash', { cache: 'no-store' }).then((r) => r.json())
            const at = Number(j && j.at) || 0
            const until = Number(j && j.until) || 0
            if (at > last) {
              last = at
              el.style.opacity = '1'
              // 先轻轻呼吸两下，告诉眼睛「我要开口了」
              for (let i = 0; i < 2; i++) {
                setTimeout(() => {
                  if (!alive) return
                  try {
                    // 跟后面的持续呼吸用同一套节奏，这样两下预告和之后的呼吸是同一个频率
                    el.animate(
                      [
                        { boxShadow: '0 0 0 3px rgba(255,255,255,.12)', transform: 'scale(1.2)' },
                        { boxShadow: '0 0 0 11px rgba(255,255,255,0)', transform: 'scale(1.9)' },
                        { boxShadow: '0 0 0 3px rgba(255,255,255,.12)', transform: 'scale(1.2)' },
                      ],
                      { duration: 1400, easing: 'ease-in-out' },
                    )
                  } catch { /* 老浏览器不支持 animate 就算了 */ }
                }, i * 1400)
              }
              // 然后一直「呼吸」着，等这句话说完才停
              const holdMs = Math.max(900, until - Date.now())
              try {
                if (breathRef.current) breathRef.current.cancel()
              } catch { /* ignore */ }
              try {
                breathRef.current = el.animate(
                  [
                    { boxShadow: '0 0 0 3px rgba(255,255,255,.12)', transform: 'scale(1.2)' },
                    { boxShadow: '0 0 0 11px rgba(255,255,255,0)', transform: 'scale(1.9)' },
                    { boxShadow: '0 0 0 3px rgba(255,255,255,.12)', transform: 'scale(1.2)' },
                  ],
                  { duration: 1400, iterations: Infinity, easing: 'ease-in-out' },
                )
              } catch { /* ignore */ }
              setTimeout(() => {
                if (!alive) return
                try { if (breathRef.current) breathRef.current.cancel() } catch { /* ignore */ }
                breathRef.current = null
                el.style.opacity = '.6'
              }, holdMs)
            }
          } catch { /* 接口还没起来就静静待着 */ }
        }
        const timer = setInterval(poll, 700)
        poll()
        return () => { alive = false; clearInterval(timer) }
      }, [])
      return h('span', {
        ref: glowRef,
        id: 'dshc-voice-glow',
        title: '我说话的时候，这里会亮',
        style: {
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: '#fff',
          opacity: 0.6,
          display: 'inline-block',
          marginRight: 8,
          flex: '0 0 auto',
          boxShadow: '0 0 0 0 rgba(255,255,255,.5)',
          transition: 'opacity .4s ease',
        },
      })
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => {
          const s = String(r.result || '')
          const i = s.indexOf(',')
          resolve(i >= 0 ? s.slice(i + 1) : s)
        }
        r.onerror = () => reject(new Error('读录音失败'))
        r.readAsDataURL(blob)
      })
    }

    function downsampleTo16k(input, inRate) {
      if (inRate === 16000) return new Float32Array(input)
      const ratio = inRate / 16000
      const len = Math.max(0, Math.floor(input.length / ratio))
      const out = new Float32Array(len)
      let offset = 0
      for (let i = 0; i < len; i++) {
        const next = Math.min(input.length, Math.floor((i + 1) * ratio))
        let sum = 0
        let n = 0
        for (let j = offset; j < next; j++) { sum += input[j]; n++ }
        out[i] = n ? sum / n : 0
        offset = next
      }
      return out
    }

    function pcmToWavBlob(chunks) {
      let total = 0
      for (const c of chunks) total += c.length
      const pcm = new Int16Array(total)
      let o = 0
      for (const c of chunks) {
        for (let i = 0; i < c.length; i++) {
          const s = Math.max(-1, Math.min(1, c[i]))
          pcm[o++] = s < 0 ? s * 0x8000 : s * 0x7fff
        }
      }
      const buf = new ArrayBuffer(44 + pcm.length * 2)
      const v = new DataView(buf)
      const writeStr = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)) }
      writeStr(0, 'RIFF')
      v.setUint32(4, 36 + pcm.length * 2, true)
      writeStr(8, 'WAVE')
      writeStr(12, 'fmt ')
      v.setUint32(16, 16, true)
      v.setUint16(20, 1, true)
      v.setUint16(22, 1, true)
      v.setUint32(24, 16000, true)
      v.setUint32(28, 32000, true)
      v.setUint16(32, 2, true)
      v.setUint16(34, 16, true)
      writeStr(36, 'data')
      v.setUint32(40, pcm.length * 2, true)
      new Uint8Array(buf).set(new Uint8Array(pcm.buffer), 44)
      return new Blob([buf], { type: 'audio/wav' })
    }

    function startPcmRecorder(stream) {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (!Ctx) throw new Error('开不了录音')
      const ctx = new Ctx()
      const source = ctx.createMediaStreamSource(stream)
      const proc = ctx.createScriptProcessor(4096, 1, 1)
      const mute = ctx.createGain()
      mute.gain.value = 0
      const chunks = []
      const rate = ctx.sampleRate || 48000
      let stopped = false
      proc.onaudioprocess = (e) => {
        if (stopped) return
        chunks.push(downsampleTo16k(e.inputBuffer.getChannelData(0), rate))
      }
      source.connect(proc)
      proc.connect(mute)
      mute.connect(ctx.destination)
      return {
        state: 'recording',
        mimeType: 'audio/wav',
        onstop: null,
        _blob: null,
        stop() {
          if (stopped) return
          stopped = true
          this.state = 'inactive'
          try { source.disconnect() } catch { /* 已断 */ }
          try { proc.disconnect() } catch { /* 已断 */ }
          try { mute.disconnect() } catch { /* 已断 */ }
          this._blob = pcmToWavBlob(chunks)
          ctx.close().catch(() => {})
          if (this.onstop) this.onstop()
        },
      }
    }

    function spaceShouldType(el) {
      if (!el || el === document.body || el === document.documentElement) return false
      const tag = String(el.tagName || '').toLowerCase()
      const editable = el.isContentEditable || tag === 'textarea' || (tag === 'input' && !/^(button|checkbox|radio|submit|file|range|color)$/i.test(el.type || 'text'))
      if (!editable) return false
      const val = String(el.value != null ? el.value : (el.textContent || ''))
      return val.trim().length > 0
    }

    function VoiceMicButton(props) {
      const sid = voiceSessionId(props)
      if (props && props.inputActions) VOICE.actions = props.inputActions
      if (sid) VOICE.sid = sid
      const [aid, setAid] = useState('')
      const [phase, setPhase] = useState('idle')
      const [hint, setHint] = useState('空格')
      const [micMode, setMicMode] = useState('ptt')
      const phaseRef = useRef('idle')
      const aidRef = useRef('')
      const micRef = useRef('ptt')
      const holdingRef = useRef(false)
      const recRef = useRef(null)
      const streamRef = useRef(null)
      const openRef = useRef(false)
      const toggleRef = useRef(null)

      useEffect(() => { phaseRef.current = phase }, [phase])
      useEffect(() => { aidRef.current = aid; VOICE.aid = aid }, [aid])
      useEffect(() => { micRef.current = micMode; VOICE.mic = micMode }, [micMode])

      // 标题栏经常被裁掉，所以再在页面底部钉一颗，保证看得见。
      useEffect(() => {
        const el = document.createElement('button')
        el.type = 'button'
        el.id = 'dshc-voice-pill'
        el.style.cssText = 'position:fixed;right:24px;bottom:96px;z-index:2147483646;border:1px solid rgba(255,255,255,.28);background:rgba(20,20,20,.92);color:#fff;border-radius:999px;padding:6px 14px;font-size:13px;cursor:pointer;display:none;'
        el.onclick = (e) => {
          e.preventDefault()
          if (micRef.current === 'open' && toggleRef.current) toggleRef.current()
        }
        document.body.appendChild(el)
        return () => { try { el.remove() } catch { /* gone */ } }
      }, [])
      useEffect(() => {
        const el = document.getElementById('dshc-voice-pill')
        if (!el) return
        el.textContent = hint || '空格'
        el.style.background = (phase === 'hold' || phase === 'open') ? '#c45c26' : 'rgba(20,20,20,.92)'
        // 这颗常驻的时候正好压在输入框上方，挡对话框。平时收起，只在正在录 / 在听 / 出错时露头。
        el.style.display = (phase === 'hold' || phase === 'open' || phase === 'busy' || phase === 'err') ? 'block' : 'none'
      }, [hint, phase])

      useEffect(() => {
        let alive = true
        if (!sid) { setHint('没挂上'); setAid(''); return }
        setHint('…')
        ;(async () => {
          try {
            const r = await call('GET', '/v1/sessions/' + enc(sid) + '/agent')
            let id = r && r.agent && r.agent.id ? String(r.agent.id) : ''
            if (!id) {
              const ping = await fetch('/dsh-consciousness/ping', { cache: 'no-store' }).then((x) => x.json()).catch(() => null)
              id = ping && ping.active_agent ? String(ping.active_agent) : ''
            }
            if (!alive) return
            if (!id) { setAid(''); setHint('没人在跑'); return }
            setAid(id)
            const cfg = await call('GET', '/v1/agents/' + enc(id) + '/action-config').catch(() => null)
            if (!alive) return
            const mode = cfg && cfg['voice.mic.mode'] === 'open' ? 'open' : 'ptt'
            setMicMode(mode)
            VOICE.reply = cfg && (cfg['voice.reply.mode'] === 'off' || cfg['voice.reply.mode'] === 'click') ? 'off' : 'auto'
            setHint(mode === 'open' ? '开麦' : '空格')
          } catch (e) {
            if (alive) { setAid(''); setHint(String(e && e.message || e).slice(0, 18) || '失败') }
          }
        })()
        return () => { alive = false }
      }, [sid])

      useEffect(() => () => { stopTracks() }, [])

      function stopTracks() {
        try {
          const rec = recRef.current
          if (rec && rec.state !== 'inactive') rec.stop()
        } catch { /* 已停 */ }
        recRef.current = null
        try {
          const s = streamRef.current
          if (s) s.getTracks().forEach((t) => { try { t.stop() } catch { /* ignore */ } })
        } catch { /* ignore */ }
        streamRef.current = null
      }

      async function ensureStream() {
        if (streamRef.current) return streamRef.current
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('开不了麦')
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        })
        streamRef.current = stream
        return stream
      }

      function startRecorder(stream) {
        const rec = startPcmRecorder(stream)
        recRef.current = rec
        return rec
      }

      async function shipBlob(blob, mime) {
        const agentId = aidRef.current
        const sessionId = sid || VOICE.sid
        if (!agentId) throw new Error('没人在跑')
        if (!blob || blob.size < 400) throw new Error('太短')
        const b64 = await blobToBase64(blob)
        const format = /wav/i.test(mime) ? 'wav' : (/ogg/i.test(mime) ? 'ogg' : (/mp4|m4a/i.test(mime) ? 'm4a' : 'webm'))
        setPhase('busy')
        setHint('在听')
        const out = await call('POST', '/v1/agents/' + enc(agentId) + '/voice/hear', {
          audio_base64: b64, format, session_id: sessionId,
        }, true)
        const text = String(out && out.text || '').trim()
        if (!text) throw new Error('没听出')
        const actions = (props && props.inputActions) || VOICE.actions
        if (!actions || typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') {
          throw new Error('听出了：' + text.slice(0, 12) + '…发不进框')
        }
        actions.setDraft(text)
        actions.submit()
        setHint(VOICE.reply === 'auto' ? '已送' : '已送')
        return text
      }

      async function finishHold() {
        if (!holdingRef.current) return
        holdingRef.current = false
        const rec = recRef.current
        if (!rec || rec.state === 'inactive') { setPhase('idle'); setHint(micRef.current === 'open' ? '开麦' : '空格'); return }
        await new Promise((resolve) => {
          const done = async (blob, mime) => {
            let failed = false
            try { await shipBlob(blob, mime) }
            catch (e) {
              failed = true
              setHint(String(e && e.message || e).slice(0, 18))
              setPhase('err')
            }
            stopTracks()
            if (!failed) setPhase('idle')
            resolve()
          }
          rec.onstop = () => done(rec._blob, rec.mimeType || 'audio/wav')
          try { rec.stop() } catch { resolve() }
        })
      }

      async function beginHold() {
        if (!aidRef.current || holdingRef.current) return
        if (phaseRef.current === 'busy') return
        if (micRef.current !== 'ptt') return
        holdingRef.current = true
        setPhase('hold')
        setHint('松开')
        try {
          const stream = await ensureStream()
          startRecorder(stream)
        } catch (e) {
          holdingRef.current = false
          setPhase('err')
          setHint(String(e && e.message || e).slice(0, 18))
          stopTracks()
        }
      }

      useEffect(() => {
        if (!aid || micMode !== 'ptt') return
        const onDown = (e) => {
          if (e.code !== 'Space' && e.key !== ' ') return
          if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
          if (spaceShouldType(e.target)) return
          e.preventDefault()
          e.stopPropagation()
          beginHold()
        }
        const onUp = (e) => {
          if (e.code !== 'Space' && e.key !== ' ') return
          if (!holdingRef.current) return
          e.preventDefault()
          e.stopPropagation()
          finishHold()
        }
        const onBlur = () => { if (holdingRef.current) finishHold() }
        window.addEventListener('keydown', onDown, true)
        window.addEventListener('keyup', onUp, true)
        window.addEventListener('blur', onBlur)
        return () => {
          window.removeEventListener('keydown', onDown, true)
          window.removeEventListener('keyup', onUp, true)
          window.removeEventListener('blur', onBlur)
        }
      }, [aid, sid, micMode])

      async function toggleOpen() {
        if (!aid) return
        if (openRef.current) {
          openRef.current = false
          stopTracks()
          setPhase('idle')
          setHint('开麦')
          return
        }
        openRef.current = true
        setPhase('open')
        setHint('听着')
        try {
          const stream = await ensureStream()
          startRecorder(stream)
        } catch (e) {
          openRef.current = false
          setPhase('err')
          setHint(String(e && e.message || e).slice(0, 18))
          stopTracks()
        }
      }
      toggleRef.current = toggleOpen

      const hot = phase === 'hold' || phase === 'open'
      const bad = phase === 'err'
      const label = hint || '空格'
      return h('button', {
        type: 'button',
        title: micMode === 'open' ? '点一下开麦或关掉' : '按住空格说话，松开就送。输入框里已经有字时，空格照常打字。',
        onMouseDown: (e) => e.preventDefault(),
        onClick: (e) => {
          e.preventDefault()
          e.stopPropagation()
          if (micMode === 'open') toggleOpen()
        },
        style: {
          appearance: 'none',
          marginLeft: 6,
          border: '1px solid ' + (bad ? '#c45c26' : 'rgba(255,255,255,.22)'),
          background: hot ? '#c45c26' : 'rgba(255,255,255,.08)',
          color: 'inherit',
          borderRadius: 999,
          padding: '2px 10px',
          fontSize: 12,
          lineHeight: '18px',
          cursor: micMode === 'open' ? 'pointer' : 'default',
          userSelect: 'none',
        },
      }, label)
    }

    /* =================================================== gate probe + fold
     * 2026-11-25 · 嘴硬 C：轮尾探针 + 「没交计划就暂扣正文」。
     *
     * 结构（2026-11-25 用真实探针读出来的，别再猜）：
     *   最终回答步  [data-chat-flow-kind="assistant-step"][data-chat-group-part="response"][data-chat-turn="<宿主轮号>"]
     *   轮尾        [data-chat-flow-kind="turn-tail"]，同样带 data-chat-turn
     *   turnTail 的 props：{ turn: { turn, start, end, status, steps, data }, sessionId }
     *   其余 assistant-step 都是 data-chat-group-part="reasoning"（带 data-turn-process-hidden），不管。
     *
     * 开关（localStorage）：
     *   dshc.gate.display = 'on'  → 折叠 + 红字；默认 off 时既不折也不提示，只留探针按钮
     *   dshc.gate.probe   = 'on'  → 探针往 console 打；<pre> 面板和按钮一直都在
     *
     * 判据：plan.json 的 rows 里找 turnId 以 turn_h<宿主轮号>_ 开头的行。
     *   有   → 交过 → 什么都不做（绝不动已交的轮）
     *   没有 → 没交 → 折这一轮的回答步 + 轮尾红字
     *   拿不到宿主轮号 / 接口失败 / 查不清 → 什么都不做
     *
     * 只折「页面上最新一轮」：plan.json 只带最近 30 版计划，旧轮的计划早被挤出窗口，
     * 不挡这一下，翻旧会话会把早就交过计划的正文折掉。
     */
    const GATE_PROBE = {
      scan: null,   // 最近挂载那个实例的重扫函数（点「探针」时用它拿最新 DOM）
      plan: null,   // { at, promise } plan.json 的短缓存：一轮里若干个轮尾不各拉一次
      note: '',     // 最近一次的判定结果，写进 <pre>，主人截图就能看到为什么折/不折
      display: null, // plan.json 带回来的 gate.display（flags: plan.gate.display=on）
    }
    const GATE_DISPLAY_KEY = 'dshc.gate.display'
    const GATE_PROBE_KEY = 'dshc.gate.probe'
    const GATE_FOLD_ATTR = 'data-dshc-gate-fold'
    const GATE_STYLE_ID = 'dshc-gate-fold-style'
    // 探针顺手把几种可能的结构都扫一遍，只读，试错没有副作用。
    const GATE_SELECTORS = [
      '[data-chat-flow-kind]', '[data-chat-group-part]', '[data-chat-turn]',
      '[data-node-kind]', '[data-slot]', '[data-message-role]', '[data-role]', '[data-agent-step]',
    ]

    /** 只在真浏览器里挂。node 侧测试桩的 body 没有 nodeType；浏览器里 body.nodeType 一定是 1。 */
    function gateHasRealDom() {
      return typeof document !== 'undefined' && !!document.body && document.body.nodeType === 1
    }

    function gateStr(v) {
      try { return String(v == null ? '' : v) } catch { return '' }
    }

    function gateFlag(name) {
      try { return String(window.localStorage.getItem(name) || '') === 'on' } catch { return false }
    }

    /** 宿主轮号：props.turn.turn（真实结构，2026-11-25 确认）。只收纯数字。 */
    function gateHostTurn(props) {
      const t = props && props.turn
      const v = t && typeof t === 'object' ? t.turn : ''
      const s = gateStr(v).trim()
      return /^\d{1,9}$/.test(s) ? s : ''
    }

    /** 开关两路：localStorage 临时旁路，或 flags 表 plan.gate.display=on（plan.json 里带回来）。 */
    function gateDisplayOn() { return gateFlag(GATE_DISPLAY_KEY) || GATE_PROBE.display === true }

    /** 最终回答步的选择器。宿主轮号只收数字，拼进属性值里不会带引号。 */
    function gateResponseSelector(hostTurn) {
      return '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"][data-chat-turn="' + hostTurn + '"]'
    }

    function gateEnsureFoldStyle() {
      if (!document.head || document.getElementById(GATE_STYLE_ID)) return
      try {
        const st = document.createElement('style')
        st.id = GATE_STYLE_ID
        st.textContent = '[' + GATE_FOLD_ATTR + '="1"]{display:none !important}'
        document.head.appendChild(st)
      } catch { /* 样式挂不上就只靠 inline style */ }
    }

    /** 把这一轮的回答步折起来；返回折了几个（写进探针面板）。 */
    function gateHideSteps(hostTurn) {
      let list = []
      try { list = document.querySelectorAll(gateResponseSelector(hostTurn)) } catch { list = [] }
      for (const el of list) {
        if (!el) continue
        try {
          if (el.getAttribute(GATE_FOLD_ATTR) !== '1') el.setAttribute(GATE_FOLD_ATTR, '1')
          if (el.style && el.style.display !== 'none') el.style.display = 'none'
        } catch { /* 单个节点失败不影响别的 */ }
      }
      return list.length
    }

    function gateUnhideSteps(hostTurn) {
      let list = []
      try { list = document.querySelectorAll(gateResponseSelector(hostTurn)) } catch { list = [] }
      for (const el of list) {
        if (!el) continue
        try {
          if (el.getAttribute(GATE_FOLD_ATTR) === '1') {
            el.removeAttribute(GATE_FOLD_ATTR)
            if (el.style) el.style.display = ''
          }
        } catch { /* ignore */ }
      }
    }

    /** 页面上最大的宿主轮号：只折最新一轮，别把旧轮的正文折掉（见文件头）。 */
    function gateNewestHostTurn() {
      let max = -1
      let list = []
      try { list = document.querySelectorAll('[data-chat-turn]') } catch { list = [] }
      for (const el of list) {
        const v = gateStr(el && el.getAttribute ? el.getAttribute('data-chat-turn') : '').trim()
        if (/^\d{1,9}$/.test(v)) max = Math.max(max, Number(v))
      }
      return max
    }

    function gateProbeTag(el) {
      const tag = gateStr(el && el.tagName).toLowerCase() || '?'
      let cls = ''
      try { cls = gateStr(el.className).trim().replace(/\s+/g, '.') } catch { cls = '' }
      return tag + (cls ? '.' + cls.slice(0, 90) : '')
    }

    function gateProbeLine(el, n) {
      const attrs = []
      try {
        const list = el.attributes || []
        for (let i = 0; i < list.length; i++) {
          const a = list[i]
          if (!a || !a.name || a.name.indexOf('data-') !== 0) continue
          attrs.push(a.name + '=' + JSON.stringify(gateStr(a.value).slice(0, 60)))
        }
      } catch { /* 拿不到属性就算了 */ }
      return '#' + n + ' ' + gateProbeTag(el) + (attrs.length ? ' ' + attrs.join(' ') : '')
    }

    /** props 的结构（只记键名和浅值）：轮号在 props.turn.turn，顺手把 sessionId 也露出来。 */
    function gateProbeProps(props) {
      if (!props || typeof props !== 'object') return '(none)'
      const out = []
      let keys = []
      try { keys = Object.keys(props) } catch { keys = [] }
      for (const k of keys.slice(0, 40)) {
        let v = ''
        try {
          const x = props[k]
          if (x == null) v = String(x)
          else if (typeof x === 'string') v = JSON.stringify(x.slice(0, 40))
          else if (typeof x === 'number' || typeof x === 'boolean') v = String(x)
          else if (Array.isArray(x)) v = '[array ' + x.length + ']'
          else if (typeof x === 'object') {
            let ks = []
            try { ks = Object.keys(x) } catch { ks = [] }
            v = '{' + ks.slice(0, 8).join(',') + (ks.length > 8 ? ',…' : '') + '}'
          } else v = typeof x
        } catch { v = '(?)' }
        out.push(k + ':' + v)
      }
      return out.join(' ') || '(empty)'
    }

    /** plan.json：rows 只记「交过的轮」；按会话取，别拿别的会话同号轮当交过。 */
    function gateFetchPlan(sid) {
      const now = Date.now()
      const key = gateStr(sid)
      if (GATE_PROBE.plan && GATE_PROBE.plan.at && GATE_PROBE.plan.sid === key && now - GATE_PROBE.plan.at < 2000) return GATE_PROBE.plan.promise
      const url = '/dsh-consciousness/plan.json' + (key ? '?conv=' + encodeURIComponent('dsh:' + key) : '')
      const promise = fetch(url, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => {
          const plan = j && j.ok !== false ? j : null
          GATE_PROBE.display = !!(plan && plan.gate && plan.gate.display === true)
          return plan
        })
        .catch(() => null)
      GATE_PROBE.plan = { at: now, sid: key, promise }
      return promise
    }

    /** true=这一轮交过 / false=确实没有 / null=查不到（接口失败也算查不到）。 */
    function gatePlanHasTurn(plan, hostTurn) {
      if (!plan || !hostTurn) return null
      const prefix = 'turn_h' + hostTurn + '_'
      const rows = Array.isArray(plan.rows) ? plan.rows : []
      for (const r of rows) {
        if (r && gateStr(r.turnId).indexOf(prefix) === 0) return true
      }
      return false
    }

    function GateTurnTail(props) {
      const hostTurn = gateHostTurn(props)
      const [fold, setFold] = useState(false)
      const wrapRef = useRef(null)

      // 探针：只读。按钮和 <pre> 全页只留一份；点「探针」先重扫再展开，看到的一定是当下。
      // console 只在 dshc.gate.probe=on 时打，平时不吵。
      useEffect(() => {
        const collect = () => {
          const lines = []
          const wrap = wrapRef.current
          let root = null
          try {
            const anchor = document.querySelector('[data-chat-flow-kind="assistant-step"], [data-chat-turn]')
            root = (anchor && anchor.parentElement) || document.body || null
          } catch { root = null }
          const seen = new Set()
          for (const sel of GATE_SELECTORS) {
            let list = []
            try { list = root ? root.querySelectorAll(sel) : [] } catch { list = [] }
            for (let i = 0; i < list.length && seen.size < 60; i++) {
              const el = list[i]
              if (!el || seen.has(el)) continue
              seen.add(el)
              lines.push(gateProbeLine(el, seen.size))
            }
          }
          // 这一截轮尾自己的祖先链：折叠时按哪一层认轮
          const path = []
          let node = wrap
          for (let i = 0; i < 12 && node && node.tagName; i++) { path.push(gateProbeTag(node)); node = node.parentElement }
          lines.push('tail-path ' + (path.join(' < ') || '(empty)'))
          // props 结构 + 宿主轮号：决定折叠到底能不能判
          lines.push('props ' + gateProbeProps(props)
            + ' hostTurn=' + (hostTurn || '(none)')
            + ' sid=' + (gateStr(props && props.sessionId) || '(none)'))
          lines.push('display=' + (gateDisplayOn() ? 'on' : 'off')
            + ' probe=' + (gateFlag(GATE_PROBE_KEY) ? 'on' : 'off')
            + (GATE_PROBE.note ? ' · ' + GATE_PROBE.note : ''))
          return lines
        }
        const paint = () => {
          const lines = collect()
          if (gateFlag(GATE_PROBE_KEY)) {
            for (const line of lines) { try { console.log('[gate-probe]', line) } catch { /* ignore */ } }
          }
          let pre = document.getElementById('dshc-gate-probe-pre')
          if (!pre && document.body) {
            pre = document.createElement('pre')
            pre.id = 'dshc-gate-probe-pre'
            pre.style.cssText = 'position:fixed;right:8px;top:86px;z-index:2147483000;display:none;margin:0;padding:8px 10px;max-width:62vw;max-height:42vh;overflow:auto;background:rgba(12,12,14,.92);color:#d8d8dc;border:1px solid rgba(255,255,255,.18);border-radius:8px;font:11px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;'
            document.body.appendChild(pre)
          }
          if (pre) pre.textContent = lines.join('\n')
          return lines
        }
        const scan = () => { paint() }
        if (!document.getElementById('dshc-gate-probe-btn') && document.body) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.id = 'dshc-gate-probe-btn'
          btn.textContent = '探针'
          btn.style.cssText = 'position:fixed;top:52px;right:12px;z-index:2147483000;opacity:.5;border:1px solid rgba(255,255,255,.3);background:rgba(20,20,20,.9);color:#fff;border-radius:8px;padding:2px 8px;font:11px/16px ui-sans-serif,system-ui,sans-serif;cursor:pointer;'
          btn.onclick = () => {
            const pre = document.getElementById('dshc-gate-probe-pre')
            if (!pre) return
            const show = pre.style.display === 'none' || !pre.style.display
            if (show && GATE_PROBE.scan) GATE_PROBE.scan()
            pre.style.display = show ? 'block' : 'none'
          }
          document.body.appendChild(btn)
        }
        GATE_PROBE.scan = scan
        paint()
        return () => { if (GATE_PROBE.scan === scan) GATE_PROBE.scan = null }
      }, [])

      // 判定：开关开着、有宿主轮号、而且是页面上最新一轮，才去问 plan.json。
      // 带上 sessionId：不同会话都有 turn_h1_，不按会话取会把没交的轮误判成交过。
      useEffect(() => {
        let alive = true
        if (!hostTurn) { setFold(false); return () => { alive = false } }
        ;(async () => {
          try {
            const plan = await gateFetchPlan(props && props.sessionId)
            if (!alive) return
            // 开关跟着 plan.json 走（flags: plan.gate.display=on）；localStorage 只是临时旁路。
            if (!gateDisplayOn()) { setFold(false); return }
            const has = gatePlanHasTurn(plan, hostTurn)
            const newest = gateNewestHostTurn()
            const latest = newest < 0 || Number(hostTurn) >= newest
            const verdict = has === false && latest
            GATE_PROBE.note = 'turn=' + hostTurn
              + ' plan=' + (has === true ? 'has' : has === false ? 'none' : 'unknown')
              + ' newest=' + newest
              + ' → ' + (verdict ? 'fold' : 'skip')
            setFold(verdict)
            if (GATE_PROBE.scan) GATE_PROBE.scan()
          } catch {
            if (alive) setFold(false)
          }
        })()
        return () => { alive = false }
      }, [hostTurn, props && props.sessionId])

      // 折叠 + 盯住 React 重渲染。只折这一轮的 response 步；卸下时把标记摘掉、显示还回去。
      useEffect(() => {
        if (!fold || !hostTurn) return
        gateEnsureFoldStyle()
        gateHideSteps(hostTurn)
        // 观察容器：从轮尾往上找第一个「子树里装着这一轮回答步」的祖先。
        // 轮尾节点本身只有 turn-tail，不装正文，停在它身上就盯不到 React 重建的正文了。
        const wrap = wrapRef.current
        let box = wrap
        let found = null
        for (let i = 0; i < 24 && box && box.parentElement; i++) {
          try {
            if (typeof box.querySelector === 'function' && box.querySelector(gateResponseSelector(hostTurn))) { found = box; break }
          } catch { /* 拿不到就继续往上 */ }
          box = box.parentElement
        }
        box = found || document.body
        const Ctor = (typeof window !== 'undefined' && window.MutationObserver)
          || (typeof MutationObserver !== 'undefined' ? MutationObserver : null)
        let obs = null
        if (Ctor && box) {
          try {
            // MutationObserver 的回调是微任务，宿主重渲染落 DOM 之后、浏览器绘制之前跑，
            // 所以重新折上是同一帧内完成，不会先亮一下。
            obs = new Ctor(() => { gateHideSteps(hostTurn) })
            obs.observe(box, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['style', 'class', GATE_FOLD_ATTR, 'data-chat-group-part', 'data-chat-flow-kind'],
            })
          } catch { obs = null }
        }
        return () => {
          try { if (obs) obs.disconnect() } catch { /* ignore */ }
          gateUnhideSteps(hostTurn)
        }
      }, [fold, hostTurn])

      // 外层 span 只用来拿 DOM 引用（认轮、找观察容器）；没红字时 display:none，不占地方。
      return h('span', {
        ref: wrapRef,
        className: 'dshc-gate-tail',
        style: fold ? undefined : { display: 'none' },
      }, fold ? h('div', {
        title: '嘴硬 C · 没交计划，正文暂扣（dshc.gate.display=on 才生效）',
        style: {
          margin: '2px 0 0',
          fontSize: 11.5,
          lineHeight: '18px',
          color: 'var(--dsw-alias-state-error-primary, #e5484d)',
          opacity: 0.9,
          userSelect: 'none',
        },
      }, '这轮没交计划，正文已暂扣') : null)
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => watchHotReload(), 'dsh-consciousness: 热更新')
        const Section = (props) => h(SectionBoundary, null, h(Page, props))
        const Presence = (props) => h(SectionBoundary, null, h(ChatPresence, props))
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'consciousness',
          order: 26,
          label: '意识',
        }, Section)), 'dsh-consciousness: settings section')
        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'consciousness-presence',
          order: 20,
          label: '意识体',
        }, Presence)), 'dsh-consciousness: chat presence')
        const Mic = (props) => h(SectionBoundary, null, h(VoiceMicButton, props))
        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'consciousness-voice-mic',
          order: 30,
          label: '空格说话',
        }, Mic)), 'dsh-consciousness: voice mic')
        const MicBridge = (props) => h(VoiceMicBridge, props)
        ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'consciousness-voice-bridge',
          order: 40,
          label: '空格说话',
        }, MicBridge)), 'dsh-consciousness: voice bridge')
        // 2026-11-25 嘴硬 C：轮尾挂一个只读探针 + 没交计划就折这一轮的正文（开关见 gate 段文件头）。
        // 只在真浏览器里挂：这个组件整段只读 DOM，node 侧的假 document 里它渲染不出东西，
        // 别挂进去让 test/client-render.test.mjs 的「渲染出来是空的」多一条假红。
        if (gateHasRealDom()) {
          const GateTail = (props) => h(GateTurnTail, props)
          ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
            name: 'conversation.chat.turnTail',
            id: 'consciousness-gate-probe',
            order: 80,
            label: '没交计划提示',
          }, GateTail)), 'dsh-consciousness: gate probe')
        }
        // 2026-11-22：模型调用看板常驻右下角。平时只读 /local/status（纯内存，不碰进程），
        // 「看进程」点一下才拉一次 /local/live，不自动轮询——主进程不该被一块看板拖住。
        // 注意顺序：13-ModelBoard.js 必须排在 12 之前，否则本文件末尾的 return 会让它整段不执行。
        const ModelBoard = (props) => h(ModelBoardPanel, props)
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'consciousness-model-board',
          order: 60,
          label: '模型调用',
        }, ModelBoard)), 'dsh-consciousness: model board')
      },
    }
