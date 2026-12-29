import { normalizePhoneticPreference, type PhoneticPreference } from '@shared/ipc'

let request = 0

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && Boolean(window.speechSynthesis) &&
    typeof window.SpeechSynthesisUtterance === 'function'
}

export function stopSpeaking(): void {
  request++
  if (!isTtsSupported()) return
  try {
    window.speechSynthesis.cancel()
  } catch {
    // TTS 可用性会随运行环境变化，忽略语音引擎异常
  }
}

export function speakEnglish(text: string, accent: PhoneticPreference = 'us'): boolean {
  const clean = text.trim()
  if (!clean || !isTtsSupported()) return false
  try {
    const synth = window.speechSynthesis
    stopSpeaking()
    const utterance = new window.SpeechSynthesisUtterance(clean)
    const lang = accent === 'uk' ? 'en-gb' : 'en-us'
    const voices = synth.getVoices().filter((voice) => /^en(?:[-_]|$)/i.test(voice.lang))
    const voice = voices.find((voice) => voice.lang.toLowerCase().replace('_', '-') === lang)
      ?? voices.find((voice) => voice.default) ?? voices[0]
    utterance.lang = voice?.lang ?? (accent === 'uk' ? 'en-GB' : 'en-US')
    if (voice) utterance.voice = voice
    synth.speak(utterance)
    return true
  } catch {
    return false
  }
}

/** 使用当前设置；快速连续点击时，只播报最近一项。 */
export async function speakPreferredEnglish(text: string): Promise<void> {
  if (!isTtsSupported()) return
  stopSpeaking()
  const pending = request
  let accent: PhoneticPreference = 'us'
  try {
    accent = normalizePhoneticPreference((await window.electronAPI.getSettings()).phoneticPreference)
  } catch {
    // 设置暂不可用时使用默认口音
  }
  if (pending === request) speakEnglish(text, accent)
}
