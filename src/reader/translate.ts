// Translating a selected passage into the language of the app. With the network, Google
// Translate online (translate.rs), the better one; without it, or if it fails,
// ML Kit on the phone (Translator.kt), whose models are fetched on Wi-Fi after
// an online translation so they are there when the network is not.
import { invoke, isTauri } from '@tauri-apps/api/core'
import { translateReplies } from '../library/android'
import { t, language, locale } from "../i18n/index.ts";

export type Translated = { text: string; source: string; offline: boolean }

const TARGET = language
let sequence = 0

function onPhone(text: string): Promise<Translated> {
  const port = window.FolioWidget
  if (!port) return Promise.reject(new Error(t("Sem conexão com o tradutor.")))
  const request = ++sequence
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => { done(); reject(new Error(t("O tradutor do aparelho não respondeu."))) }, 30_000)
    const done = () => { window.clearTimeout(timer); translateReplies.removeEventListener('reply', receive) }
    const receive = (event: Event) => {
      const reply = (event as CustomEvent<{ request: number; ok: boolean; text?: string; source?: string; message?: string }>).detail
      if (reply.request !== request) return
      done()
      if (reply.ok && reply.text) resolve({ text: reply.text, source: reply.source ?? '', offline: true })
      else reject(new Error(reply.message || t("Falha ao traduzir.")))
    }
    translateReplies.addEventListener('reply', receive)
    port.postMessage(JSON.stringify({ kind: 'translate', action: 'translate', request, text, target: TARGET }))
  })
}

export async function translate(text: string): Promise<Translated> {
  if (isTauri() && navigator.onLine) {
    try {
      const online = await invoke<{ text: string; source: string }>('translate_text', { text, target: TARGET })
      // Ready for next time without the network (Wi-Fi only).
      if (online.source && online.source !== TARGET) {
        window.FolioWidget?.postMessage(JSON.stringify({ kind: 'translate', action: 'prefetch', request: 0, source: online.source, target: TARGET }))
      }
      return { ...online, offline: false }
    } catch (cause) {
      if (!window.FolioWidget) throw cause instanceof Error ? cause : new Error(String(cause))
    }
  }
  return onPhone(text)
}

/** The language's name in the language of the app ("inglês"), or the code. */
export function languageName(code: string) {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
    return language === 'en' ? name : name.toLocaleLowerCase(locale)
  }
  catch { return code }
}
