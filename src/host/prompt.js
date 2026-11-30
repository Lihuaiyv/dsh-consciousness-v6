/**
 * 把一句文本推进指定会话。
 * sessionController.prompt(request, signal)：第二个参数必须是 AbortSignal，
 * 不传的话宿主内部 signal.throwIfAborted() 会炸。
 */
export async function promptQueued(controller, { requestId, sessionId, text, timeoutMs = 15000 } = {}) {
  const signal = typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : new AbortController().signal
  await controller.prompt({
    requestId,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: String(text || '') }],
  }, signal)
}
