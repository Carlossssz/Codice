// Books kept in Google Drive (src-tauri/src/drive.rs). The folder "Códice"
// shows only the EPUBs; the rest goes to the app's hidden Drive folder: each
// book's details and cover, reading state (status, percentage, position),
// quotes and bookmarks, and the page colors. Other settings stay on the device.
import { Channel, invoke } from '@tauri-apps/api/core'
import { googleToken } from './google'

export type SyncReport = {
  added: number; uploaded: number; updated: number; removed: number; failed: string[]
  /** Books whose reading state, quotes or bookmarks came from another device. */
  reading: number
  /** The page colors came from another device. */
  colors: boolean
  /** Collections came from another device. */
  collections?: boolean
}

const auth = 'auth:'
const plain = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error)
  return new Error(text.startsWith(auth) ? 'Falha no acesso ao Google Drive:' + text.slice(auth.length) : text)
}

/** Runs a Drive command with a token, and once more with a new one if Google
 * turned the first away. */
async function withToken<T>(account: string, run: (token: string) => Promise<T>) {
  try { return await run(await googleToken(account)) }
  catch (error) {
    if (!String(error instanceof Error ? error.message : error).startsWith(auth)) throw plain(error)
  }
  try { return await run(await googleToken(account, true)) }
  catch (error) { throw plain(error) }
}

export const cloudAccount = () => invoke<string | null>('cloud_account')
export const setCloudAccount = (account: string | null) => invoke<void>('cloud_set_account', { account })
/** Whether something made here still has to reach Drive. */
export const drivePending = () => invoke<boolean>('drive_pending')
export const removeDownload = (id: string) => invoke<void>('remove_download', { id })

export const syncDrive = (account: string) =>
  withToken(account, token => invoke<SyncReport>('drive_sync', { token, account }))

export const trashOnDrive = (account: string) =>
  withToken(account, token => invoke<void>('drive_trash_pending', { token, account }))

export function downloadBook(account: string, id: string, onProgress: (fraction: number) => void) {
  return withToken(account, token => {
    const progress = new Channel<number>()
    progress.onmessage = onProgress
    return invoke<void>('drive_download', { token, id, progress })
  })
}
