// Books kept in Google Drive (src-tauri/src/drive.rs). The folder "Códice"
// shows only the EPUBs; the rest goes to the app's hidden Drive folder: each
// book's details and cover, reading state (status, percentage, position),
// quotes and bookmarks, and the page colors. Other settings stay on the device.
import { Channel, invoke } from '@tauri-apps/api/core'
import { googleToken } from './google'
import type { OtherReading, RankedProfile } from './profiles'
import { t } from "../i18n/index.ts";

export type SyncReport = {
  added: number; uploaded: number; updated: number; removed: number; failed: string[]
  /** Books whose reading state, quotes or bookmarks came from another device. */
  reading: number
  /** The page colors came from another device. */
  colors: boolean
  /** Collections came from another device. */
  collections?: boolean
  categories?: boolean
  /** Reviews came from another device or profile. */
  reviews?: boolean
  /** The profile in use was deleted on another device. */
  profileGone?: boolean
}

const auth = 'auth:'
const plain = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && !text.startsWith(auth)) return error
  return new Error(text.startsWith(auth) ? t("Falha no acesso ao Google Drive:{0}", text.slice(auth.length)) : text)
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
/** Marks books to go to Drive on the next sync (only those not there yet);
 * the answer is how many were marked. */
export const exportToDrive = (ids: string[]) => invoke<number>('drive_export', { ids })
/** "Exportar automaticamente": every downloaded book goes to Drive (on by
 * default), or only those exported by hand. */
export const autoExport = () => invoke<boolean>('drive_auto_export')
export const setAutoExport = (on: boolean) => invoke<void>('drive_set_auto_export', { on })

export const syncDrive = (account: string) =>
  withToken(account, token => invoke<SyncReport>('drive_sync', { token, account }))

/** Joins this device's list of profiles with the account's; true when the
 * profile in use was deleted on another device. */
export const syncProfiles = (account: string) =>
  withToken(account, token => invoke<boolean>('profiles_sync', { token, account }))

/** The account's other profiles' reading of one book, asked of Drive now
 * (that book's state files only). */
export const fetchOthersReading = (account: string, bookId: string) =>
  withToken(account, token => invoke<OtherReading[]>('profiles_book_reading_fetch', { token, bookId }))

/** The ranking after reading the other profiles' totals from Drive (their
 * "stats" files only, and only the ones that changed). */
export const fetchRanking = (account: string) =>
  withToken(account, token => invoke<RankedProfile[]>('profiles_ranking_fetch', { token }))

export const trashOnDrive = (account: string) =>



  withToken(account, token => invoke<void>('drive_trash_pending', { token, account }))

export function downloadBook(account: string, id: string, onProgress: (fraction: number) => void) {
  return withToken(account, token => {
    const progress = new Channel<number>()
    progress.onmessage = onProgress
    return invoke<void>('drive_download', { token, id, progress })
  })
}
