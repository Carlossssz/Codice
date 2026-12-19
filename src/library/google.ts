// Google sign-in. On Android the account picker and Google's permission screen
// are native (GoogleAccount.kt), asked for over the page's message channel; on
// Windows the app opens Google's sign-in in the browser (google_desktop.rs).
// The short-lived access token is kept in memory only.
import { invoke } from '@tauri-apps/api/core'
import { googleReplies } from './android'
import { isDesktop } from '../platform'
import { t } from "../i18n/index.ts";

type Reply = { request: number; ok: boolean; account?: string | null; token?: string | null; reason?: string; message?: string }

export class GoogleCancelled extends Error {}

let sequence = 0
let cached: { account: string; token: string; until: number } | null = null

/** Windows: whether this build has the Google client (see google_desktop.rs).
 * Read once before the app shows (main.tsx). */
let desktopReady = false
export async function prepareGoogle() {
  if (!isDesktop || window.FolioWidget) return
  desktopReady = await invoke<boolean>('google_desktop_available').catch(() => false)
}

export const googleAvailable = () => !!window.FolioWidget || desktopReady

function ask(action: 'connect' | 'token' | 'disconnect', account?: string | null) {
  const port = window.FolioWidget
  if (!port) return Promise.reject(new Error(t("A conta Google não está disponível neste aparelho.")))
  const request = ++sequence
  return new Promise<Reply>((resolve, reject) => {
    const receive = (event: Event) => {
      const reply = (event as CustomEvent<Reply>).detail
      if (reply.request !== request) return
      googleReplies.removeEventListener('reply', receive)
      if (reply.ok) resolve(reply)
      else reject(reply.reason === 'cancelled' ? new GoogleCancelled(reply.message) : new Error(reply.message || t("Falha ao entrar com o Google.")))
    }
    googleReplies.addEventListener('reply', receive)
    port.postMessage(JSON.stringify({ kind: 'google', action, request, account: account ?? undefined }))
  })
}

const desktopError = (cause: unknown) => String(cause) === 'cancelled' ? new GoogleCancelled('') : new Error(String(cause))

/** Opens Android's account picker, then Google's permission for Drive; on
 * Windows, Google's sign-in page in the browser. */
export async function connectGoogle(current?: string | null) {
  if (!window.FolioWidget && desktopReady) {
    const reply = await invoke<{ account: string; token: string }>('google_desktop_connect', { current: current ?? null }).catch(cause => { throw desktopError(cause) })
    cached = { account: reply.account, token: reply.token, until: Date.now() + 30 * 60_000 }
    return reply.account
  }
  const reply = await ask('connect', current)
  if (!reply.account || !reply.token) throw new Error(t("O Google não enviou acesso ao Drive."))
  cached = { account: reply.account, token: reply.token, until: Date.now() + 30 * 60_000 }
  return reply.account
}

export async function googleToken(account: string, fresh = false) {
  if (!fresh && cached?.account === account && cached.until > Date.now()) return cached.token
  let token: string | null | undefined
  if (!window.FolioWidget && desktopReady) token = await invoke<string>('google_desktop_token', { account }).catch(cause => { throw desktopError(cause) })
  else token = (await ask('token', account)).token
  if (!token) throw new Error(t("O Google não enviou acesso ao Drive."))
  cached = { account, token, until: Date.now() + 30 * 60_000 }
  return token
}

export async function disconnectGoogle(account: string) {
  cached = null
  if (!window.FolioWidget && desktopReady) await invoke('google_desktop_disconnect', { account }).catch(() => undefined)
  else await ask('disconnect', account).catch(() => undefined)
}
