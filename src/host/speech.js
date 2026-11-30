/**
 * 宿主语音转文字。服务名 speechToText。
 * resolve({ audio, language }) 然后 transcribe(spec, signal)。
 */
import { inspectWav } from '../parts/ear/probe.js'

export const SPEECH_SERVICE = 'speechToText'
export const DEFAULT_STT_LANGUAGE = 'auto'

export async function transcribeViaDsh({ service, wav, language = DEFAULT_STT_LANGUAGE, signal }) {
  if (!service || typeof service.resolve !== 'function' || typeof service.transcribe !== 'function') {
    throw new Error('DSH 的语音转文字没启用：请把 @deepseek-ai/dsh-experimental-voice-input-bundle 加进 profile 的 bundles 并重启')
  }
  const check = inspectWav(wav)
  if (!check.ok) throw new Error(`音频不符合 DSH 语音服务的要求：${check.reason}`)
  const spec = service.resolve({ audio: new Uint8Array(wav), language })
  const transcript = await service.transcribe(spec, signal ?? AbortSignal.timeout(120_000))
  const text = String(transcript?.text ?? '').trim()
  if (text === '') throw new Error('DSH 语音服务返回了空文本（可能是录音太短或没人说话）')
  return {
    text,
    audioSeconds: Number.isFinite(transcript?.audioSeconds) ? transcript.audioSeconds : null,
    inferenceSeconds: Number.isFinite(transcript?.inferenceSeconds) ? transcript.inferenceSeconds : null,
  }
}

export function explainDshError(error) {
  const message = String(error?.message ?? error)
  if (/download|prepare|preparation|model/i.test(message)) {
    return `首次使用要下载本地语音模型：${message.slice(0, 80)}`
  }
  if (/unavailable|not registered|unknown provider/i.test(message)) {
    return `DSH 里没有可用的本地识别提供方（检查 profile 是否装了 speech-to-text-sensevoice）：${message.slice(0, 60)}`
  }
  return `DSH 语音转文字失败：${message.slice(0, 90)}`
}
