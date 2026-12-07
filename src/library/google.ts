// Google sign-in on Android. The account picker and Google's permission screen
// are native (GoogleAccount.kt); this asks for them over the page's message
// channel and keeps the short-lived access token in memory only.
import { googleReplies } from './android'

type Reply = { request: number; ok: boolean; account?: string | null; token?: string | null; reason?: string; message?: string }

export class GoogleCancelled extends Error {}

let sequence = 0
let cached: { account: string; token: string; until: number } | null = null

/** Google sign-in runs on Android; Windows gets it in a later version. */
export const googleAvailable = () => !!window.FolioWidget

function ask(action: 'connect' | 'token' | 'disconnect', account?: string | null) {
  const port = window.FolioWidget
  if (!port) return Promise.reject(new Error('A conta Google por enquanto só está disponível no Android.'))
  const request = ++sequence
  return new Promise<Reply>((resolve, reject) => {
    const receive = (event: Event) => {
      const reply = (event as CustomEvent<Reply>).detail
      if (reply.request !== request) return
      googleReplies.removeEventListener('reply', receive)
      if (reply.ok) resolve(reply)
      else reject(reply.reason === 'cancelled' ? new GoogleCancelled(reply.message) : new Error(reply.message || 'Falha ao entrar com o Google.'))
    }
    googleReplies.addEventListener('reply', receive)
    port.postMessage(JSON.stringify({ kind: 'google', action, request, account: account ?? undefined }))
  })
}

/** Opens Android's account picker, then Google's permission for Drive. */
export async function connectGoogle(current?: string | null) {
  const reply = await ask('connect', current)
  if (!reply.account || !reply.token) throw new Error('O Google não enviou acesso ao Drive.')
  cached = { account: reply.account, token: reply.token, until: Date.now() + 30 * 60_000 }
  return reply.account
}

export async function googleToken(account: string, fresh = false) {
  if (!fresh && cached?.account === account && cached.until > Date.now()) return cached.token
  const reply = await ask('token', account)
  if (!reply.token) throw new Error('O Google não enviou acesso ao Drive.')
  cached = { account, token: reply.token, until: Date.now() + 30 * 60_000 }
  return reply.token
}

export async function disconnectGoogle(account: string) {
  cached = null
  await ask('disconnect', account).catch(() => undefined)
}
